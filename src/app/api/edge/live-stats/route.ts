import { NextResponse } from 'next/server';
import { fetchCloudflareLiveStats, fetchSupabasePresenceStats, verifyDashboardAdminRequest } from '../../../../utils/cloudflare-edge';

export const runtime = 'nodejs';
export async function GET(request: Request) {
  if (!verifyDashboardAdminRequest(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: { 'Cache-Control': 'no-store' } });
  }
  try {
    const { stats, health } = await fetchCloudflareLiveStats();
    return NextResponse.json({ source: 'cloudflare-do', stats, health }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (edgeError) {
    try {
      const stats = await fetchSupabasePresenceStats();
      return NextResponse.json({
        source: 'supabase-fallback',
        fallback_reason: edgeError instanceof Error ? edgeError.message : 'Cloudflare Edge unavailable',
        health: null, stats,
      }, { headers: { 'Cache-Control': 'no-store' } });
    } catch {
      return NextResponse.json({ error: 'Failed to load live stats' }, { status: 502, headers: { 'Cache-Control': 'no-store' } });
    }
  }
}
