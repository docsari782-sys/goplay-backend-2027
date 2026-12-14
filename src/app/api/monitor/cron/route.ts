import { NextResponse } from 'next/server';
import { isValidSecret } from '../../../../utils/server-supabase';
import { runChannelScanWithLock } from '../../../../utils/monitor-scan-runner';

export const runtime = 'nodejs';
export const maxDuration = 300;

export async function POST(request: Request) {
  const authorization = request.headers.get('authorization') || '';
  const token = authorization.startsWith('Bearer ') ? authorization.slice(7).trim() : '';
  if (!isValidSecret(token, process.env.CRON_SECRET)) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const result = await runChannelScanWithLock({ respectInterval: true });
    return NextResponse.json(result, {
      status: result.success ? 200 : 500,
      headers: { 'Cache-Control': 'no-store, max-age=0' },
    });
  } catch (error) {
    console.error('Scheduled monitor scan failed:', error);
    return NextResponse.json({ success: false, error: 'Scheduled monitor scan failed' }, { status: 500 });
  }
}
