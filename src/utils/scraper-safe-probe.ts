import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

type ProbeResult = {
  status: 'working' | 'offline' | 'unknown';
  httpStatus: number;
  latencyMs: number;
  contentType: string;
  kind: 'hls' | 'dash' | 'direct' | 'unknown';
  errorCode: string | null;
};

function isPublicIpv4(ip: string): boolean {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a,b] = p;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  const [c] = p.slice(2);
  if (a === 192 && b === 0 && c === 0) return false; // protocol assignments
  if (a === 192 && b === 0 && c === 2) return false; // documentation
  if (a === 192 && b === 88 && c === 99) return false; // deprecated relay
  if (a === 192 && b === 168) return false;
  if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
  if (a === 198 && b === 51 && c === 100) return false; // documentation
  if (a === 203 && b === 0 && c === 113) return false; // documentation
  return true;
}

function isPublicIpv6(ip: string): boolean {
  const normalized = ip.toLowerCase().split('%')[0];
  if (normalized.startsWith('::ffff:') || normalized === '::' || normalized === '::1') return false;
  // Only global-unicast 2000::/3 is eligible; documentation, benchmarking,
  // ORCHID and 6to4 ranges are excluded explicitly.
  const first = parseInt(normalized.split(':')[0] || '0', 16);
  if (!Number.isFinite(first) || first < 0x2000 || first > 0x3fff) return false;
  const parts = normalized.split(':');
  const second = parseInt(parts[1] || '0', 16);
  if (first === 0x2001 && second <= 0x01ff) return false; // IETF special-use 2001::/23
  if (normalized.startsWith('2001:db8:') || normalized.startsWith('2001:2:') ||
      normalized.startsWith('2001:10:') || normalized.startsWith('2001:20:') ||
      normalized.startsWith('2002:') || normalized.startsWith('3fff:')) return false;
  return true;
}

async function resolvePublicHost(hostname: string) {
  if (net.isIP(hostname)) throw new Error('IP_LITERAL_BLOCKED');
  const records = await dns.lookup(hostname, { all: true, verbatim: true });
  if (!records.length) throw new Error('DNS_EMPTY');
  for (const record of records) {
    const valid = record.family === 4 ? isPublicIpv4(record.address) :
      record.family === 6 ? isPublicIpv6(record.address) : false;
    if (!valid) throw new Error('NON_PUBLIC_DNS');
  }
  return records[0];
}

