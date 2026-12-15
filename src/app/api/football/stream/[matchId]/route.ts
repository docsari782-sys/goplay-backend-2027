import { NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const API_BASE = 'https://football-live-stream-api.p.rapidapi.com';
const API_HOST = 'football-live-stream-api.p.rapidapi.com';
const SAFE_MATCH_ID = /^[a-zA-Z0-9_-]{1,100}$/;

export async function GET(
  _request: Request,
  context: { params: Promise<{ matchId: string }> },
) {
  const key = process.env.RAPIDAPI_KEY?.trim();
  if (!key) {
    return NextResponse.json(
      { ok: false, error: 'RAPIDAPI_KEY is not configured on the server' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const { matchId } = await context.params;
  if (!SAFE_MATCH_ID.test(matchId)) {
    return NextResponse.json(
      { ok: false, error: 'Invalid match ID' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  try {
    const response = await fetch(
      `${API_BASE}/link/${encodeURIComponent(matchId)}`,
      {
        method: 'GET',
        headers: {
          'X-RapidAPI-Key': key,
          'X-RapidAPI-Host': API_HOST,
        },
        next: { revalidate: 900 },
      },
    );

    if (!response.ok) {
      return NextResponse.json(
        { ok: false, error: `Football stream provider returned HTTP ${response.status}` },
        { status: response.status, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    const payload: unknown = await response.json();
    const body = payload && typeof payload === 'object'
      ? payload as { url?: unknown; links?: unknown }
      : {};

    const candidates: string[] = [];
    if (typeof body.url === 'string' && body.url.trim()) {
      candidates.push(body.url.trim());
    }
    if (Array.isArray(body.links)) {
      for (const item of body.links) {
        if (item && typeof item === 'object' && typeof (item as { url?: unknown }).url === 'string') {
          const candidate = (item as { url: string }).url.trim();
          if (candidate) candidates.push(candidate);
        }
      }
    }

    const streams = [...new Set(candidates)]
      .filter((url) => /^https?:\\/\\//i.test(url))
      .map((url, index) => ({ id: index + 1, url }));

    if (streams.length === 0) {
      return NextResponse.json(
        { ok: false, error: 'Provider did not return any valid stream URLs' },
        { status: 502, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    return NextResponse.json(
      { ok: true, matchId, streamUrl: streams[0].url, streams, source: 'football-live-stream-api' },
      { headers: { 'Cache-Control': 'private, max-age=300, stale-while-revalidate=600' } },
    );
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : 'Unable to resolve football stream' },
      { status: 502, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
