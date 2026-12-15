import { createServiceRoleSupabaseClient } from './server-supabase';
import { matchCatalogToExistingChannels, normalizeScraperCatalog, parseM3uCatalog } from './scraper-engine';
import { probeApprovedStreamUrl } from './scraper-safe-probe';

const INDEXES = [
  { key: 'iptv-org-worldwide', url: 'https://iptv-org.github.io/iptv/index.m3u' },
  { key: 'iptv-org-asia', url: 'https://iptv-org.github.io/iptv/regions/asia.m3u' },
  { key: 'iptv-org-bangladesh', url: 'https://raw.githubusercontent.com/iptv-org/iptv/master/streams/bd.m3u' },
  { key: 'streamline-worldwide', url: 'https://cdn.jsdelivr.net/gh/streamline-iptv/iptv-playlists@dist/index.m3u' },
  { key: 'bdix-international', url: 'https://raw.githubusercontent.com/saeidrahmanbd/BDIX-IPTV/main/International-Playlist.m3u' },
] as const;

export async function discoverAndStageChannelBackups(channelId: string) {
  const supabase = createServiceRoleSupabaseClient();
  const { data: channel, error: channelError } = await supabase
    .from('channels').select('id,name').eq('id', channelId).maybeSingle();
  if (channelError || !channel) throw new Error('RECOVERY_CHANNEL_NOT_FOUND');

  const settled = await Promise.allSettled(INDEXES.map(async index => {
    const response = await fetch(index.url, {
      headers: { 'user-agent': 'GoPlay-TargetedRecovery/1.0', accept: 'text/plain,*/*' },
      cache: 'no-store',
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error('INDEX_FETCH_FAILED');
    const body = await response.text();
    if (body.length > 20 * 1024 * 1024) throw new Error('INDEX_TOO_LARGE');
    return { index, rows: parseM3uCatalog(body) };
  }));

  const matchedCandidates: Array<{ providerKey: string; name: string; url: string }> = [];
  for (const result of settled) {
    if (result.status !== 'fulfilled') continue;
    const normalized = normalizeScraperCatalog(result.value.rows);
    const matched = matchCatalogToExistingChannels(normalized.items, [channel]).items;
    for (const item of matched) {
      matchedCandidates.push({
        providerKey: result.value.index.key,
        name: item.name,
        url: item.streamUrl,
      });
    }
  }

  const unique = [...new Map(matchedCandidates.map(item => [item.url, item])).values()].slice(0, 80);
  let probed = 0;
  let working = 0;
  let staged = 0;

  for (const candidate of unique) {
    const probe = await probeApprovedStreamUrl(candidate.url);
    probed++;
    if (probe.status !== 'working') continue;
    working++;

    const { data: provider, error: providerError } = await supabase
      .from('scraper_providers')
      .upsert({
        provider_key: candidate.providerKey,
        display_name: candidate.providerKey,
        adapter_type: 'public_m3u_index',
        status: 'setup_required',
        authorization_status: 'pending',
      }, { onConflict: 'provider_key' })
      .select('id')
      .single();
    if (providerError || !provider) throw new Error('RECOVERY_PROVIDER_REGISTER_FAILED');

    const { error: sourceError } = await supabase
      .from('scraper_channel_sources')
      .upsert({
        channel_id: String(channel.id),
        provider_id: provider.id,
        source_url: candidate.url,
        source_name: candidate.name,
        identity_status: 'matched',
        approval_status: 'pending',
        health_status: 'working',
        last_checked_at: new Date().toISOString(),
        last_error_code: null,
        metadata: { match: 'exact_normalized_name', probe: { httpStatus: probe.httpStatus, latencyMs: probe.latencyMs, kind: probe.kind } },
      }, { onConflict: 'provider_id,source_url' });
    if (sourceError) throw new Error('RECOVERY_CANDIDATE_STAGE_FAILED');
    staged++;
  }

  return {
    channelId,
    channelName: channel.name,
    indexesChecked: settled.filter(result => result.status === 'fulfilled').length,
    indexesFailed: settled.filter(result => result.status === 'rejected').length,
    candidatesMatched: unique.length,
    candidatesProbed: probed,
    workingCandidates: working,
    stagedForApproval: staged,
    activeSourcesChanged: false,
    note: 'Candidates are exact-name matched, network-probed, and staged pending approval; Viewer playback rows are not modified.',
  };
}
