import { NextResponse } from 'next/server';
import { isValidAdminToken } from '../../../utils/server-supabase';

export async function POST(request: Request) {
  try {
    if (!process.env.ADMIN_SECRET_TOKEN) {
      return NextResponse.json(
        { success: false, error: 'Admin authentication is not configured' },
        { status: 503 }
      );
    }

    const body = await request.json();
    const password = typeof body?.password === 'string' ? body.password : '';

    if (!isValidAdminToken(password)) {
      return NextResponse.json(
        { success: false, error: 'Invalid Administrator Access Secret' },
        { status: 401 }
      );
    }

    return NextResponse.json({ success: true, token: password.trim() });
  } catch {
    return NextResponse.json(
      { success: false, error: 'Server error' },
      { status: 500 }
    );
  }
}
