import { NextResponse } from 'next/server';
import { requireAdmin, createServiceRoleSupabaseClient } from '@/utils/server-supabase';
import { probeApprovedStreamUrl } from '@/utils/scraper-safe-probe';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

type ReviewRequest = { sourceId?: string; action?: 'approve' | 'reject' };

/**
 * Admin-only candidate review. Approval performs a fresh SSRF-safe probe and
 * registers the candidate as a lower-priority active Viewer backup. It never
 * changes the existing primary source or channel.stream_url.
 */
export async function POST(request: Request) {
  const unauthorized = requireAdmin(request);
  if (unauthorized) return unauthorized;

  try {
    const body = await request.json() as ReviewRequest;
    const sourceId = typeof body.sourceId === 'string' ? body.sourceId.trim() : '';
    const action = body.action;
    if (!sourceId || sourceId.length > 128 || !['approve', 'reject'].includes(action || '')) {
      return NextResponse.json({ success: false, error: 'A valid sourceId and approve/reject action are required' }, { status: 400 });
    }

    const supabase = createServiceRoleSupabaseClient();
    const { data: candidate, error: candidateError } = await supabase
      .from('scraper_channel_sources')
      .select('id,channel_id,provider_id,source_url,source_name,identity_status,approval_status,health_status,last_checked_at,metadata')
      .eq('id', sourceId)
      .maybeSingle();

    if (candidateError) throw new Error('CANDIDATE_LOOKUP_FAILED');
    if (!candidate) return NextResponse.json({ success: false, error: 'CANDIDATE_NOT_FOUND' }, { status: 404 });
    if (candidate.identity_status !== 'matched') {
      return NextResponse.json({ success: false, error: 'CANDIDATE_CHANNEL_MATCH_NOT_VERIFIED' }, { status: 409 });
    }

    if (action === 'reject') {
      if (candidate.approval_status === 'approved') {
        return NextResponse.json({ success: false, error: 'APPROVED_SOURCE_CANNOT_BE_REJECTED_HERE' }, { status: 409 });
      }
      const { error } = await supabase.from('scraper_channel_sources')
        .update({ approval_status: 'rejected', updated_at: new Date().toISOString() })
        .eq('id', sourceId)
        .eq('approval_status', 'pending');
      if (error) throw new Error('CANDIDATE_REJECT_FAILED');
      return NextResponse.json({ success: true, action: 'rejected', sourceId }, { headers: { 'Cache-Control': 'no-store' } });
    }

    if (candidate.approval_status === 'approved') {
      const viewerId = candidate.metadata?.viewerStreamServerId;
      return NextResponse.json({
        success: true,
        action: 'already_approved',
        sourceId,
        viewerStreamServerId: typeof viewerId === 'string' ? viewerId : null,
      }, { headers: { 'Cache-Control': 'no-store' } });
    }
    if (candidate.approval_status !== 'pending') {
      return NextResponse.json({ success: false, error: 'CANDIDATE_NOT_PENDING' }, { status: 409 });
    }

    const { data: channel, error: channelError } = await supabase
      .from('channels')
      .select('id,active,is_active')
      .eq('id', candidate.channel_id)
      .maybeSingle();
    if (channelError) throw new Error('CHANNEL_LOOKUP_FAILED');
    if (!channel || channel.active !== true || channel.is_active !== true) {
      return NextResponse.json({ success: false, error: 'TARGET_CHANNEL_NOT_ACTIVE' }, { status: 409 });
    }

    const probe = await probeApprovedStreamUrl(candidate.source_url);
    if (probe.status !== 'working') {
      await supabase.from('scraper_channel_sources').update({
        health_status: probe.status,
        last_checked_at: new Date().toISOString(),
        last_error_code: probe.errorCode || 'APPROVAL_REPROBE_FAILED',
        updated_at: new Date().toISOString(),
      }).eq('id', sourceId);
      return NextResponse.json({
        success: false,
        error: 'SOURCE_FAILED_FRESH_HEALTH_CHECK',
        probe: { status: probe.status, httpStatus: probe.httpStatus, errorCode: probe.errorCode },
      }, { status: 422, headers: { 'Cache-Control': 'no-store' } });
    }

    const { data: existing, error: existingError } = await supabase
      .from('stream_servers')
      .select('id,active,sort_order')
      .eq('channel_id', candidate.channel_id)
      .eq('stream_url', candidate.source_url)
      .limit(1)
      .maybeSingle();
    if (existingError) throw new Error('VIEWER_SOURCE_LOOKUP_FAILED');
    if (existing && existing.active !== true) {
      return NextResponse.json({ success: false, error: 'MATCHING_VIEWER_SOURCE_EXISTS_BUT_IS_INACTIVE' }, { status: 409 });
    }

    let viewerStreamServerId = existing?.id as string | undefined;
    if (!existing) {
      const { data: lastServer, error: orderError } = await supabase
        .from('stream_servers')
        .select('sort_order')
        .eq('channel_id', candidate.channel_id)
        .order('sort_order', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (orderError) throw new Error('VIEWER_SOURCE_ORDER_LOOKUP_FAILED');

      const nextSortOrder = Math.max(0, Number(lastServer?.sort_order ?? -1) + 1);
      const { data: inserted, error: insertError } = await supabase
        .from('stream_servers')
        .insert({
          channel_id: candidate.channel_id,
          name: candidate.source_name?.trim() || 'FMUSER Backup',
          stream_url: candidate.source_url,
          scheme: 0,
          drm: null,
          headers: {},
          has_header: false,
          has_vpn_detection: false,
          sort_order: nextSortOrder,
          active: true,
          health_status: 'working',
          latency_ms: probe.latencyMs,
          last_checked_at: new Date().toISOString(),
        })
        .select('id')
        .single();
      if (insertError || !inserted) throw new Error('VIEWER_BACKUP_INSERT_FAILED');
      viewerStreamServerId = String(inserted.id);
    }

    const metadata = {
      ...(candidate.metadata || {}),
      viewerStreamServerId,
      approvedProbe: { httpStatus: probe.httpStatus, latencyMs: probe.latencyMs, kind: probe.kind },
    };
    const { error: approveError } = await supabase.from('scraper_channel_sources').update({
      approval_status: 'approved',
      health_status: 'working',
      last_checked_at: new Date().toISOString(),
      last_error_code: null,
      metadata,
      updated_at: new Date().toISOString(),
    }).eq('id', sourceId).eq('approval_status', 'pending');
    if (approveError) throw new Error('CANDIDATE_APPROVAL_SAVE_FAILED');

    return NextResponse.json({
      success: true,
      action: 'approved_and_synced',
      sourceId,
      channelId: candidate.channel_id,
      viewerStreamServerId,
      activeViewerBackup: true,
      primarySourceChanged: false,
      probe: { status: probe.status, httpStatus: probe.httpStatus, latencyMs: probe.latencyMs, kind: probe.kind },
    }, { headers: { 'Cache-Control': 'no-store, max-age=0' } });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'CANDIDATE_REVIEW_FAILED';
    return NextResponse.json({ success: false, error: message }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  }
}
