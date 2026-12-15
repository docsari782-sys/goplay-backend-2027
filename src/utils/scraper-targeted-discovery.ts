import { createServiceRoleSupabaseClient } from './server-supabase';

const FMUSER_DISCOVER_URL = 'https://fmuser.net/mvp/iptv-m3u-url-test-mvp-page/discover/';

/**
 * Channel-scoped FMUSER discovery health check.
 *
 * FMUSER's Discover page is protected by Cloudflare. The worker does not
 * attempt to solve/bypass the challenge or fall back to unrelated public
 * playlists. Fresh FMUSER JSON exports are ingested through the admin-only
 * /api/scraper/fmuser/import route, which performs exact matching, Test Pass
 * filtering, a second stream probe, and Viewer backup synchronization.
 */
export async function discoverAndStageChannelBackups(channelId: string) {
  const supabase = createServiceRoleSupabaseClient();
  const { data: channel, error: channelError } = await supabase
    .from('channels').select('id,name').eq('id', channelId).maybeSingle();
  if (channelError || !channel) throw new Error('RECOVERY_CHANNEL_NOT_FOUND');

  const { data: provider } = await supabase
    .from('scraper_providers')
    .select('id,status,authorization_status')
    .eq('provider_key', 'fmuser')
    .maybeSingle();

  let fmuserSources: Array<{ id: string; approval_status: string; health_status: string }> = [];
  if (provider?.id) {
    const { data, error: sourceError } = await supabase
      .from('scraper_channel_sources')
      .select('id,approval_status,health_status')
      .eq('channel_id', String(channel.id))
      .eq('provider_id', provider.id)
      .eq('identity_status', 'matched');
    if (sourceError) throw new Error('FMUSER_SOURCE_LOOKUP_FAILED');
    fmuserSources = (data || []) as typeof fmuserSources;
  }

  let pageStatus = 0;
  let pageAccess: 'available' | 'cloudflare_blocked' | 'unreachable' = 'unreachable';
  try {
    const response = await fetch(FMUSER_DISCOVER_URL, {
      headers: {
        'user-agent': 'GoPlay-FMUSER-Integration/1.0',
        accept: 'text/html,application/json;q=0.9,*/*;q=0.8',
      },
      cache: 'no-store',
      signal: AbortSignal.timeout(12000),
    });
    pageStatus = response.status;
    pageAccess = response.status === 403 || response.status === 503
      ? 'cloudflare_blocked'
      : response.ok ? 'available' : 'unreachable';
    await response.body?.cancel();
  } catch {
    pageAccess = 'unreachable';
  }

  return {
    channelId,
    channelName: channel.name,
    provider: 'fmuser',
    pageStatus,
    pageAccess,
    fmuserCandidatesStored: fmuserSources?.length ?? 0,
    approvedWorkingBackups: (fmuserSources || []).filter(source =>
      source.approval_status === 'approved' && source.health_status === 'working').length,
    newCandidatesStaged: 0,
    activeSourcesChanged: false,
    note: pageAccess === 'cloudflare_blocked'
      ? 'FMUSER Cloudflare denied the backend request. No challenge bypass or unrelated playlist fallback is attempted. Import an FMUSER JSON export through the admin-only import route or allow the backend service to access this Discover endpoint.'
      : 'FMUSER page reachability was checked. Fresh catalog ingestion is handled by the FMUSER JSON import route; existing Viewer sources were not changed.',
  };
}
