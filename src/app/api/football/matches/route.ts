import { NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const API_BASE = 'https://football-live-stream-api.p.rapidapi.com';
const API_HOST = 'football-live-stream-api.p.rapidapi.com';

type ProviderMatch = {
  id?: unknown;
  league?: unknown;
  home_name?: unknown;
  away_name?: unknown;
  home_flag?: unknown;
  away_flag?: unknown;
  status?: unknown;
  score?: unknown;
  kickoff?: unknown;
  date?: unknown;
  time?: unknown;
  currentMinutes?: unknown;
};

function text(value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return fallback;
}

export async function GET() {
  const key = process.env.RAPIDAPI_KEY?.trim();
  if (!key) {
    return NextResponse.json(
      { ok: false, error: 'RAPIDAPI_KEY is not configured on the server' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  try {
    const response = await fetch(`${API_BASE}/all-match`, {
      method: 'GET',
      headers: {
        'X-RapidAPI-Key': key,
        'X-RapidAPI-Host': API_HOST,
      },
      next: { revalidate: 180 },
    });

    if (!response.ok) {
      return NextResponse.json(
        { ok: false, error: `Football provider returned HTTP ${response.status}` },
        { status: response.status, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    const payload: unknown = await response.json();
    const rows = Array.isArray(payload)
      ? payload
      : payload && typeof payload === 'object' && Array.isArray((payload as { result?: unknown }).result)
        ? (payload as { result: unknown[] }).result
        : null;

    if (!rows) {
      return NextResponse.json(
        { ok: false, error: 'Football provider returned an unexpected response format' },
        { status: 502, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    const events = (rows as ProviderMatch[])
      .filter((match) => text(match.id) && text(match.home_name) && text(match.away_name))
      .map((match) => {
        const kickoff = text(match.kickoff);
        const status = text(match.status, 'Upcoming').toLowerCase();
        const lifecycleStatus =
          ['live', 'in play', 'playing'].includes(status) ? 'live' :
          ['finished', 'ended', 'completed', 'full time'].includes(status) ? 'ended' :
          'upcoming';

        return {
          id: text(match.id),
          sport: 'Football',
          league: text(match.league),
          home_team: {
            name: text(match.home_name),
            flag: text(match.home_flag) || null,
          },
          away_team: {
            name: text(match.away_name),
            flag: text(match.away_flag) || null,
          },
          start_time: kickoff || null,
          // Preserve the provider's native date/time fields; SportEvent.fromJson
          // parses dd/MM/yyyy + HH:mm[:ss] as UTC when kickoff is absent.
          date: kickoff ? null : text(match.date) || null,
          time: kickoff ? null : text(match.time) || null,
          status: lifecycleStatus,
          score: text(match.score),
          current_minutes: typeof match.currentMinutes === 'number' ? match.currentMinutes : null,
          links: `rapidapi://football/${encodeURIComponent(text(match.id))}`,
          source: 'football-live-stream-api',
        };
      });

    return NextResponse.json(
      { ok: true, source: 'football-live-stream-api', total: events.length, events },
      { headers: { 'Cache-Control': 'public, s-maxage=180, stale-while-revalidate=300' } },
    );
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : 'Unable to load football matches' },
      { status: 502, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
