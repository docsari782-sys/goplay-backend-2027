import { createHash } from 'node:crypto';
import { createServiceRoleSupabaseClient } from './server-supabase';
import { probeApprovedStreamUrl } from './scraper-safe-probe';
import { discoverAndStageChannelBackups } from './scraper-targeted-discovery';

export async function enqueueDailyChannelChecks() {
  const supabase = createServiceRoleSupabaseClient();
  const day = new Date().toISOString().slice(0, 10);
  let offset = 0;
  let eligibleSources = 0;
  let queued = 0;
  const pageSize = 500;

  // Page through the app's own source table. No external catalog is enumerated.
  while (true) {
    const { data: servers, error } = await supabase
      .from('stream_servers')
      .select('id, channel_id')
      .eq('active', true)
      .order('channel_id', { ascending: true })
      .order('sort_order', { ascending: true })
      .range(offset, offset + pageSize - 1);
    if (error) throw error;
    if (!servers?.length) break;

    eligibleSources += servers.length;
    for (const server of servers) {
      if (!server.id || !server.channel_id) continue;
      const dedupeKey = createHash('sha256')
        .update(['daily', String(server.channel_id), String(server.id), day].join(':'))
        .digest('hex');
      const { data: inserted, error: insertError } = await supabase
        .from('scraper_recovery_jobs')
        .upsert({
          channel_id: String(server.channel_id),
          stream_server_id: String(server.id),
          trigger_type: 'daily',
          status: 'pending',
          dedupe_key: dedupeKey,
        }, { onConflict: 'dedupe_key', ignoreDuplicates: true })
        .select('id')
        .maybeSingle();
      if (insertError) throw insertError;
      if (inserted) queued++;
    }

    if (servers.length < pageSize) break;
    offset += pageSize;
  }

  const { error: stateUpdateError } = await supabase.from('scraper_scan_state')
    .update({ last_daily_scan_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq('id', 1);
  if (stateUpdateError) throw stateUpdateError;
  return { success: true, eligibleSources, queued, scope: 'existing_goplay_stream_servers_only' };
}
async function processJob(supabase: ReturnType<typeof createServiceRoleSupabaseClient>, job: {
  id: string; channel_id: string; stream_server_id: string | null; attempts: number | null;
}) {
  const { data: claimed, error: claimError } = await supabase
    .from('scraper_recovery_jobs')
    .update({ status: 'processing', started_at: new Date().toISOString(), attempts: Number(job.attempts || 0) + 1 })
    .eq('id', job.id)
    .eq('status', 'pending')
    .select('id')
    .maybeSingle();
  if (claimError || !claimed) return null;

  try {
    const [{ data: channel, error: channelError }, { data: server, error: serverError }] = await Promise.all([
      supabase.from('channels').select('id, name').eq('id', job.channel_id).maybeSingle(),
      supabase.from('stream_servers').select('id, channel_id, name, stream_url, has_header, headers')
        .eq('id', job.stream_server_id).eq('channel_id', job.channel_id).maybeSingle(),
    ]);
    if (channelError || serverError) throw new Error('CHANNEL_SOURCE_LOOKUP_FAILED');
    if (!channel || !server || !server.stream_url) throw new Error('CHANNEL_SOURCE_NOT_FOUND');

    const storedHeaders = server.headers && typeof server.headers === 'object' ? server.headers : {};
    const requiresHeaders = server.has_header === true || Object.keys(storedHeaders).length > 0;
    const primaryResult = requiresHeaders
      ? { status: 'unknown' as const, httpStatus: 0, latencyMs: 0, contentType: '', kind: 'unknown' as const, errorCode: 'HEADER_REQUIRED_UNSUPPORTED' }
      : await probeApprovedStreamUrl(server.stream_url);
    const { data: backups, error: backupError } = await supabase
      .from('scraper_channel_sources')
      .select('id, source_url, provider_id')
      .eq('channel_id', String(job.channel_id))
      .eq('identity_status', 'matched')
      .eq('approval_status', 'approved')
      .limit(2);
    if (backupError) throw new Error('BACKUP_LOOKUP_FAILED');

    const backupResults = [];
    // Probe approved backups only when the current source is not confirmed healthy.
    if (primaryResult.status !== 'working') {
      const checks = await Promise.all((backups || []).map(async backup => {
        const probe = await probeApprovedStreamUrl(backup.source_url);
        const { error: updateError } = await supabase.from('scraper_channel_sources').update({
          health_status: probe.status,
          last_checked_at: new Date().toISOString(),
          last_error_code: probe.errorCode,
        }).eq('id', backup.id);
        if (updateError) throw new Error('BACKUP_HEALTH_UPDATE_FAILED');
        return { sourceId: backup.id, providerId: backup.provider_id, ...probe };
      }));
      backupResults.push(...checks);
    }

    const healthyApprovedBackups = backupResults.filter(item => item.status === 'working').length;
    let discovery: Record<string, unknown> | null = null;
    // Discover only this channel when the primary is unhealthy and fewer than
    // two approved backups have been confirmed healthy. Never scan other channels.
    if (primaryResult.status !== 'working' && healthyApprovedBackups < 2) {
      discovery = await discoverAndStageChannelBackups(String(job.channel_id));
    }

    const summary = {
      channelName: channel.name,
      existingSource: { streamServerId: server.id, ...primaryResult },
      approvedBackupsChecked: backupResults.length,
      healthyApprovedBackups,
      backups: backupResults,
      targetedDiscovery: discovery,
      failoverPerformed: false,
      note: 'FMUSER recovery discovery is still limited to reachability until catalog extraction is implemented. When healthy exact-match links are imported, they sync automatically: first link becomes primary only when the channel has no primary or active server; otherwise it is added as an active backup. Existing primary links are never replaced.',
    };
    await supabase.from('scraper_recovery_jobs').update({
      status: 'completed',
      completed_at: new Date().toISOString(),
      result_summary: summary,
    }).eq('id', job.id);
    return { jobId: job.id, status: 'completed', channelId: job.channel_id, sourceStatus: primaryResult.status, backupsChecked: backupResults.length };
  } catch (error) {
    const safeCode = (error instanceof Error ? error.message : 'RECOVERY_FAILED').replace(/[^A-Z0-9_]/gi, '').slice(0, 64);
    await supabase.from('scraper_recovery_jobs').update({
      status: 'failed',
      completed_at: new Date().toISOString(),
      result_summary: { errorCode: safeCode },
    }).eq('id', job.id);
    return { jobId: job.id, status: 'failed', errorCode: safeCode };
  }
}

export async function runTargetedRecoveryBatch(batchSize = 10) {
  const supabase = createServiceRoleSupabaseClient();
  const { data: jobs, error } = await supabase
    .from('scraper_recovery_jobs')
    .select('id, channel_id, stream_server_id, attempts')
    .eq('status', 'pending')
    .order('requested_at', { ascending: true })
    .limit(Math.max(1, Math.min(300, batchSize)));
  if (error) throw error;

  const results: Array<Record<string, unknown>> = [];
  let cursor = 0;
  const concurrency = Math.min(20, jobs?.length || 0);
  const workers = Array.from({ length: concurrency }, async () => {
    while (cursor < (jobs?.length || 0)) {
      const job = jobs![cursor++];
      const result = await processJob(supabase, job);
      if (result) results.push(result);
    }
  });
  await Promise.all(workers);
  return { success: true, processed: results.length, results };
}
