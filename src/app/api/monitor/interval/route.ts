import { NextResponse } from 'next/server';
import { createServiceRoleSupabaseClient, requireAdmin } from '../../../../utils/server-supabase';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  const unauthorized = requireAdmin(request);
  if (unauthorized) return unauthorized;

  try {
    const body = await request.json();
    const intervalMinutes = body?.intervalMinutes;
    if (!Number.isInteger(intervalMinutes) || intervalMinutes < 1 || intervalMinutes > 1440) {
      return NextResponse.json(
        { success: false, error: 'Interval must be a whole number between 1 and 1440 minutes.' },
        { status: 400 }
      );
    }

    const supabase = createServiceRoleSupabaseClient();
    const { error } = await supabase
      .from('app_settings')
      .update({ monitor_interval_minutes: intervalMinutes, updated_at: new Date().toISOString() })
      .eq('id', 1);

    if (error) throw error;
    return NextResponse.json(
      { success: true, message: 'Automated scan interval set to every ' + intervalMinutes + ' minutes.' },
      { headers: { 'Cache-Control': 'no-store, max-age=0' } }
    );
  } catch {
    return NextResponse.json({ success: false, error: 'Failed to update automated scan settings' }, { status: 500 });
  }
}
