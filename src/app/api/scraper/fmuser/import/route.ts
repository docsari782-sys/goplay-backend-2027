import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, createServiceRoleSupabaseClient } from '@/utils/server-supabase';
import { extractScraperRows, matchCatalogToExistingChannels, normalizeScraperCatalog } from '@/utils/scraper-engine';
import { probeApprovedStreamUrl } from '@/utils/scraper-safe-probe';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * Imports the owner's FMUSER Discover JSON export. Only Test Pass rows that
 * exactly match an existing active GoPlay channel are considered. After a
 * second backend probe, each new URL is appended as an active backup after
 * the existing primary/backup order. Existing sources are never overwritten.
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
    let activated = 0;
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
          approval_status: 'approved',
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

        const nextSortOrder = nextOrderByChannel.get(item.channelId) ?? 0;
        nextOrderByChannel.set(item.channelId, nextSortOrder + 1);

        const { error: insertError } = await supabase.from('stream_servers').insert({
          channel_id: item.channelId,
          name: `FMUSER Backup - ${item.name}`.slice(0, 120),
          stream_url: item.streamUrl,
          scheme: /\\.mpd(?:$|\\?)/i.test(item.streamUrl) ? 1 : 0,
          drm: null,
          headers: {},
          has_header: false,
          has_vpn_detection: false,
          sort_order: nextSortOrder,
          active: true,
          health_status: 'working',
          latency_ms: probe.latencyMs,
          last_checked_at: new Date().toISOString(),
        });
        if (insertError) throw new Error('VIEWER_BACKUP_INSERT_FAILED');
        activated++;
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
      activeBackupsAdded: activated,
      alreadyPresent,
      activeViewerSourcesChanged: activated > 0,
      note: 'Only FMUSER Test Pass rows with exact existing GoPlay channel-name matches and successful backend probes are appended after existing sources. Test Fail and unrelated channels are excluded; existing primary sources are preserved.',
    }, { headers: { 'Cache-Control': 'no-store, max-age=0' } });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'FMUSER_IMPORT_FAILED';
    return NextResponse.json({ success: false, error: message }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  }
}
