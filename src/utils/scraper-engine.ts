/**
 * Side-effect-free catalog normalization for Admin review.
 * It does not fetch streams or write to GoPlay channel/playback tables.
 */
export interface ScraperCatalogInput {
  name?: unknown; channel?: unknown; channel_name?: unknown; channelName?: unknown; title?: unknown; channel_title?: unknown;
  url?: unknown; stream_url?: unknown; streamUrl?: unknown; link?: unknown; stream?: unknown; source?: unknown; play_url?: unknown; playUrl?: unknown; stream_link?: unknown; group?: unknown;
  category?: unknown; country?: unknown; language?: unknown; logo?: unknown; logo_url?: unknown;
  tvg_id?: unknown; tvgId?: unknown; resolution?: unknown; bitrate?: unknown;
  codec?: unknown; latency?: unknown; testedAt?: unknown; tested_at?: unknown; status?: unknown; test_status?: unknown; working?: unknown;
  'Channel Name'?: unknown; 'Stream URL'?: unknown; 'Logo URL'?: unknown;
  'Test Pass'?: unknown; 'Test Fail'?: unknown; testPass?: unknown; testFail?: unknown; catalog_format?: unknown;
}
export interface ScraperCatalogItem {
  key: string; name: string; streamUrl: string; group: string; country: string;
  language: string; logo: string; tvgId: string; resolution: string | null;
  bitrate: number | null; codec: string | null; latencyMs: number | null;
  testedAt: string | null; status: 'working' | 'unstable' | 'offline' | 'unknown';
  duplicateCount: number;
  catalogFormat: 'm3u' | 'json';
}
export interface ScraperFilters {
  q?: string; country?: string; language?: string; category?: string;
  workingOnly?: boolean; page?: number; pageSize?: number;
}
const MAX_CATALOG_ITEMS = 20000;
const MAX_PAGE_SIZE = 100;
function cleanText(value: unknown, max = 300): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}
function cleanChannelName(value: unknown): string {
  return cleanText(value).replace(/^.*group-title=\"[^\"]*\",\\s*/i, '').trim();
}
function safeStreamUrl(value: unknown): string | null {
  const raw = cleanText(value, 4096);
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    const host = url.hostname.toLowerCase();
    if (host === 'localhost' || host.endsWith('.localhost') || host === '::1' ||
      /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) ||
      /^169\.254\./.test(host) || /^172\.(1[6-9]|2[0-9]|3[01])\./.test(host) ||
      host === '0.0.0.0') return null;
    url.hash = '';
    return url.toString();
  } catch { return null; }
}
function positiveNumber(value: unknown): number | null {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}
function testedRecently(item: ScraperCatalogItem): boolean {
  if (!item.testedAt) return false;
  const timestamp = Date.parse(item.testedAt);
  const age = Date.now() - timestamp;
  return Number.isFinite(timestamp) && age >= -5 * 60 * 1000 && age < 86400000;
}
export function parseM3uCatalog(text: string): ScraperCatalogInput[] {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const records: ScraperCatalogInput[] = [];
  let pending: ScraperCatalogInput | null = null;
  const attribute = (line: string, name: string): string => {
    const match = line.match(new RegExp(name + '="([^"]*)"', 'i'));
    return match?.[1]?.trim() || '';
  };
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF:')) {
      const comma = line.indexOf(',');
      pending = {
        name: comma >= 0 ? line.slice(comma + 1).trim() : '',
        group: attribute(line, 'group-title'),
        logo: attribute(line, 'tvg-logo'),
        tvg_id: attribute(line, 'tvg-id'),
        catalog_format: 'm3u',
      };
    } else if (!line.startsWith('#') && pending) {
      pending.url = line;
      records.push(pending);
      pending = null;
    }
  }
  return records;
}
export function normalizeScraperCatalog(input: unknown): {
  items: ScraperCatalogItem[]; rejected: number; truncated: boolean;
} {
  if (!Array.isArray(input)) throw new Error('Catalog payload must be an array');
  const truncated = input.length > MAX_CATALOG_ITEMS;
  const source = input.slice(0, MAX_CATALOG_ITEMS) as ScraperCatalogInput[];
  const byUrl = new Map<string, ScraperCatalogItem>();
  let rejected = 0;
  for (const row of source) {
    if (!row || typeof row !== 'object') { rejected++; continue; }
    const streamUrl = safeStreamUrl(row.url ?? row.stream_url ?? row.streamUrl ?? row.link ?? row.stream ?? row.source ?? row.play_url ?? row.playUrl ?? row.stream_link ?? row['Stream URL']);
    const name = cleanChannelName(row.name ?? row.channel_name ?? row.channelName ?? row.channel_title ?? row.channel ?? row.title ?? row['Channel Name']);
    if (!streamUrl || !name) { rejected++; continue; }
    const key = streamUrl.toLowerCase();
    const rawStatus = cleanText(row.status).toLowerCase();
    const candidate: ScraperCatalogItem = {
      key, name, streamUrl, group: cleanText(row.group ?? row.category),
      country: cleanText(row.country), language: cleanText(row.language),
      logo: cleanText(row.logo ?? row.logo_url ?? row['Logo URL'], 2048), tvgId: cleanText(row.tvg_id ?? row.tvgId),
      resolution: cleanText(row.resolution) || null, bitrate: positiveNumber(row.bitrate),
      codec: cleanText(row.codec) || null, latencyMs: positiveNumber(row.latency),
      testedAt: cleanText(row.testedAt ?? row.tested_at, 80) || null,
      status: row['Test Fail'] === true || row.testFail === true ||
        ['true', '1', 'fail', 'failed', 'test fail'].includes(cleanText(row['Test Fail'] ?? row.testFail).toLowerCase()) ||
        ['fail', 'failed', 'test fail', 'false', '0'].includes(cleanText(row['Test Pass']).toLowerCase()) ? 'offline' :
        row.working === true || row['Test Pass'] === true || row.testPass === true ||
        ['true', '1', 'working', 'test pass', 'passed', 'pass', 'success'].includes(cleanText(row['Test Pass'] ?? row.testPass ?? rawStatus).toLowerCase()) ||
        (Boolean(cleanText(row.testedAt ?? row.tested_at, 80)) && positiveNumber(row.latency) !== null && (() => { const testedAt = Date.parse(cleanText(row.testedAt ?? row.tested_at, 80)); const age = Date.now() - testedAt; return Number.isFinite(testedAt) && age >= -5 * 60 * 1000 && age < 86400000; })()) ||
        ['test pass', 'passed', 'pass', 'success'].includes(cleanText(row.test_status).toLowerCase()) ? 'working' :
        rawStatus === 'unstable' || rawStatus === 'offline' ? rawStatus : 'unknown',
      duplicateCount: 0,
      catalogFormat: cleanText(row.catalog_format).toLowerCase() === 'm3u' ? 'm3u' : 'json',
    };
    const existing = byUrl.get(key);
    if (existing) {
      existing.duplicateCount++;
      // A failed result for a duplicated URL must never be hidden by an M3U row.
      if (candidate.status === 'offline') existing.status = 'offline';
      else if (candidate.status === 'working' && existing.status === 'unknown') existing.status = 'working';
      if (!existing.logo && candidate.logo) existing.logo = candidate.logo;
      if (!existing.country && candidate.country) existing.country = candidate.country;
      if (!existing.language && candidate.language) existing.language = candidate.language;
      if (!existing.tvgId && candidate.tvgId) existing.tvgId = candidate.tvgId;
      if (candidate.catalogFormat === 'm3u') existing.catalogFormat = 'm3u';
      if (!existing.resolution && candidate.resolution) existing.resolution = candidate.resolution;
      if (!existing.latencyMs && candidate.latencyMs) existing.latencyMs = candidate.latencyMs;
    } else byUrl.set(key, candidate);
  }
  return { items: [...byUrl.values()], rejected, truncated };
}
export function filterScraperCatalog(items: ScraperCatalogItem[], filters: ScraperFilters = {}) {
  const q = cleanText(filters.q).toLocaleLowerCase();
  const country = cleanText(filters.country).toLocaleLowerCase();
  const language = cleanText(filters.language).toLocaleLowerCase();
  const category = cleanText(filters.category).toLocaleLowerCase();
  const filtered = items.filter(item => {
    if (q && ![item.name, item.tvgId, item.group, item.country, item.language].some(v => v.toLocaleLowerCase().includes(q))) return false;
    if (country && item.country.toLocaleLowerCase() !== country) return false;
    if (language && item.language.toLocaleLowerCase() !== language) return false;
    if (category && item.group.toLocaleLowerCase() !== category) return false;
    if (filters.workingOnly && (item.status !== 'working' || !testedRecently(item))) return false;
    return true;
  });
  const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(filters.pageSize || 50)));
  const page = Math.max(1, Math.floor(filters.page || 1));
  const start = (page - 1) * pageSize;
  return { total: filtered.length, page, pageSize, totalPages: Math.ceil(filtered.length / pageSize), items: filtered.slice(start, start + pageSize) };
}
export function getScraperCatalogFacets(items: ScraperCatalogItem[]) {
  const unique = (values: string[]) => [...new Set(values.map(v => v.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  return { countries: unique(items.map(x => x.country)), languages: unique(items.map(x => x.language)), categories: unique(items.map(x => x.group)) };
}

export interface ExistingChannelIdentity {
  id: string;
  name: string;
  country?: string | null;
  language?: string | null;
}
export interface MatchedCatalogItem extends ScraperCatalogItem {
  channelId: string;
  channelName: string;
  matchType: 'exact_normalized_name';
}
export function normalizeChannelIdentity(value: unknown): string {
  return cleanText(value, 300).normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase()
    .replace(/\s*\[not\s+24\/7\]\s*/g, ' ')
    .replace(/\s*\(?\b(?:144p|240p|360p|480p|576p|720p|1080p|1440p|2160p)\b\)?\s*/g, ' ')
    .replace(/\b(uhd|4k|fhd|hd|sd)\b/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, '');
}
/** Conservative exact identity matching: no fuzzy or unrelated-channel guesses. */
export function matchCatalogToExistingChannels(
  items: ScraperCatalogItem[],
  existingChannels: ExistingChannelIdentity[],
): { items: MatchedCatalogItem[]; unmatchedCount: number } {
  // If multiple existing channels collapse to the same normalized identity
  // (for example, "News" and "News HD"), treat the identity as ambiguous.
  // Never attach a discovered stream to whichever duplicate happened to appear first.
  const byIdentity = new Map<string, ExistingChannelIdentity | null>();
  for (const channel of existingChannels) {
    const key = normalizeChannelIdentity(channel.name);
    if (!key) continue;
    if (!byIdentity.has(key)) byIdentity.set(key, channel);
    else byIdentity.set(key, null);
  }
  const matched: MatchedCatalogItem[] = [];
  for (const item of items) {
    const channel = byIdentity.get(normalizeChannelIdentity(item.name));
    if (!channel) continue;
    matched.push({ ...item, channelId: channel.id, channelName: channel.name, matchType: 'exact_normalized_name' });
  }
  return { items: matched, unmatchedCount: Math.max(0, items.length - matched.length) };
}

/** Accept the common JSON export shapes used by FMUSER and other catalog tools. */
export function extractScraperRows(payload: unknown): ScraperCatalogInput[] {
  if (typeof payload === 'string') {
    const source = payload.trim();
    if (source.startsWith('#EXTM3U')) return parseM3uCatalog(source);
    try { return extractScraperRows(JSON.parse(source)); }
    catch { throw new Error('Catalog text must be valid JSON or an M3U playlist'); }
  }
  if (Array.isArray(payload)) return payload as ScraperCatalogInput[];
  if (!payload || typeof payload !== 'object') throw new Error('JSON catalog must be an array or an object containing channels');
  const value = payload as Record<string, unknown>;
  for (const key of ['channels', 'data', 'results', 'items', 'streams', 'channel_list', 'channelList', 'iptv_channels']) {
    const candidate = value[key];
    if (Array.isArray(candidate)) return candidate as ScraperCatalogInput[];
    if (candidate && typeof candidate === 'object') {
      const nested = candidate as Record<string, unknown>;
      for (const nestedKey of ['channels', 'results', 'items', 'streams', 'channel_list', 'channelList', 'iptv_channels']) {
        if (Array.isArray(nested[nestedKey])) return nested[nestedKey] as ScraperCatalogInput[];
      }
    }
  }
  throw new Error('JSON catalog must contain a channels, data, results, or items array');
}
