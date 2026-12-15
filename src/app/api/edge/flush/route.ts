import { NextResponse } from 'next/server';
import { triggerCloudflareFlush, verifyDashboardAdminRequest } from '../../../../utils/cloudflare-edge';

export const runtime = 'nodejs';
export async function POST(request: Request) {
  if (!verifyDashboardAdminRequest(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: { 'Cache-Control': 'no-store' } });
  }
  try {
    const result = await triggerCloudflareFlush();
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : 'Flush failed' }, { status: 502, headers: { 'Cache-Control': 'no-store' } });
  }
}
