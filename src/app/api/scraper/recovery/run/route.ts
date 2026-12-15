import { NextResponse } from 'next/server';
import { requireAdmin } from '@/utils/server-supabase';
import { runTargetedRecoveryBatch } from '@/utils/scraper-recovery-runner';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function POST(request: Request) {
  const unauthorized = requireAdmin(request);
  if (unauthorized) return unauthorized;
  try {
    const body = await request.json().catch(() => ({}));
    const batchSize = Number(body?.batchSize || 10);
    const result = await runTargetedRecoveryBatch(batchSize);
    return NextResponse.json({
      ...result,
      mode: 'health-check-only',
      legacyPlaybackChanged: false,
    }, { headers: { 'Cache-Control': 'no-store, max-age=0' } });
  } catch {
    return NextResponse.json({ success: false, error: 'Targeted recovery worker failed' }, { status: 500 });
  }
}
