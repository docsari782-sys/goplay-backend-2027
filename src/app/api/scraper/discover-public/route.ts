import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, createServiceRoleSupabaseClient } from '@/utils/server-supabase';
import { matchCatalogToExistingChannels, normalizeScraperCatalog, parseM3uCatalog } from '@/utils/scraper-engine';
import { probeApprovedStreamUrl } from '@/utils/scraper-safe-probe';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Curated public playlist indexes. Their entries are candidates, not endorsements
// or proof of broadcast/distribution rights. Only exact GoPlay channel matches
// are returned, and no Viewer/production rows are changed by this endpoint.
const PUBLIC_PLAYLISTS = [
  { key: 'iptv-org-bangladesh', url: 'https://raw.githubusercontent.com/iptv-org/iptv/master/streams/bd.m3u' },
  { key: 'bdix-iptv-master', url: 'https://raw.githubusercontent.com/saeidrahmanbd/BDIX-IPTV/main/IPTV-Playlist.m3u' },
  { key: 'bdix-iptv-international', url: 'https://raw.githubusercontent.com/saeidrahmanbd/BDIX-IPTV/main/International-Playlist.m3u' },
] as const;

async function fetchPlaylist(url: string): Promise<string> {
  const response = await fetch(url, {
    headers: { 'user-agent': 'GoPlay-ChannelDiscovery/1.0', accept: 'text/plain,*/*' },
    cache: 'no-store',
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw new Error('PLAYLIST_FETCH_FAILED');
  const text = await response.text();
  if (text.length > 12 * 1024 * 1024) throw new Error('PLAYLIST_TOO_LARGE');
  return text;
}

export async function POST(request: NextRequest) {
  const unauthorized = requireAdmin(request);
  if (unauthorized) return unauthorized;

  try {
    const supabase = createServiceRoleSupabaseClient();
    const { data: channels, error } = await supabase
      .from('channels')
      .select('id,name,country,language')
      .eq('active', true)
      .eq('is_active', true);
    if (error) throw new Error('CHANNEL_LOOKUP_FAILED');

    const bdChannels = (channels || []).filter((channel) => {
      const country = String(channel.country || '').toLowerCase();
      return !country || ['bd', 'bangladesh', 'বাংলাদেশ'].includes(country);
    });
    const fetched = await Promise.allSettled(PUBLIC_PLAYLISTS.map(async (source) => ({
      source: source.key,
      rows: parseM3uCatalog(await fetchPlaylist(source.url)),
    })));

    const sourceErrors: string[] = [];
    const rows = fetched.flatMap((result, index) => {
      if (result.status === 'fulfilled') {
        return result.value.rows.map((row) => ({ ...row, country: 'Bangladesh', group: String(row.group || ''), language: 'Bengali', source: result.value.source }));
      }
      sourceErrors.push(PUBLIC_PLAYLISTS[index].key);
      return [];
    });

    const normalized = normalizeScraperCatalog(rows);
    const matched = matchCatalogToExistingChannels(normalized.items, bdChannels);
    const requestBody = await request.json().catch(() => ({}));
    const maxChecks = Math.min(100, Math.max(1, Number(requestBody?.limit || 60)));
    const candidates = matched.items.slice(0, maxChecks);
    let cursor = 0;
    const checks: Array<Record<string, unknown>> = [];
    const workers = Array.from({ length: Math.min(5, candidates.length) }, async () => {
      while (cursor < candidates.length) {
        const item = candidates[cursor++];
        const health = await probeApprovedStreamUrl(item.streamUrl);
        checks.push({
          channelId: item.channelId,
          channelName: item.channelName,
          streamUrl: item.streamUrl,
          provider: 'public-playlist-index',
          catalogName: item.name,
          status: health.status,
          httpStatus: health.httpStatus,
          latencyMs: health.latencyMs,
          kind: health.kind,
          errorCode: health.errorCode,
          approvalRequired: true,
        });
      }
    });
    await Promise.all(workers);

    return NextResponse.json({
      success: true,
      mode: 'read-only-public-discovery',
      targetScope: 'existing_active_bangladesh_channels_only',
      playlistsChecked: PUBLIC_PLAYLISTS.length - sourceErrors.length,
      sourceErrors,
      existingBangladeshChannels: bdChannels.length,
      catalogRows: rows.length,
      matchedCandidateCount: matched.items.length,
      checkedCount: checks.length,
      workingCount: checks.filter((item) => item.status === 'working').length,
      candidates: checks,
      note: 'No database or Viewer playback settings were changed. A working network probe is not proof of full device playback or redistribution rights; approve only sources covered by your channel agreements.',
    }, { headers: { 'Cache-Control': 'no-store, max-age=0' } });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'PUBLIC_DISCOVERY_FAILED';
    return NextResponse.json({ success: false, error: message }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  }
}
