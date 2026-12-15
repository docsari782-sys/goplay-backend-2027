import { extractScraperRows, normalizeScraperCatalog, type ScraperCatalogItem } from '@/utils/scraper-engine';

/**
 * Curated public playlist catalog adapters.
 *
 * A playlist's code/data license does not grant rights to redistribute the
 * underlying broadcaster streams. These adapters therefore discover and
 * validate catalog records only; activation must additionally require an
 * explicit provider/channel authorization record.
 */
export type PublicCatalogProvider = {
  key: string;
  name: string;
  catalogUrl: string;
  allowedHost: string;
  attribution: string;
  catalogLicense: string;
  streamRights: 'broadcaster_owned_or_official_only';
};

export const PUBLIC_CATALOG_PROVIDERS: readonly PublicCatalogProvider[] = [
  {
    key: 'iptv_org_public',
    name: 'IPTV-org public playlist',
    catalogUrl: 'https://iptv-org.github.io/iptv/index.m3u',
    allowedHost: 'iptv-org.github.io',
    attribution: 'iptv-org/iptv',
    catalogLicense: 'Unlicense (playlist repository)',
    streamRights: 'broadcaster_owned_or_official_only',
  },
  {
    key: 'doubo_public_directory',
    name: 'Doubo Public Channel Directory',
    catalogUrl: 'https://cdn.jsdelivr.net/gh/streamline-iptv/iptv-playlists@dist/index.m3u',
    allowedHost: 'cdn.jsdelivr.net',
    attribution: 'Doubo Public Channel Directory',
    catalogLicense: 'CC BY 4.0 (selection of links; attribution required)',
    streamRights: 'broadcaster_owned_or_official_only',
  },
];

const MAX_CATALOG_BYTES = 8 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 12_000;

export type DiscoveredPublicCatalog = {
  provider: PublicCatalogProvider;
  items: ScraperCatalogItem[];
  rejected: number;
  truncated: boolean;
};

export async function discoverPublicCatalog(
  providerKey: string,
  fetcher: typeof fetch = fetch,
): Promise<DiscoveredPublicCatalog> {
  const provider = PUBLIC_CATALOG_PROVIDERS.find(item => item.key === providerKey);
  if (!provider) throw new Error('PUBLIC_CATALOG_PROVIDER_NOT_ALLOWED');

  const url = new URL(provider.catalogUrl);
  if (url.protocol !== 'https:' || url.hostname !== provider.allowedHost ||
      url.username || url.password || url.port) {
    throw new Error('PUBLIC_CATALOG_URL_NOT_ALLOWED');
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetcher(url, {
      method: 'GET',
      redirect: 'error',
      signal: controller.signal,
      headers: {
        'User-Agent': 'GoPlay-PublicCatalogDiscovery/1.0',
        Accept: 'audio/x-mpegurl, application/vnd.apple.mpegurl, text/plain',
      },
      cache: 'no-store',
    });
    if (!response.ok) throw new Error(`PUBLIC_CATALOG_HTTP_${response.status}`);

    const declaredLength = Number(response.headers.get('content-length') || 0);
    if (declaredLength > MAX_CATALOG_BYTES) throw new Error('PUBLIC_CATALOG_TOO_LARGE');

    const reader = response.body?.getReader();
    if (!reader) throw new Error('PUBLIC_CATALOG_EMPTY');
    const decoder = new TextDecoder();
    let bytes = 0;
    let source = '';
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > MAX_CATALOG_BYTES) {
          await reader.cancel();
          throw new Error('PUBLIC_CATALOG_TOO_LARGE');
        }
        source += decoder.decode(value, { stream: true });
      }
      source += decoder.decode();
    } finally {
      reader.releaseLock();
    }

    const rows = extractScraperRows(source);
    const normalized = normalizeScraperCatalog(rows);
    return { provider, ...normalized };
  } finally {
    clearTimeout(timeout);
  }
}
