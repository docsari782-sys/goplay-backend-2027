import { createServiceRoleSupabaseClient } from './server-supabase';
import { runChannelScan } from './monitor-service';

type ScanRunOptions = { respectInterval?: boolean };

export async function runChannelScanWithLock(options: ScanRunOptions = {}) {
  const supabase = createServiceRoleSupabaseClient();
  const now = new Date();

  if (options.respectInterval) {
    const { data: settings, error: settingsError } = await supabase
      .from('app_settings')
      .select('monitor_interval_minutes')
      .eq('id', 1)
      .maybeSingle();
    if (settingsError) throw settingsError;

    const intervalMinutes = Math.max(1, Math.min(1440, Number(settings?.monitor_interval_minutes) || 5));
    const { data: latestScan, error: latestError } = await supabase
      .from('channel_health_scans')
      .select('scanned_at')
      .order('scanned_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (latestError) throw latestError;

    if (latestScan?.scanned_at) {
      const lastScanAt = new Date(latestScan.scanned_at).getTime();
      if (Number.isFinite(lastScanAt) && now.getTime() - lastScanAt < intervalMinutes * 60_000) {
        return { success: true, skipped: true, reason: 'Scan interval has not elapsed.', intervalMinutes };
      }
    }
  }

  // A lease longer than Vercel Hobby's maximum function duration prevents overlapping
  // scheduled scans, including when a previous invocation is terminated unexpectedly.
  const leaseUntil = new Date(now.getTime() + 6 * 60_000).toISOString();
  const nowIso = now.toISOString();
  const { data: lock, error: lockError } = await supabase
    .from('monitor_scan_lock')
    .update({ locked_until: leaseUntil, updated_at: nowIso })
    .eq('id', 1)
    .or('locked_until.is.null,locked_until.lt.' + nowIso)
    .select('id')
    .maybeSingle();

  if (lockError) throw lockError;
  if (!lock) return { success: true, skipped: true, reason: 'Another health scan is already running.' };

  try {
    return await runChannelScan();
  } finally {
    await supabase
      .from('monitor_scan_lock')
      .update({ locked_until: null, updated_at: new Date().toISOString() })
      .eq('id', 1)
      .eq('locked_until', leaseUntil);
  }
}
