import { NextResponse } from 'next/server';
import { isValidSecret, requireAdmin } from '@/utils/server-supabase';
import { enqueueDailyChannelChecks, runTargetedRecoveryBatch } from '@/utils/scraper-recovery-runner';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function GET(request: Request) {
  const cronToken = (request.headers.get('authorization') || '').replace(/^Bearer\\s+/i, '').trim();
  const isCron = isValidSecret(cronToken, process.env.CRON_SECRET);
  const unauthorized = isCron ? null : requireAdmin(request);
  if (unauthorized) return unauthorized;

  try {
    const result = await enqueueDailyChannelChecks();
    if (!result.success) return NextResponse.json(result, { status: 500 });
    const supabaseEnabled = result.eligibleSources > 0;
    const batch = supabaseEnabled ? await runTargetedRecoveryBatch(25) : { success: true, processed: 0, results: [] };
    return NextResponse.json({
      ...result,
      processedBatch: batch,
      note: 'Only existing GoPlay stream_servers are included. No new channel imports or active-source changes are performed.',
    }, { headers: { 'Cache-Control': 'no-store, max-age=0' } });
  } catch {
    return NextResponse.json({ success: false, error: 'Daily source check could not be started' }, { status: 500 });
  }
}
