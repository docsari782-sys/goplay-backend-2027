import { NextResponse } from 'next/server';
import { createServiceRoleSupabaseClient, requireAdmin } from '../../../../utils/server-supabase';
import { initializeScheduler } from '../../../../utils/monitor-service';

export async function POST(request: Request) {
  try {
    const unauthorized = requireAdmin(request);\n    if (unauthorized) return unauthorized;

    const { intervalMinutes } = await request.json();
    if (!intervalMinutes || typeof intervalMinutes !== 'number' || intervalMinutes < 1) {
      return NextResponse.json({ 
        success: false, 
        error: 'Invalid interval duration. Must be at least 1 minute.' 
      }, { status: 400 });
    }

    const supabaseAdmin = createServiceRoleSupabaseClient();

    // Save configuration update to the single settings record
    const { error: updateErr } = await supabaseAdmin
      .from('app_settings')
      .update({
        monitor_interval_minutes: intervalMinutes,
        updated_at: new Date().toISOString()
      })
      .eq('id', 1);

    if (updateErr) throw updateErr;

    // Reinstate scheduler timer with the new configuration
    await initializeScheduler();

    return NextResponse.json({
      success: true,
      message: `Automated scan interval successfully set to run every ${intervalMinutes} minutes.`
    });
  } catch (error: any) {
    return NextResponse.json({ 
      success: false, 
      error: error.message || 'Failed to update automated scan settings' 
    }, { status: 500 });
  }
}
