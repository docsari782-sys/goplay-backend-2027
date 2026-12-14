import { NextResponse } from 'next/server';
import { executeAutomation, SyncAutomationRecord } from '../../../../utils/automation-executor';
import { createServiceRoleSupabaseClient, requireAdmin } from '../../../../utils/server-supabase';
export const runtime='nodejs';
export async function POST(request:Request){
 const unauthorized=requireAdmin(request);if(unauthorized)return unauthorized;
 try{
  const body=await request.json();const automationId=typeof body?.automationId==='string'?body.automationId.trim():'';
  if(!automationId)return NextResponse.json({success:false,error:'automationId is required'},{status:400});
  const supabase=createServiceRoleSupabaseClient();
  const {data:automation,error}=await supabase.from('sync_automations').select('*').eq('id',automationId).maybeSingle();
  if(error||!automation)return NextResponse.json({success:false,error:error?.message||'Automation not found'},{status:404});
  const result=await executeAutomation(automation as SyncAutomationRecord);
  return NextResponse.json({success:result.success,channelsUpdated:result.channelsUpdated,serversUpdated:result.serversUpdated,durationMs:result.durationMs,error:result.errorMessage},{headers:{'Cache-Control':'no-store, max-age=0'}});
 }catch{return NextResponse.json({success:false,error:'Server error running automation'},{status:500});}
}
