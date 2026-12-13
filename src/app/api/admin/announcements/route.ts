import { NextResponse } from 'next/server';
import { createServiceRoleSupabaseClient, requireAdmin } from '../../../../utils/server-supabase';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  const unauthorized = requireAdmin(request);
  if (unauthorized) return unauthorized;

  try {
    const supabase = createServiceRoleSupabaseClient();
    const { data, error } = await supabase
      .from('announcements')
      .select('*')
      .order('created_at', { ascending: false });

    if (error) throw error;
    return NextResponse.json({ success: true, announcements: data ?? [] });
  } catch {
    return NextResponse.json({ success: false, error: 'Failed to fetch announcements' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const unauthorized = requireAdmin(request);
  if (unauthorized) return unauthorized;

  try {
    const body = await request.json();
    const title = typeof body?.title === 'string' ? body.title.trim() : '';
    const message = typeof body?.body === 'string' ? body.body.trim() : '';
    const type = ['info', 'warning', 'success'].includes(body?.type) ? body.type : 'info';
    const active = typeof body?.active === 'boolean' ? body.active : true;

    if (!title || !message) {
      return NextResponse.json({ success: false, error: 'Title and message are required' }, { status: 400 });
    }

    const supabase = createServiceRoleSupabaseClient();
    const { data, error } = await supabase
      .from('announcements')
      .insert({ title, body: message, type, active })
      .select('*')
      .single();

    if (error) throw error;
    return NextResponse.json({ success: true, announcement: data }, { status: 201 });
  } catch {
    return NextResponse.json({ success: false, error: 'Failed to create announcement' }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const unauthorized = requireAdmin(request);
  if (unauthorized) return unauthorized;

  try {
    const body = await request.json();
    const id = typeof body?.id === 'string' ? body.id : '';
    const updates: Record<string, unknown> = {};

    if (typeof body?.title === 'string') updates.title = body.title.trim();
    if (typeof body?.body === 'string') updates.body = body.body.trim();
    if (typeof body?.active === 'boolean') updates.active = body.active;
    if (['info', 'warning', 'success'].includes(body?.type)) updates.type = body.type;

    if (!id || Object.keys(updates).length === 0) {
      return NextResponse.json({ success: false, error: 'Announcement id and valid updates are required' }, { status: 400 });
    }

    const supabase = createServiceRoleSupabaseClient();
    const { data, error } = await supabase
      .from('announcements')
      .update(updates)
      .eq('id', id)
      .select('*')
      .maybeSingle();

    if (error) throw error;
    if (!data) return NextResponse.json({ success: false, error: 'Announcement not found' }, { status: 404 });
    return NextResponse.json({ success: true, announcement: data });
  } catch {
    return NextResponse.json({ success: false, error: 'Failed to update announcement' }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const unauthorized = requireAdmin(request);
  if (unauthorized) return unauthorized;

  try {
    const body = await request.json();
    const id = typeof body?.id === 'string' ? body.id : '';
    if (!id) return NextResponse.json({ success: false, error: 'Announcement id is required' }, { status: 400 });

    const supabase = createServiceRoleSupabaseClient();
    const { error } = await supabase.from('announcements').delete().eq('id', id);
    if (error) throw error;
    return NextResponse.json({ success: true });
  } catch {
    return NextResponse.json({ success: false, error: 'Failed to delete announcement' }, { status: 500 });
  }
}
