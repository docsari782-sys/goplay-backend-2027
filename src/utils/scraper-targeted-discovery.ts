import { createServiceRoleSupabaseClient } from './server-supabase';
import { getFmuserSessionCookie } from './fmuser-session';

const FMUSER_DISCOVER_URL = 'https://fmuser.net/mvp/iptv-m3u-url-test-mvp-page/discover/';
const CHALLENGE_MARKERS = /cf-chl-|challenge-platform|just a moment|attention required|enable javascript and cookies to continue/i;

type ProbeResult = {
  status: number;
  access: 'available' | 'cloudflare_blocked' | 'unreachable';
  challenge: boolean;
};

/** Make one bounded request to the known FMUSER Discover URL. Never follows redirects. */
async function probeFmuser(cookie?: string): Promise<ProbeResult> {
  try {
    const response = await fetch(FMUSER_DISCOVER_URL, {
      headers: {
        'user-agent': 'Mozilla/5.0',
        accept: 'text/html,application/json;q=0.9,*/*;q=0.8',
        ...(cookie ? { cookie } : {}),
      },
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(12000),
    });
    const status = response.status;
    const contentType = response.headers.get('content-type') || '';
    // Read only a bounded prefix; never buffer a potentially large catalog page.
    let prefix = '';
    if (response.body) {
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      try {
        const { value } = await reader.read();
        if (value) prefix = decoder.decode(value.slice(0, 24000));
      } finally {
        await reader.cancel().catch(() => undefined);
      }
    }
    const challenge = CHALLENGE_MARKERS.test(prefix) ||
      /text\/html/i.test(contentType) && /<title>[^<]*(?:checking your browser|just a moment|attention required)/i.test(prefix);
    if (status === 403 || status === 503 || challenge) {
      return { status, access: 'cloudflare_blocked', challenge };
    }
    return { status, access: status >= 200 && status < 300 ? 'available' : 'unreachable', challenge: false };
  } catch {
    return { status: 0, access: 'unreachable', challenge: false };
  }
}

/**
 * Channel-scoped FMUSER discovery health check.
 *
 * An optional Cookie header may reuse an authorized Kiwi/browser clearance
 * session (for example cf_clearance); FMUSER account login is not required.
 * If no cookie is configured or the cookie request is blocked, try the public
 * endpoint once without a cookie. No Cloudflare challenge is bypassed.
 *
 * This currently checks reachability only. It does not yet extract catalog
 * entries or stage new candidates.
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

  let cookie: string | null = null;
  try {
    cookie = await getFmuserSessionCookie();
  } catch {
    // A missing/unreadable optional session must not disable public discovery.
    cookie = null;
  }

  let sessionProbe: ProbeResult | null = null;
  let publicProbe: ProbeResult | null = null;
  let sessionUsed = false;
  let finalProbe: ProbeResult;

  if (cookie) {
    sessionProbe = await probeFmuser(cookie);
    if (sessionProbe.access === 'available') {
      finalProbe = sessionProbe;
      sessionUsed = true;
    } else {
      publicProbe = await probeFmuser();
      finalProbe = publicProbe;
    }
  } else {
    publicProbe = await probeFmuser();
    finalProbe = publicProbe;
  }

  const approvedWorkingBackups = fmuserSources.filter(source =>
    source.approval_status === 'approved' && source.health_status === 'working').length;

  return {
    channelId,
    channelName: channel.name,
    provider: 'fmuser',
    pageStatus: finalProbe.status,
    pageAccess: finalProbe.access,
    optionalBrowserSessionConfigured: Boolean(cookie),
    sessionProbeStatus: sessionProbe?.status ?? null,
    publicProbeStatus: publicProbe?.status ?? null,
    sessionUsed,
    fmuserCandidatesStored: fmuserSources.length,
    approvedWorkingBackups,
    newCandidatesStaged: 0,
    activeSourcesChanged: false,
    note: finalProbe.access === 'cloudflare_blocked'
      ? 'FMUSER returned a Cloudflare challenge or block for both available request paths. No challenge bypass was attempted.'
      : finalProbe.access === 'unreachable'
        ? 'FMUSER could not be reached by the backend. Existing Viewer sources were not changed.'
        : 'FMUSER page is reachable, but catalog extraction is not yet implemented. Existing Viewer sources were not changed.',
  };
}
