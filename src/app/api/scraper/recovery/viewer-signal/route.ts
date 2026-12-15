import { createHash } from 'node:crypto';
import { after, NextResponse } from 'next/server';
import { runTargetedRecoveryBatch } from '@/utils/scraper-recovery-runner';
import { createServiceRoleSupabaseClient } from '@/utils/server-supabase';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

type ViewerSignal = {
  channelId?: unknown;
  streamServerId?: unknown;
  errorClass?: unknown;
};

/**
 * Narrow public playback-failure signal. It can only enqueue recovery for an
 * existing GoPlay channel and (when supplied) a stream_server owned by it.
 * It never accepts URLs, performs discovery, or activates a candidate source.
 * The time-bucket dedupe bounds repeat requests from a failing player.
 */
export async function POST(request: Request) {
  try {
    const body = (await request.json()) as ViewerSignal;
    const channelId = typeof body.channelId === 'string' ? body.channelId.trim() : '';
    const streamServerId = typeof body.streamServerId === 'string'
      ? body.streamServerId.trim()
      : '';
    const errorClass = typeof body.errorClass === 'string'
      ? body.errorClass.replace(/[^a-zA-Z0-9_.-]/g, '').slice(0, 64)
      : 'playback_failed';

    if (!channelId || channelId.length > 128 ||
        (streamServerId.length > 128)) {
      return NextResponse.json(
        { success: false, error: 'A valid existing channelId is required' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    const supabase = createServiceRoleSupabaseClient();
    const { data: channel, error: channelError } = await supabase
      .from('channels').select('id').eq('id', channelId).maybeSingle();

    if (channelError) {
      return NextResponse.json({ success: false, error: 'Unable to verify channel' }, { status: 500 });
    }
    if (!channel) {
      return NextResponse.json({ success: false, error: 'Unknown channel' }, { status: 404 });
    }

    let verifiedServerId: string | null = null;
    if (streamServerId) {
      const { data: server, error } = await supabase
        .from('stream_servers')
        .select('id')
        .eq('id', streamServerId)
        .eq('channel_id', channelId)
        .maybeSingle();
      if (error) {
        return NextResponse.json({ success: false, error: 'Unable to verify source ownership' }, { status: 500 });
      }
      if (!server) {
        return NextResponse.json({ success: false, error: 'Source does not belong to channel' }, { status: 404 });
      }
      verifiedServerId = server.id;
    } else {
      const { data: server } = await supabase
        .from('stream_servers')
        .select('id')
        .eq('channel_id', channelId)
        .eq('active', true)
        .order('sort_order', { ascending: true })
        .limit(1)
        .maybeSingle();
      verifiedServerId = server?.id ?? null;
    }

    // Public Viewer signals are intentionally narrow and globally throttled.
    // This caps queue growth even if a modified client submits many channel IDs.
    const windowStart = new Date(Date.now() - 10 * 60_000).toISOString();
    const { count: recentQueueCount, error: rateLimitError } = await supabase
      .from('scraper_recovery_jobs')
      .select('id', { count: 'exact', head: true })
      .in('status', ['pending', 'processing'])
      .gte('requested_at', windowStart);
    if (rateLimitError) {
      return NextResponse.json(
        { success: false, error: 'Recovery queue is unavailable' },
        { status: 503, headers: { 'Cache-Control': 'no-store' } },
      );
    }
    if ((recentQueueCount ?? 0) >= 30) {
      return NextResponse.json(
        { success: false, error: 'Viewer recovery queue is temporarily rate limited' },
        { status: 429, headers: { 'Cache-Control': 'no-store', 'Retry-After': '600' } },
      );
    }

    const bucket = Math.floor(Date.now() / 600_000);
    const dedupeKey = createHash('sha256')
      .update([channelId, verifiedServerId ?? 'channel-only', bucket].join(':'))
      .digest('hex');

    const { data: job, error: queueError } = await supabase
      .from('scraper_recovery_jobs')
      .upsert({
        channel_id: channelId,
        stream_server_id: verifiedServerId,
        trigger_type: 'viewer_error',
        error_class: errorClass || 'playback_failed',
        status: 'pending',
        dedupe_key: dedupeKey,
      }, { onConflict: 'dedupe_key', ignoreDuplicates: true })
      .select('id, status, requested_at')
      .maybeSingle();

    if (queueError) {
      return NextResponse.json(
        { success: false, error: 'Targeted recovery queue is not installed yet' },
        { status: 503, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    if (job) {
      // Process this one channel's queued recovery after returning the HTTP
      // response so playback error handling is not blocked by network probes.
      after(async () => {
        try {
          await runTargetedRecoveryBatch(1);
        } catch {
          // The queued job remains durable and can be retried by the worker.
        }
      });
    }

    return NextResponse.json({
      success: true,
      queued: Boolean(job),
      duplicateSuppressed: !job,
      job: job ?? null,
    }, { headers: { 'Cache-Control': 'no-store, max-age=0' } });
  } catch {
    return NextResponse.json(
      { success: false, error: 'Invalid viewer recovery signal' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
