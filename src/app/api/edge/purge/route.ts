import { NextResponse } from 'next/server';
import { triggerCloudflarePurge, verifyDashboardAdminRequest } from '../../../../utils/cloudflare-edge';

export const runtime = 'nodejs';
export async function POST(request: Request) {
  if (!verifyDashboardAdminRequest(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: { 'Cache-Control': 'no-store' } });
  }
  try {
    let scope = 'all';
    let categoryId: string | undefined;
    try {
      const body = await request.json() as { scope?: unknown; category_id?: unknown };
      if (typeof body.scope === 'string' && body.scope.trim()) scope = body.scope.trim();
      if (typeof body.category_id === 'string' && body.category_id.trim()) categoryId = body.category_id.trim();
    } catch { /* retain safe defaults */ }
    const result = await triggerCloudflarePurge(scope, categoryId);
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : 'Purge failed' }, { status: 502, headers: { 'Cache-Control': 'no-store' } });
  }
}
