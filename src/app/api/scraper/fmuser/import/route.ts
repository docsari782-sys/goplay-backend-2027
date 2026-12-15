import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, createServiceRoleSupabaseClient } from '@/utils/server-supabase';
import { extractScraperRows, matchCatalogToExistingChannels, normalizeScraperCatalog } from '@/utils/scraper-engine';
import { probeApprovedStreamUrl } from '@/utils/scraper-safe-probe';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * Imports the owner's FMUSER Discover JSON export. Only rows identified as
 * working by FMUSER's Test Pass fields (or its testedAt + latency export
 * signature) and exact existing GoPlay channel-name matches are considered.
 * Candidates are probed again and staged as pending approval. Viewer playback
 * rows are never modified by import.
 */
export async function POST(request: NextRequest) {
  const unauthorized = requireAdmin(request);
  if (unauthorized) return unauthorized;

  try {
    const contentLength = Number(request.headers.get('content-length') || 0);
    if (contentLength > 16 * 1024 * 1024) {
      return NextResponse.json({ success: false, error: 'FMUSER export exceeds the 16 MB limit' }, { status: 413 });
    }

    const payload = await request.json();
    const rows = extractScraperRows(payload);
    const normalized = normalizeScraperCatalog(rows);
    const fmuserPassed = normalized.items.filter(item => item.status === 'working');
    const supabase = createServiceRoleSupabaseClient();

    const { data: channels, error: channelError } = await supabase
      .from('channels')
      .select('id,name,country,language')
      .eq('active', true)
      .eq('is_active', true);
    if (channelError) throw new Error('GOPlay_CHANNEL_LOOKUP_FAILED');

    const matched = matchCatalogToExistingChannels(fmuserPassed, channels || []);
    const providerResult = await supabase
      .from('scraper_providers')
      .upsert({
        provider_key: 'fmuser',
        display_name: 'FMUSER Discover',
        adapter_type: 'fmuser_json_export',
        status: 'enabled',
        authorization_status: 'verified',
      }, { onConflict: 'provider_key' })
      .select('id')
      .single();
    if (providerResult.error || !providerResult.data) throw new Error('FMUSER_PROVIDER_REGISTER_FAILED');

    let probed = 0;
    let stagedPending = 0;
    let alreadyPresent = 0;
    let rejectedByProbe = 0;
    let cursor = 0;
    const candidates = matched.items.slice(0, 500);
    const candidateChannelIds = [...new Set(candidates.map(item => item.channelId))];
    const nextOrderByChannel = new Map<string, number>();
    if (candidateChannelIds.length) {
      const { data: existingOrderRows, error: orderLoadError } = await supabase
        .from('stream_servers')
        .select('channel_id,sort_order')
        .in('channel_id', candidateChannelIds);
      if (orderLoadError) throw new Error('SOURCE_ORDER_LOOKUP_FAILED');
      for (const row of existingOrderRows || []) {
        const next = Number(row.sort_order ?? -1) + 1;
        nextOrderByChannel.set(String(row.channel_id), Math.max(nextOrderByChannel.get(String(row.channel_id)) ?? 0, next));
      }
    }
    const workers = Array.from({ length: Math.min(8, candidates.length) }, async () => {
      while (cursor < candidates.length) {
        const item = candidates[cursor++];
        const probe = await probeApprovedStreamUrl(item.streamUrl);
        probed++;
        if (probe.status !== 'working') {
          rejectedByProbe++;
          continue;
        }

        const { data: existing, error: existingError } = await supabase
          .from('stream_servers')
          .select('id')
          .eq('channel_id', item.channelId)
          .eq('stream_url', item.streamUrl)
          .limit(1);
        if (existingError) throw new Error('EXISTING_SOURCE_LOOKUP_FAILED');

        const { error: sourceError } = await supabase.from('scraper_channel_sources').upsert({
          channel_id: item.channelId,
          provider_id: providerResult.data.id,
          provider_channel_id: item.tvgId || null,
          source_url: item.streamUrl,
          source_name: item.name,
          identity_status: 'matched',
          approval_status: 'pending',
          health_status: 'working',
          last_checked_at: new Date().toISOString(),
          last_error_code: null,
          metadata: {
            source: 'fmuser_discover_json',
            fmuserTestStatus: 'pass',
            match: 'exact_normalized_name',
            logo: item.logo || null,
            resolution: item.resolution,
            bitrate: item.bitrate,
            codec: item.codec,
            latencyMs: item.latencyMs,
            probe: { httpStatus: probe.httpStatus, latencyMs: probe.latencyMs, kind: probe.kind },
          },
        }, { onConflict: 'provider_id,source_url' });
        if (sourceError) throw new Error('FMUSER_SOURCE_STAGE_FAILED');

        if (existing?.length) {
          alreadyPresent++;
          continue;
        }

        stagedPending++;
      }
    });
    await Promise.all(workers);

    return NextResponse.json({
      success: true,
      source: 'FMUSER Discover JSON export',
      inputRows: rows.length,
      normalizedRows: normalized.items.length,
      fmuserTestPassRows: fmuserPassed.length,
      exactGoPlayMatches: matched.items.length,
      unmatchedRows: matched.unmatchedCount,
      backendProbes: probed,
      probeRejected: rejectedByProbe,
      pendingApprovalCandidatesAdded: stagedPending,
      alreadyPresent,
      activeViewerSourcesChanged: false,
      note: 'Only FMUSER-tested working rows with exact existing GoPlay channel-name matches and successful backend probes are staged as pending approval. Test Fail and unrelated channels are excluded; Viewer playback sources are never changed by import.',
    }, { headers: { 'Cache-Control': 'no-store, max-age=0' } });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'FMUSER_IMPORT_FAILED';
    return NextResponse.json({ success: false, error: message }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  }
}
