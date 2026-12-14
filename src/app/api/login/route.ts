import { NextResponse } from 'next/server';
import { isValidAdminToken } from '../../../utils/server-supabase';

const jsonNoStore = (body: unknown, status = 200) => NextResponse.json(body, {
  status,
  headers: { 'Cache-Control': 'no-store, max-age=0' },
});

export async function POST(request: Request) {
  try {
    if (!process.env.ADMIN_SECRET_TOKEN) {
      return jsonNoStore({ success: false, error: 'Admin authentication is not configured' }, 503);
    }

    const body = await request.json();
    const password = typeof body?.password === 'string' ? body.password : '';

    if (!isValidAdminToken(password)) {
      return jsonNoStore({ success: false, error: 'Invalid Administrator Access Secret' }, 401);
    }

    return jsonNoStore({ success: true, token: password.trim() });
  } catch {
    return jsonNoStore({ success: false, error: 'Server error' }, 500);
  }
}
