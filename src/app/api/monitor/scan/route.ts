import { NextResponse } from 'next/server';
import { requireAdmin } from '../../../../utils/server-supabase';
import { runChannelScanWithLock } from '../../../../utils/monitor-scan-runner';

export const runtime = 'nodejs';
export const maxDuration = 300;

export async function POST(request: Request) {
  const unauthorized = requireAdmin(request);
  if (unauthorized) return unauthorized;

  try {
    const result = await runChannelScanWithLock({ respectInterval: false });
    return NextResponse.json(result, {
      status: result.success ? 200 : 500,
      headers: { 'Cache-Control': 'no-store, max-age=0' },
    });
  } catch (error) {
    console.error('Manual monitor scan failed:', error);
    return NextResponse.json({ success: false, error: 'Manual monitor scan failed' }, { status: 500 });
  }
}
