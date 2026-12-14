import { NextResponse } from 'next/server';
import { runChannelScan } from '../../../../utils/monitor-service';
import { requireAdmin } from '../../../../utils/server-supabase';
export const runtime='nodejs';
export async function POST(request:Request){
 const unauthorized=requireAdmin(request);if(unauthorized)return unauthorized;
 if(global.isScanningNow)return NextResponse.json({success:false,error:'A health scan is already in progress.'},{status:409});
 runChannelScan().catch((error)=>console.error('Error in manual background scan trigger:',error));
 return NextResponse.json({success:true,message:'Channel health scan successfully initiated.'},{headers:{'Cache-Control':'no-store, max-age=0'}});
}