function requestPinned(url: URL, address: { address: string; family: number }, timeoutMs: number) {
  return new Promise<{ status: number; contentType: string; body: string; latencyMs: number }>((resolve, reject) => {
    const started = Date.now();
    const secure = url.protocol === 'https:';
    const lib = secure ? https : http;
    const req = lib.request({
      protocol: url.protocol,
      hostname: url.hostname,
      port: url.port ? Number(url.port) : secure ? 443 : 80,
      path: url.pathname + url.search,
      method: 'GET',
      headers: {
        'User-Agent': 'GoPlay-SourceHealth/1.0',
        Accept: 'application/vnd.apple.mpegurl, application/dash+xml, video/*, */*',
        Range: 'bytes=0-65535',
        Connection: 'close',
      },
      lookup: (_hostname, _options, callback) => callback(null, address.address, address.family),
      timeout: timeoutMs,
    }, response => {
      if (response.statusCode && response.statusCode >= 300 && response.statusCode < 400) {
        response.destroy();
        reject(new Error('REDIRECT_BLOCKED'));
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      response.on('data', chunk => {
        size += Buffer.byteLength(chunk);
        if (size > 131072) {
          req.destroy(new Error('BODY_LIMIT'));
          return;
        }
        chunks.push(Buffer.from(chunk));
      });
      response.on('end', () => resolve({
        status: response.statusCode || 0,
        contentType: String(response.headers['content-type'] || ''),
        body: Buffer.concat(chunks).toString('utf8'),
        latencyMs: Date.now() - started,
      }));
    });
    req.on('timeout', () => req.destroy(new Error('TIMEOUT')));
    req.on('error', reject);
    req.end();
  });
}

async function fetchPublic(urlText: string) {
  const url = new URL(urlText);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('PROTOCOL_BLOCKED');
  if (url.username || url.password) throw new Error('URL_CREDENTIALS_BLOCKED');
  if (url.port && !['80', '443'].includes(url.port)) throw new Error('PORT_BLOCKED');
  const address = await resolvePublicHost(url.hostname);
  return requestPinned(url, address, 7000);
}

/** A bounded public-network probe. Redirects, IP literals, private DNS answers,
 * custom headers, nonstandard ports and oversized bodies are rejected. */
export async function probeApprovedStreamUrl(urlText: string): Promise<ProbeResult> {
  try {
    const first = await fetchPublic(urlText);
    if (first.status < 200 || first.status >= 300) {
      return { status: 'offline', httpStatus: first.status, latencyMs: first.latencyMs, contentType: first.contentType, kind: 'unknown', errorCode: 'HTTP_NOT_OK' };
    }
    const lowerType = first.contentType.toLowerCase();
    const isHls = first.body.trimStart().startsWith('#EXTM3U') ||
      lowerType.includes('mpegurl') || /\.m3u8(?:$|\?)/i.test(urlText);
    const isDash = first.body.includes('<MPD') || lowerType.includes('dash+xml') || /\.mpd(?:$|\?)/i.test(urlText);
    if (isHls) {
      if (!first.body.trimStart().startsWith('#EXTM3U')) {
        return { status: 'offline', httpStatus: first.status, latencyMs: first.latencyMs, contentType: first.contentType, kind: 'hls', errorCode: 'INVALID_HLS' };
      }
      const lines = first.body.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
      const variantTagIndex = lines.findIndex(x => x.startsWith('#EXT-X-STREAM-INF'));
      const extInfIndex = lines.findIndex(x => x.startsWith('#EXTINF'));
      const nextUri = (fromIndex: number) => lines.slice(fromIndex + 1).find(x => !x.startsWith('#')) || null;

      if (variantTagIndex >= 0) {
        const variantUri = nextUri(variantTagIndex);
        if (!variantUri) {
          return { status: 'offline', httpStatus: first.status, latencyMs: first.latencyMs, contentType: first.contentType, kind: 'hls', errorCode: 'EMPTY_HLS_MASTER' };
        }
        const mediaUrl = new URL(variantUri, urlText).toString();
        const media = await fetchPublic(mediaUrl);
        if (media.status < 200 || media.status >= 300 || !media.body.trimStart().startsWith('#EXTM3U')) {
          return { status: 'offline', httpStatus: media.status, latencyMs: first.latencyMs + media.latencyMs, contentType: media.contentType, kind: 'hls', errorCode: 'HLS_MEDIA_PLAYLIST_NOT_OK' };
        }
        const mediaLines = media.body.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
        const mediaSegment = mediaLines.find(x => !x.startsWith('#'));
        if (!mediaSegment) {
          return { status: 'offline', httpStatus: media.status, latencyMs: first.latencyMs + media.latencyMs, contentType: media.contentType, kind: 'hls', errorCode: 'EMPTY_HLS_MEDIA' };
        }
        const segment = await fetchPublic(new URL(mediaSegment, mediaUrl).toString());
        const ok = segment.status >= 200 && segment.status < 300;
        return { status: ok ? 'working' : 'offline', httpStatus: segment.status, latencyMs: first.latencyMs + media.latencyMs + segment.latencyMs, contentType: segment.contentType, kind: 'hls', errorCode: ok ? null : 'HLS_SEGMENT_NOT_OK' };
      }

      if (extInfIndex >= 0) {
        const segmentUri = nextUri(extInfIndex);
        if (!segmentUri) {
          return { status: 'offline', httpStatus: first.status, latencyMs: first.latencyMs, contentType: first.contentType, kind: 'hls', errorCode: 'EMPTY_HLS_MEDIA' };
        }
        const segment = await fetchPublic(new URL(segmentUri, urlText).toString());
        const ok = segment.status >= 200 && segment.status < 300;
        return { status: ok ? 'working' : 'offline', httpStatus: segment.status, latencyMs: first.latencyMs + segment.latencyMs, contentType: segment.contentType, kind: 'hls', errorCode: ok ? null : 'HLS_SEGMENT_NOT_OK' };
      }

      return { status: 'offline', httpStatus: first.status, latencyMs: first.latencyMs, contentType: first.contentType, kind: 'hls', errorCode: 'UNSUPPORTED_HLS_PLAYLIST' };
    }
    if (isDash) {
      const valid = first.body.includes('<MPD');
      return { status: valid ? 'working' : 'offline', httpStatus: first.status, latencyMs: first.latencyMs, contentType: first.contentType, kind: 'dash', errorCode: valid ? null : 'INVALID_DASH' };
    }
    const directMedia = /^(video\/|audio\/)/.test(lowerType) || lowerType.includes('octet-stream') || lowerType.includes('mp2t');
    return { status: directMedia ? 'working' : 'unknown', httpStatus: first.status, latencyMs: first.latencyMs, contentType: first.contentType, kind: directMedia ? 'direct' : 'unknown', errorCode: directMedia ? null : 'UNCONFIRMED_CONTENT_TYPE' };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'PROBE_FAILED';
    const code = message.split(':')[0].replace(/[^A-Z0-9_]/gi, '').slice(0, 48) || 'PROBE_FAILED';
    return { status: 'unknown', httpStatus: 0, latencyMs: 0, contentType: '', kind: 'unknown', errorCode: code };
  }
}
