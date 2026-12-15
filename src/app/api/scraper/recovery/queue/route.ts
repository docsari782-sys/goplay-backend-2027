import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import { requireAdmin, createServiceRoleSupabaseClient } from '@/utils/server-supabase';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type QueueRequest = {
  channelId?: string;
  streamServerId?: string;
  triggerType?: 'viewer_error' | 'admin_test';
  errorClass?: string;
};

/**
 * Safely enqueue a targeted recovery check for one channel already present
 * in GoPlay. This endpoint does not fetch URLs, change active playback sources,
 * or make a discovered candidate Viewer-eligible.
 */
export async function POST(request: Request) {
  const unauthorized = requireAdmin(request);
  if (unauthorized) return unauthorized;

  try {
    const body = (await request.json()) as QueueRequest;
    const channelId = typeof body.channelId === 'string' ? body.channelId.trim() : '';
    const streamServerId = typeof body.streamServerId === 'string' ? body.streamServerId.trim() : '';
    const triggerType = body.triggerType === 'viewer_error' ? 'viewer_error' : 'admin_test';
    const errorClass = typeof body.errorClass === 'string'
      ? body.errorClass.replace(/[^a-zA-Z0-9_.-]/g, '').slice(0, 64)
      : null;

    if (!channelId || channelId.length > 128 || !streamServerId || streamServerId.length > 128) {
      return NextResponse.json(
        { success: false, error: 'A valid existing channelId and streamServerId are required' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    const supabase = createServiceRoleSupabaseClient();
    const [{ data: channel, error: channelError }, { data: server, error: serverError }] = await Promise.all([
      supabase.from('channels').select('id').eq('id', channelId).maybeSingle(),
      supabase.from('stream_servers').select('id, channel_id').eq('id', streamServerId).eq('channel_id', channelId).maybeSingle(),
    ]);

    if (channelError || serverError) {
      return NextResponse.json({ success: false, error: 'Unable to verify channel/source ownership' }, { status: 500 });
    }
    if (!channel || !server) {
      return NextResponse.json({ success: false, error: 'The channel or source does not exist in GoPlay' }, { status: 404 });
    }

    // Deduplicate requests for the same source in five-minute windows.
    const window = Math.floor(Date.now() / 300_000);
    const dedupeKey = createHash('sha256')
      .update([channelId, streamServerId, triggerType, window].join(':'))
      .digest('hex');

    const { data: job, error: queueError } = await supabase
      .from('scraper_recovery_jobs')
      .upsert({
        channel_id: channelId,
        stream_server_id: streamServerId,
        trigger_type: triggerType,
        error_class: errorClass,
        status: 'pending',
        dedupe_key: dedupeKey,
      }, { onConflict: 'dedupe_key', ignoreDuplicates: true })
      .select('id, status, requested_at')
      .maybeSingle();

    if (queueError) {
      return NextResponse.json(
        { success: false, error: 'Recovery queue is not installed yet. Apply the additive scraper migration first.' },
        { status: 503, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    return NextResponse.json({
      success: true,
      queued: Boolean(job),
      duplicateSuppressed: !job,
      mode: 'queue-only',
      message: 'The targeted job is queued; no stream URL has been fetched or changed.',
      job: job ?? null,
    }, { headers: { 'Cache-Control': 'no-store, max-age=0' } });
  } catch {
    return NextResponse.json(
      { success: false, error: 'Invalid recovery queue request' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
