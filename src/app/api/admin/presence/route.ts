import { NextResponse } from 'next/server';
import { createServiceRoleSupabaseClient, requireAdmin } from '../../../../utils/server-supabase';

export const runtime = 'nodejs';

const jsonNoStore = (body: unknown, status = 200) => NextResponse.json(body, {
  status,
  headers: { 'Cache-Control': 'no-store, max-age=0' },
});

export async function GET(request: Request) {
  const unauthorized = requireAdmin(request);
  if (unauthorized) return unauthorized;

  try {
    const supabase = createServiceRoleSupabaseClient();
    const { data, error } = await supabase
      .from('user_presence')
      .select('device_id, device_name, os_version, app_version, status, current_page, current_channel_id, current_channel_name, current_event_id, current_event_name, ip_address, country_code, last_active_at, created_at')
      .order('last_active_at', { ascending: false });

    if (error) {
      return jsonNoStore({ success: false, error: 'Failed to fetch user presence' }, 502);
    }

    return jsonNoStore({ success: true, users: data ?? [] });
  } catch {
    return jsonNoStore({ success: false, error: 'Presence service is unavailable' }, 500);
  }
}

export async function DELETE(request: Request) {
  const unauthorized = requireAdmin(request);
  if (unauthorized) return unauthorized;

  try {
    let body: { before?: unknown };
    try {
      body = await request.json();
    } catch {
      return jsonNoStore({ success: false, error: 'Invalid JSON request body' }, 400);
    }
    const before = typeof body?.before === 'string' ? new Date(body.before) : null;

    if (!before || Number.isNaN(before.getTime()) || before.getTime() > Date.now()) {
      return jsonNoStore({ success: false, error: 'A valid past cutoff date is required' }, 400);
    }

    const supabase = createServiceRoleSupabaseClient();
    const { data, error } = await supabase
      .from('user_presence')
      .delete()
      .lt('last_active_at', before.toISOString())
      .select('device_id');

    if (error) {
      return jsonNoStore({ success: false, error: 'Failed to prune stale sessions' }, 502);
    }

    return jsonNoStore({ success: true, deletedCount: data?.length ?? 0 });
  } catch {
    return jsonNoStore({ success: false, error: 'Presence cleanup failed' }, 500);
  }
}
