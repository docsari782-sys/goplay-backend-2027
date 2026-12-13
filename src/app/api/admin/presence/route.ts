import { NextResponse } from 'next/server';
import { createServiceRoleSupabaseClient, requireAdmin } from '../../../../utils/server-supabase';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  const unauthorized = requireAdmin(request);
  if (unauthorized) return unauthorized;

  try {
    const supabase = createServiceRoleSupabaseClient();
    const { data, error } = await supabase
      .from('user_presence')
      .select('*')
      .order('last_active_at', { ascending: false });

    if (error) {
      return NextResponse.json({ success: false, error: 'Failed to fetch user presence' }, { status: 502 });
    }

    return NextResponse.json({ success: true, users: data ?? [] });
  } catch {
    return NextResponse.json({ success: false, error: 'Presence service is unavailable' }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const unauthorized = requireAdmin(request);
  if (unauthorized) return unauthorized;

  try {
    const body = await request.json();
    const before = typeof body?.before === 'string' ? new Date(body.before) : null;

    if (!before || Number.isNaN(before.getTime()) || before.getTime() > Date.now()) {
      return NextResponse.json({ success: false, error: 'A valid past cutoff date is required' }, { status: 400 });
    }

    const supabase = createServiceRoleSupabaseClient();
    const { data, error } = await supabase
      .from('user_presence')
      .delete()
      .lt('last_active_at', before.toISOString())
      .select('id');

    if (error) {
      return NextResponse.json({ success: false, error: 'Failed to prune stale sessions' }, { status: 502 });
    }

    return NextResponse.json({ success: true, deletedCount: data?.length ?? 0 });
  } catch {
    return NextResponse.json({ success: false, error: 'Presence cleanup failed' }, { status: 500 });
  }
}
