import 'server-only';

import { timingSafeEqual } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { NextResponse } from 'next/server';

export function isValidSecret(token: string | null | undefined, expected: string | null | undefined): boolean {
  if (!expected || !token) return false;

  const suppliedBuffer = Buffer.from(token.trim());
  const expectedBuffer = Buffer.from(expected.trim());
  return suppliedBuffer.length === expectedBuffer.length &&
    timingSafeEqual(suppliedBuffer, expectedBuffer);
}

export function isValidAdminToken(token: string | null | undefined): boolean {
  return isValidSecret(token, process.env.ADMIN_SECRET_TOKEN);
}

export function requireAdmin(request: Request): NextResponse | null {
  const authHeader = request.headers.get('authorization');
  const headerToken = request.headers.get('x-admin-token');
  const token = (authHeader || headerToken || '').replace(/^Bearer\s+/i, '').trim();

  if (!isValidAdminToken(token)) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401, headers: { 'Cache-Control': 'no-store, max-age=0' } });
  }
  return null;
}

export function createServiceRoleSupabaseClient(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !serviceKey) {
    throw new Error('Server Supabase configuration is incomplete');
  }

  return createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}
