import { NextResponse } from 'next/server';
import { createServiceRoleSupabaseClient, requireAdmin } from '../../../../utils/server-supabase';

export async function GET(request: Request) {
  try {
    const unauthorized = requireAdmin(request);\n    if (unauthorized) return unauthorized;

    const { searchParams } = new URL(request.url);
    const channelId = searchParams.get('channelId');

    if (!channelId) {
      return NextResponse.json({ error: 'Missing channelId parameter' }, { status: 400 });
    }

    const supabaseAdmin = createServiceRoleSupabaseClient();

    // 1. Fetch channel info
    const { data: channel, error: chErr } = await supabaseAdmin
      .from('channels')
      .select('id, name, stream_url, proxy, drm')
      .eq('id', channelId)
      .single();

    if (chErr || !channel) {
      return NextResponse.json({ error: 'Channel not found' }, { status: 404 });
    }

    // 2. Fetch last 20 history records
    const { data: logs, error: logErr } = await supabaseAdmin
      .from('channel_health_history')
      .select('*')
      .eq('channel_id', channelId)
      .order('checked_at', { ascending: false })
      .limit(20);

    if (logErr) throw logErr;

    return NextResponse.json({
      success: true,
      channel,
      logs: logs || []
    });
  } catch (error: any) {
    return NextResponse.json({ 
      success: false, 
      error: error.message || 'Failed to fetch channel logs' 
    }, { status: 500 });
  }
}
