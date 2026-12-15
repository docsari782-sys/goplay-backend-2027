import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, createServiceRoleSupabaseClient } from '@/utils/server-supabase';
import { matchCatalogToExistingChannels } from '@/utils/scraper-engine';
import { probeApprovedStreamUrl } from '@/utils/scraper-safe-probe';
import { discoverPublicCatalog, PUBLIC_CATALOG_PROVIDERS } from '@/utils/scraper-public-catalogs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * Discover channel candidates from curated public catalogs.
 * A provider must be explicitly authorized before any discovered URL is
 * activated. Public availability and playlist-data licensing are not proof
 * of redistribution rights for the underlying broadcast.
 */
export async function POST(request: NextRequest) {
  const unauthorized = requireAdmin(request);
  if (unauthorized) return unauthorized;

  try {
    const supabase = createServiceRoleSupabaseClient();
    const { data: channelRows, error: channelError } = await supabase
      .from('channels')
      .select('id,name,country,language,stream_url')
      .eq('active', true)
      .eq('is_active', true);
    if (channelError) throw new Error('GOPlay_CHANNEL_LOOKUP_FAILED');
    const channels = (channelRows || []) as Array<{ id: string; name: string; stream_url: string | null }>;

    const summaries: Array<Record<string, unknown>> = [];
    const providerResults = await Promise.all(PUBLIC_CATALOG_PROVIDERS.map(async provider => {
      const imported = await discoverPublicCatalog(provider.key);
      const matched = matchCatalogToExistingChannels(imported.items, channels);
      const registration = await supabase.from('scraper_providers').upsert({
        provider_key: provider.key,
        display_name: provider.name,
        adapter_type: 'public_m3u_catalog',
        status: 'enabled',
      }, { onConflict: 'provider_key' })
        .select('id,authorization_status')
        .single();
      if (registration.error || !registration.data) throw new Error('PUBLIC_PROVIDER_REGISTER_FAILED');

      // Authorization is a provider-level gate. Until an owner has verified
      // the provider's rights, discovery is report-only and cannot change Viewer.
      if (registration.data.authorization_status !== 'approved') {
        return {
          provider: provider.key,
          catalogRows: imported.items.length,
          exactMatches: matched.items.length,
          authorizationStatus: registration.data.authorization_status || 'pending',
          activated: 0,
          probed: 0,
          rejected: 0,
          unmatched: matched.unmatchedCount,
        };
      }

      const candidates = matched.items.slice(0, 600);
      let cursor = 0;
      let probed = 0, rejected = 0, mainAdded = 0, backupsAdded = 0, duplicates = 0;
      const workers = Array.from({ length: Math.min(6, candidates.length) }, async () => {
        while (cursor < candidates.length) {
          const item = candidates[cursor++];
          const probe = await probeApprovedStreamUrl(item.streamUrl);
          probed++;
          if (probe.status !== 'working') { rejected++; continue; }
          const channel = (channels || []).find(row => row.id === item.channelId);
          if (!channel) { rejected++; continue; }
          const primary = typeof typeof channel.stream_url === 'string' ? channel.stream_url.trim() : '';
          if (primary === item.streamUrl) { duplicates++; continue; }

          const { data: existing, error: existingError } = await supabase
            .from('stream_servers').select('id')
            .eq('channel_id', item.channelId).eq('stream_url', item.streamUrl).limit(1);
          if (existingError) throw new Error('EXISTING_SOURCE_LOOKUP_FAILED');
          if (existing?.length) { duplicates++; continue; }

          const { data: activeServers, error: serversError } = await supabase
            .from('stream_servers').select('sort_order')
            .eq('channel_id', item.channelId).eq('active', true)
            .order('sort_order', { ascending: true });
          if (serversError) throw new Error('CHANNEL_SOURCE_LIST_FAILED');

          let role: 'main' | 'backup' = 'backup';
          if (!primary && (!activeServers || activeServers.length === 0)) {
            const { data: saved, error: saveError } = await supabase.from('channels')
              .update({ stream_url: item.streamUrl, updated_at: new Date().toISOString() })
              .eq('id', item.channelId).or('stream_url.is.null,stream_url.eq.')
              .select('id').maybeSingle();
            if (saveError) throw new Error('MAIN_SOURCE_SAVE_FAILED');
            if (saved) { role = 'main'; mainAdded++; }
          }
          if (role === 'backup') {
            const nextOrder = Math.max(0, ...(activeServers || []).map((row: { sort_order: number | null }) => Number(row.sort_order) || 0)) + 1;
            const { error: insertError } = await supabase.from('stream_servers').insert({
              channel_id: item.channelId, name: item.name || provider.name,
              stream_url: item.streamUrl, scheme: 0, drm: null, headers: {},
              has_header: false, has_vpn_detection: false, sort_order: nextOrder,
              active: true, health_status: 'working', latency_ms: probe.latencyMs,
              last_checked_at: new Date().toISOString(),
            });
            if (insertError) throw new Error('BACKUP_SOURCE_SAVE_FAILED');
            backupsAdded++;
          }

          const { error: auditError } = await supabase.from('scraper_channel_sources').upsert({
            channel_id: item.channelId, provider_id: registration.data.id,
            provider_channel_id: item.tvgId || null, source_url: item.streamUrl,
            source_name: item.name, identity_status: 'matched',
            approval_status: 'approved', health_status: 'working',
            last_checked_at: new Date().toISOString(), last_error_code: null,
            metadata: {
              source: provider.key, sourceRole: role, automaticSync: true,
              attribution: provider.attribution, catalogLicense: provider.catalogLicense,
              streamRightsGate: 'provider_authorization_approved',
              match: 'exact_normalized_name',
              probe: { httpStatus: probe.httpStatus, latencyMs: probe.latencyMs, kind: probe.kind },
            },
          }, { onConflict: 'provider_id,source_url' });
          if (auditError) throw new Error('PUBLIC_SOURCE_AUDIT_SAVE_FAILED');
        }
      });
      await Promise.all(workers);
      return {
        provider: provider.key, catalogRows: imported.items.length,
        exactMatches: matched.items.length, authorizationStatus: 'approved',
        probed, rejected, mainSourcesAdded: mainAdded, backupsAdded,
        duplicates, unmatched: matched.unmatchedCount,
      };
    }));

    summaries.push(...providerResults);
    return NextResponse.json({
      success: true,
      providers: summaries,
      note: 'Existing primary sources are never overwritten. Healthy exact-name matches are added as first primary only when no primary or active server exists; otherwise they are appended as backups. Providers not explicitly authorized remain report-only.',
    }, { headers: { 'Cache-Control': 'no-store, max-age=0' } });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'PUBLIC_DISCOVERY_FAILED';
    return NextResponse.json({ success: false, error: message }, {
      status: 400, headers: { 'Cache-Control': 'no-store' },
    });
  }
}
