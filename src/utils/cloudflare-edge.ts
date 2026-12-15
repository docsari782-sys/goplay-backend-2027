import { isValidAdminToken, createServiceRoleSupabaseClient } from './server-supabase';

export interface CloudflareLiveDevice {
  device_id: string;
  device_name: string | null;
  app_version: string | null;
  status: string;
  current_page: string | null;
  current_channel_id: string | null;
  current_channel_name: string | null;
  current_event_name: string | null;
  country_code: string;
  last_active_at: string;
}

export interface CloudflareLiveStats {
  generated_at: string;
  offline_ttl_ms: number;
  total_active_users: number;
  watching_users: number;
  browsing_users: number;
  pending_presence_flush: number;
  pending_playback_flush: number;
  last_flush_at: string | null;
  last_flush_error: string | null;
  top_channels: Array<{ channel_id: string; channel_name: string; viewers: number }>;
  countries: Record<string, number>;
  active_devices: CloudflareLiveDevice[];
}

export interface CloudflareEdgeHealth {
  ok: boolean;
  service: string;
  routing_mode: string;
  canary_percent: number;
  timestamp: string;
}

export function getCloudflareEdgeConfig() {
  const edgeUrl = (process.env.CLOUDFLARE_EDGE_URL || 'https://goplay-edge-proxy.nehaldiu.workers.dev')
    .trim().replace(/\\/+$/, '');
  return {
    edgeUrl,
    adminApiKey: (process.env.CLOUDFLARE_ADMIN_API_KEY || '').trim(),
    purgeSecret: (process.env.CLOUDFLARE_PURGE_SECRET || '').trim(),
  };
}

export function verifyDashboardAdminRequest(request: Request): boolean {
  const token = request.headers.get('x-admin-token')?.trim()
    || request.headers.get('authorization')?.replace(/^Bearer\\s+/i, '').trim()
    || '';
  return isValidAdminToken(token);
}

export async function fetchCloudflareLiveStats(): Promise<{
  stats: CloudflareLiveStats;
  health: CloudflareEdgeHealth | null;
}> {
  const { edgeUrl, adminApiKey } = getCloudflareEdgeConfig();
  if (!edgeUrl || !adminApiKey) throw new Error('Cloudflare Edge credentials not configured');

  const [statsRes, healthRes] = await Promise.all([
    fetch(`${edgeUrl}/api/admin/live-stats`, {
      headers: { 'x-api-key': adminApiKey }, cache: 'no-store',
    }),
    fetch(`${edgeUrl}/health`, { cache: 'no-store' }).catch(() => null),
  ]);
  if (!statsRes.ok) throw new Error(`Cloudflare live-stats returned ${statsRes.status}`);
  const stats = await statsRes.json() as CloudflareLiveStats;
  let health: CloudflareEdgeHealth | null = null;
  if (healthRes?.ok) health = await healthRes.json() as CloudflareEdgeHealth;
  return { stats, health };
}

export async function triggerCloudflareFlush() {
  const { edgeUrl, adminApiKey } = getCloudflareEdgeConfig();
  if (!edgeUrl || !adminApiKey) throw new Error('Cloudflare Edge credentials not configured');
  const response = await fetch(`${edgeUrl}/api/admin/flush`, {
    method: 'POST', headers: { 'x-api-key': adminApiKey }, cache: 'no-store',
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 200);
    throw new Error(`Cloudflare flush failed (${response.status}): ${detail}`);
  }
  return response.json();
}

export async function triggerCloudflarePurge(scope = 'all', categoryId?: string) {
  const { edgeUrl, purgeSecret } = getCloudflareEdgeConfig();
  if (!edgeUrl || !purgeSecret) throw new Error('Cloudflare purge credentials not configured');
  const response = await fetch(`${edgeUrl}/internal/purge`, {
    method: 'POST',
    headers: { 'x-purge-secret': purgeSecret, 'Content-Type': 'application/json' },
    body: JSON.stringify({ scope, ...(categoryId ? { category_id: categoryId } : {}) }),
    cache: 'no-store',
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 200);
    throw new Error(`Cloudflare purge failed (${response.status}): ${detail}`);
  }
  return response.json();
}

export async function fetchSupabasePresenceStats() {
  const supabase = createServiceRoleSupabaseClient();
  const cutoff = new Date(Date.now() - 300_000).toISOString();
  const { data, error } = await supabase.from('user_presence')
    .select('device_id,device_name,app_version,status,current_page,current_channel_id,current_channel_name,current_event_name,country_code,last_active_at')
    .gte('last_active_at', cutoff).neq('status', 'offline')
    .order('last_active_at', { ascending: false }).limit(500);
  if (error) throw error;
  const rows = data ?? [];
  const countries: Record<string, number> = {};
  const channelCounts = new Map<string, { channel_id: string; channel_name: string; viewers: number }>();
  let watching = 0;
  for (const row of rows) {
    const country = row.country_code || 'UN';
    countries[country] = (countries[country] || 0) + 1;
    if (row.status === 'watching') {
      watching++;
      if (row.current_channel_id) {
        const entry = channelCounts.get(row.current_channel_id);
        if (entry) entry.viewers++;
        else channelCounts.set(row.current_channel_id, {
          channel_id: row.current_channel_id,
          channel_name: row.current_channel_name || row.current_channel_id,
          viewers: 1,
        });
      }
    }
  }
  return {
    generated_at: new Date().toISOString(), offline_ttl_ms: 300000,
    total_active_users: rows.length, watching_users: watching,
    browsing_users: Math.max(0, rows.length - watching),
    pending_presence_flush: 0, pending_playback_flush: 0,
    last_flush_at: null, last_flush_error: null,
    top_channels: [...channelCounts.values()].sort((a, b) => b.viewers - a.viewers),
    countries,
    active_devices: rows.map(row => ({
      ...row, country_code: row.country_code || 'UN',
    })),
  } satisfies CloudflareLiveStats;
}
