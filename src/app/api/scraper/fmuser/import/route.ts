import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, createServiceRoleSupabaseClient } from '@/utils/server-supabase';
import { extractScraperRows, matchCatalogToExistingChannels, normalizeScraperCatalog } from '@/utils/scraper-engine';
import { probeApprovedStreamUrl } from '@/utils/scraper-safe-probe';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const MAX_IMPORT_BYTES = 16 * 1024 * 1024;

async function readBoundedTextBody(request: Request): Promise<string> {
  const reader = request.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_IMPORT_BYTES) {
        await reader.cancel();
        throw new Error('FMUSER_EXPORT_TOO_LARGE');
      }
      chunks.push(decoder.decode(value, { stream: true }));
    }
    chunks.push(decoder.decode());
    return chunks.join('');
  } finally {
    reader.releaseLock();
  }
}

/**
 * Imports the owner's FMUSER Discover JSON export. Only rows identified as
 * working by FMUSER's Test Pass fields (or its testedAt + latency export
 * signature) and exact existing GoPlay channel-name matches are considered.
 * Candidates are probed again and automatically synced after a fresh health probe. Viewer playback
 * rows are updated only by adding a first primary or an additional backup.
 */
export async function POST(request: NextRequest) {
  const unauthorized = requireAdmin(request);
  if (unauthorized) return unauthorized;

  try {
    const contentLength = Number(request.headers.get('content-length') || 0);
    if (contentLength > MAX_IMPORT_BYTES) {
      return NextResponse.json({ success: false, error: 'FMUSER export exceeds the 16 MB limit' }, { status: 413 });
    }

    const rawPayload = await readBoundedTextBody(request);
    let payload: unknown;
    try {
      payload = JSON.parse(rawPayload);
    } catch {
      // FMUSER may export a plain M3U/M3U8 playlist instead of JSON.
      payload = rawPayload;
    }
    const rows = extractScraperRows(payload);
    const normalized = normalizeScraperCatalog(rows);
    const fmuserPassed = normalized.items.filter(item => item.status === 'working');
    // M3U exports have no per-row Test Pass metadata; their URLs must be
    // validated by our bounded backend probe before they can be staged.
    const eligibleForProbe = normalized.items.filter(item =>
      item.status === 'working' || item.catalogFormat === 'm3u');
    const supabase = createServiceRoleSupabaseClient();

    const { data: channels, error: channelError } = await supabase
      .from('channels')
      .select('id,name,country,language,stream_url')
      .eq('active', true)
      .eq('is_active', true);
    if (channelError) throw new Error('GOPlay_CHANNEL_LOOKUP_FAILED');

    const matched = matchCatalogToExistingChannels(eligibleForProbe, channels || []);
    const providerResult = await supabase
      .from('scraper_providers')
      .upsert({
        provider_key: 'fmuser',
        display_name: 'FMUSER Discover',
        adapter_type: 'fmuser_json_export',
        status: 'enabled',
      }, { onConflict: 'provider_key' })
      .select('id')
      .single();
    if (providerResult.error || !providerResult.data) throw new Error('FMUSER_PROVIDER_REGISTER_FAILED');

    let probed = 0;
    let mainSourcesAdded = 0;
    let backupsAdded = 0;
    let alreadyPresent = 0;
    let rejectedByProbe = 0;
    let cursor = 0;
    const candidates = matched.items.slice(0, 500);
    const workers = Array.from({ length: Math.min(8, candidates.length) }, async () => {
      while (cursor < candidates.length) {
        const item = candidates[cursor++];
        const probe = await probeApprovedStreamUrl(item.streamUrl);
        probed++;
        if (probe.status !== 'working') {
          rejectedByProbe++;
          continue;
        }

        const channel = (channels || []).find(row => row.id === item.channelId);
        if (!channel) { rejectedByProbe++; continue; }

        const currentPrimary = typeof channel.stream_url === 'string' ? channel.stream_url.trim() : '';
        if (currentPrimary === item.streamUrl) {
          alreadyPresent++;
          continue;
        }

        const { data: existing, error: existingError } = await supabase
          .from('stream_servers')
          .select('id,sort_order,stream_url,active')
          .eq('channel_id', item.channelId)
          .eq('stream_url', item.streamUrl)
          .limit(1);
        if (existingError) throw new Error('EXISTING_SOURCE_LOOKUP_FAILED');
        if (existing?.length) {
          alreadyPresent++;
          continue;
        }

        const { data: activeServers, error: activeServersError } = await supabase
          .from('stream_servers')
          .select('id,sort_order')
          .eq('channel_id', item.channelId)
          .eq('active', true)
          .order('sort_order', { ascending: true });
        if (activeServersError) throw new Error('CHANNEL_SOURCE_LIST_FAILED');

        let role: 'main' | 'backup' = 'backup';
        if (!currentPrimary && (!activeServers || activeServers.length === 0)) {
          const { data: updatedChannel, error: mainUpdateError } = await supabase
            .from('channels')
            .update({ stream_url: item.streamUrl, updated_at: new Date().toISOString() })
            .eq('id', item.channelId)
            .or('stream_url.is.null,stream_url.eq.')
            .select('id')
            .maybeSingle();
          if (mainUpdateError) throw new Error('MAIN_SOURCE_SAVE_FAILED');
          if (updatedChannel) {
            mainSourcesAdded++;
            role = 'main';
          } else {
            // Another worker may have filled the primary concurrently; safely fall back to backup.
            const { data: latestChannel, error: latestError } = await supabase
              .from('channels').select('stream_url').eq('id', item.channelId).maybeSingle();
            if (latestError || !latestChannel) throw new Error('MAIN_SOURCE_RECHECK_FAILED');
            if (latestChannel.stream_url === item.streamUrl) { alreadyPresent++; continue; }
          }
        }

        if (role === 'backup') {
          const nextSortOrder = Math.max(0, ...(activeServers || []).map(row => Number(row.sort_order) || 0)) + 1;
          const { error: backupInsertError } = await supabase.from('stream_servers').insert({
            channel_id: item.channelId,
            name: item.name || 'FMUSER Backup',
            stream_url: item.streamUrl,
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
          });
          if (backupInsertError) throw new Error('BACKUP_SOURCE_SAVE_FAILED');
          backupsAdded++;
        }

        const { error: auditError } = await supabase.from('scraper_channel_sources').upsert({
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
            sourceRole: role,
            automaticSync: true,
            catalogFormat: item.catalogFormat,
            match: 'exact_normalized_name',
            logo: item.logo || null,
            resolution: item.resolution,
            bitrate: item.bitrate,
            codec: item.codec,
            latencyMs: item.latencyMs,
            probe: { httpStatus: probe.httpStatus, latencyMs: probe.latencyMs, kind: probe.kind },
          },
        }, { onConflict: 'provider_id,source_url' });
        if (auditError) throw new Error('FMUSER_SOURCE_AUDIT_SAVE_FAILED');

      }
    });
    await Promise.all(workers);

    return NextResponse.json({
      success: true,
      source: 'FMUSER Discover export (JSON or M3U/M3U8)',
      inputRows: rows.length,
      normalizedRows: normalized.items.length,
      fmuserTestPassRows: fmuserPassed.length,
      m3uRowsQueuedForBackendProbe: normalized.items.filter(item => item.catalogFormat === 'm3u').length,
      exactGoPlayMatches: matched.items.length,
      unmatchedRows: matched.unmatchedCount,
      backendProbes: probed,
      probeRejected: rejectedByProbe,
      mainSourcesAdded,
      backupsAdded,
      pendingApprovalCandidatesAdded: 0,
      alreadyPresent,
      activeViewerSourcesChanged: mainSourcesAdded > 0 || backupsAdded > 0,
      note: 'Only healthy URLs with exact existing GoPlay channel-name matches are synced automatically. If a channel has no primary source and no active server, the URL becomes channels.stream_url; otherwise it is appended as a lower-priority active stream_server backup. Existing primary URLs are never replaced.',
    }, { headers: { 'Cache-Control': 'no-store, max-age=0' } });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'FMUSER_IMPORT_FAILED';
    const status = message === 'FMUSER_EXPORT_TOO_LARGE' ? 413 : 400;
    return NextResponse.json({ success: false, error: message }, { status, headers: { 'Cache-Control': 'no-store' } });
  }
}
