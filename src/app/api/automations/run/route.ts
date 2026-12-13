import { NextResponse } from 'next/server';
import { createServiceRoleSupabaseClient, requireAdmin } from '../../../../utils/server-supabase';
import { executeAutomation, SyncAutomationRecord } from '../../../../utils/automation-executor';



export async function POST(request: Request) {
  try {
    const unauthorized = requireAdmin(request);
    if (unauthorized) return unauthorized;

    const { automationId } = await request.json();

    if (!automationId) {
      return NextResponse.json({ success: false, error: 'automationId is required' }, { status: 400 });
    }

    const supabase = createServiceRoleSupabaseClient();
    const { data: automation, error: fetchErr } = await supabase
      .from('sync_automations')
      .select('*')
      .eq('id', automationId)
      .maybeSingle();

    if (fetchErr || !automation) {
      return NextResponse.json(
        { success: false, error: fetchErr?.message || 'Automation not found' },
        { status: 404 }
      );
    }

    const result = await executeAutomation(automation as SyncAutomationRecord);

    return NextResponse.json({
      success: result.success,
      channelsUpdated: result.channelsUpdated,
      serversUpdated: result.serversUpdated,
      durationMs: result.durationMs,
      error: result.errorMessage,
    });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error.message || 'Server error running automation' },
      { status: 500 }
    );
  }
}
