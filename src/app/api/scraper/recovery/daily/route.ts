import { NextResponse } from 'next/server';
import { isValidSecret, requireAdmin, createServiceRoleSupabaseClient } from '@/utils/server-supabase';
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
    const supabase = createServiceRoleSupabaseClient();
    const { data: state, error: stateError } = await supabase
      .from('scraper_scan_state')
      .select('daily_scan_enabled')
      .eq('id', 1)
      .maybeSingle();
    if (stateError) throw stateError;
    if (!state?.daily_scan_enabled) {
      return NextResponse.json({
        success: true,
        skipped: true,
        reason: 'Daily channel source checks are disabled until explicitly enabled after migration.',
      }, { headers: { 'Cache-Control': 'no-store, max-age=0' } });
    }

    const queued = await enqueueDailyChannelChecks();
    const processedBatch = await runTargetedRecoveryBatch(100);
    return NextResponse.json({
      ...queued,
      processedBatch,
      remainingJobsMayContinueInNextWorkerRun: true,
      note: 'Only existing GoPlay stream_servers and approved same-channel backups are checked. No channel imports, active-source changes, or Viewer contract changes are performed.',
    }, { headers: { 'Cache-Control': 'no-store, max-age=0' } });
  } catch {
    return NextResponse.json({ success: false, error: 'Daily source check could not be started' }, { status: 500 });
  }
}
