import { createServiceRoleSupabaseClient } from './server-supabase';

const FMUSER_DISCOVER_URL = 'https://fmuser.net/mvp/iptv-m3u-url-test-mvp-page/discover/';

/**
 * Channel-scoped FMUSER discovery health check.
 *
 * FMUSER catalog access is public and does not require a user login or browser
 * cookie. The worker makes an ordinary server-side request only; it does not
 * bypass Cloudflare challenges. Catalog extraction still requires a confirmed
 * public export/API response format. Until that is implemented, this function
 * only reports reachability and existing staged sources.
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
        'user-agent': 'Mozilla/5.0',
        accept: 'text/html,application/json;q=0.9,*/*;q=0.8',
      },
      cache: 'no-store',
      redirect: 'manual',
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
    fmuserCandidatesStored: fmuserSources.length,
    approvedWorkingBackups: fmuserSources.filter(source =>
      source.approval_status === 'approved' && source.health_status === 'working').length,
    newCandidatesStaged: 0,
    activeSourcesChanged: false,
    note: pageAccess === 'cloudflare_blocked'
      ? 'FMUSER blocked this ordinary server-side request. No challenge bypass was attempted.'
      : pageAccess === 'unreachable'
        ? 'FMUSER could not be reached by the backend. Existing Viewer sources were not changed.'
        : 'FMUSER public page is reachable, but catalog extraction is not yet implemented. Existing Viewer sources were not changed.',
  };
}
