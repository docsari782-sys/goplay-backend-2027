import { NextResponse } from 'next/server';
import { runChannelScan } from '../../../../utils/monitor-service';
import { requireAdmin } from '../../../../utils/server-supabase';\nimport { requireAdmin } from '../../../../utils/server-supabase';

export async function POST(request: Request) {
  try {
    const unauthorized = requireAdmin(request);\n    if (unauthorized) return unauthorized;

    if (global.isScanningNow) {
      return NextResponse.json({ 
        success: false, 
        error: 'A health scan is already in progress.' 
      }, { status: 409 });
    }

    // Trigger scanning asynchronously to avoid HTTP connection timeouts
    runChannelScan().catch(err => {
      console.error('Error in manual background scan trigger:', err);
    });

    return NextResponse.json({
      success: true,
      message: 'Channel health scan successfully initiated in the background.'
    });
  } catch (error: any) {
    return NextResponse.json({ 
      success: false, 
      error: error.message || 'Failed to start manual scan' 
    }, { status: 500 });
  }
}
