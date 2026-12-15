import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, createServiceRoleSupabaseClient } from '@/utils/server-supabase';
import { matchCatalogToExistingChannels, normalizeScraperCatalog, parseM3uCatalog } from '@/utils/scraper-engine';
import { probeApprovedStreamUrl } from '@/utils/scraper-safe-probe';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Global and regional public indexes are discovery inputs only.
// Exact matching keeps results limited to channels already in GoPlay.
const PUBLIC_PLAYLISTS = [
  { key: 'iptv-org-worldwide', url: 'https://iptv-org.github.io/iptv/index.m3u' },
  { key: 'iptv-org-asia', url: 'https://iptv-org.github.io/iptv/regions/asia.m3u' },
  { key: 'iptv-org-bangladesh', url: 'https://raw.githubusercontent.com/iptv-org/iptv/master/streams/bd.m3u' },
  { key: 'doubo-worldwide', url: 'https://cdn.jsdelivr.net/gh/streamline-iptv/iptv-playlists@dist/index.m3u' },
  { key: 'bdix-iptv-master', url: 'https://raw.githubusercontent.com/saeidrahmanbd/BDIX-IPTV/main/IPTV-Playlist.m3u' },
  { key: 'bdix-iptv-international', url: 'https://raw.githubusercontent.com/saeidrahmanbd/BDIX-IPTV/main/International-Playlist.m3u' },
  { key: 'shadman-bd-iptv', url: 'https://raw.githubusercontent.com/Shadmanislam/bdiptv/master/BD%20IPTV.m3u' },
] as const;

async function fetchPlaylist(url: string): Promise<string> {
  const response = await fetch(url, {
    headers: { 'user-agent': 'GoPlay-ChannelDiscovery/1.0', accept: 'text/plain,*/*' },
    cache: 'no-store',
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error('PLAYLIST_FETCH_FAILED');
  const text = await response.text();
  if (text.length > 24 * 1024 * 1024) throw new Error('PLAYLIST_TOO_LARGE');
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

    const fetched = await Promise.allSettled(PUBLIC_PLAYLISTS.map(async (source) => ({
      source: source.key,
      rows: parseM3uCatalog(await fetchPlaylist(source.url)),
    })));
    const sourceErrors: string[] = [];
    const rows = fetched.flatMap((result, index) => {
      if (result.status === 'fulfilled') {
        return result.value.rows.map((row) => ({
          ...row,
          source: result.value.source,
        }));
      }
      sourceErrors.push(PUBLIC_PLAYLISTS[index].key);
      return [];
    });

    const normalized = normalizeScraperCatalog(rows);
    const sourceByUrl = new Map<string, string>();
    for (const row of rows) {
      const url = String(row.url || '').trim().toLowerCase();
      if (url && !sourceByUrl.has(url)) sourceByUrl.set(url, String(row.source || 'unknown'));
    }
    const matched = matchCatalogToExistingChannels(normalized.items, channels || []);
    const requestBody = await request.json().catch(() => ({}));
    const requestedChannelId = typeof requestBody?.channelId === 'string' ? requestBody.channelId.trim() : '';
    const scoped = requestedChannelId
      ? matched.items.filter(item => item.channelId === requestedChannelId)
      : matched.items;
    const maxChecks = Math.min(200, Math.max(1, Math.floor(Number(requestBody?.limit || 100))));
    const candidates = scoped.map((item) => ({
      channelId: item.channelId,
      channelName: item.channelName,
      catalogName: item.name,
      streamUrl: item.streamUrl,
      source: sourceByUrl.get(item.streamUrl.toLowerCase()) || 'public-playlist-index',
      duplicateCount: item.duplicateCount,
      approvalRequired: true,
    }));

    let cursor = 0;
    const checks: Array<Record<string, unknown>> = [];
    const toCheck = candidates.slice(0, maxChecks);
    const workers = Array.from({ length: Math.min(8, toCheck.length) }, async () => {
      while (cursor < toCheck.length) {
        const item = toCheck[cursor++];
        const health = await probeApprovedStreamUrl(item.streamUrl);
        checks.push({
          ...item,
          status: health.status,
          httpStatus: health.httpStatus,
          latencyMs: health.latencyMs,
          kind: health.kind,
          errorCode: health.errorCode,
        });
      }
    });
    await Promise.all(workers);

    return NextResponse.json({
      success: true,
      mode: 'read-only-targeted-public-discovery',
      targetScope: requestedChannelId ? 'one_existing_goplay_channel' : 'existing_active_goplay_channels_only',
      playlistsConfigured: PUBLIC_PLAYLISTS.length,
      playlistsChecked: PUBLIC_PLAYLISTS.length - sourceErrors.length,
      sourceErrors,
      existingActiveChannels: channels?.length || 0,
      catalogRows: rows.length,
      rejectedRows: normalized.rejected,
      matchedCandidateCount: candidates.length,
      checkedCount: checks.length,
      uncheckedCount: Math.max(0, candidates.length - checks.length),
      workingCount: checks.filter((item) => item.status === 'working').length,
      candidates,
      checks,
      note: 'Discovery is read-only. Exact channel-name matching prevents unrelated channel imports. Network health is not full Android playback validation; verify the source is covered by the applicable distribution rights before Viewer activation.',
    }, { headers: { 'Cache-Control': 'no-store, max-age=0' } });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'PUBLIC_DISCOVERY_FAILED';
    return NextResponse.json({ success: false, error: message }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  }
}
