import { NextResponse } from 'next/server';
import { isIP } from 'node:net';
import { createServiceRoleSupabaseClient } from '../../../utils/server-supabase';

export async function POST(request: Request) {
  try {
    const body = await request.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ success: false, error: 'Invalid presence payload' }, { status: 400, headers: { 'Cache-Control': 'no-store, max-age=0' } });
    }
    const {
      device_id,
      device_name,
      os_version,
      app_version,
      status,
      current_page,
      current_channel_id,
      current_channel_name,
      current_event_id,
      current_event_name,
      country_code: clientCountryCode,
    } = body;

    if (typeof device_id !== 'string' || !device_id.trim() || device_id.length > 128) {
      return NextResponse.json({ error: 'device_id is required' }, { status: 400 });
    }

    // Resolve client IP address
    const xForwardedFor = request.headers.get('x-forwarded-for');
    const xRealIp = request.headers.get('x-real-ip');
    let ipAddress = xForwardedFor 
      ? xForwardedFor.split(',')[0].trim() 
      : (xRealIp || '127.0.0.1');

    // Remove IPv6 loopback representation if local
    if (ipAddress === '::1' || ipAddress === '::ffff:127.0.0.1') {
      ipAddress = '127.0.0.1';
    }

    if (!isIP(ipAddress)) ipAddress = '127.0.0.1';

    // Resolve Country Code
    // Vercel Geolocation header OR Cloudflare Geolocation header OR Client-provided fallback OR 'UN' (Unknown)
    const rawCountryCode =
      request.headers.get('x-vercel-ip-country') ||
      request.headers.get('cf-ipcountry') ||
      (typeof clientCountryCode === 'string' ? clientCountryCode : 'UN');

    // Accept only ISO-style two-letter codes from trusted headers or a string fallback.
    const normalizedCountryCode = rawCountryCode.trim().toUpperCase();
    const countryCode = /^[A-Z]{2}$/.test(normalizedCountryCode) ? normalizedCountryCode : 'UN';

    // Get admin secret token to authenticate DB write
    const supabaseAdmin = createServiceRoleSupabaseClient();

    // Upsert user presence
    const { error } = await supabaseAdmin
      .from('user_presence')
      .upsert(
        {
          device_id,
          device_name: typeof device_name === 'string' ? device_name.slice(0, 120) : 'Generic Device',
          os_version: typeof os_version === 'string' ? os_version.slice(0, 80) : 'Unknown OS',
          app_version: typeof app_version === 'string' ? app_version.slice(0, 40) : '1.0.0',
          status: status === 'offline' ? 'offline' : 'online',
          current_page: typeof current_page === 'string' ? current_page.slice(0, 120) : null,
          current_channel_id: typeof current_channel_id === 'string' ? current_channel_id.slice(0, 128) : null,
          current_channel_name: typeof current_channel_name === 'string' ? current_channel_name.slice(0, 160) : null,
          current_event_id: typeof current_event_id === 'string' ? current_event_id.slice(0, 128) : null,
          current_event_name: typeof current_event_name === 'string' ? current_event_name.slice(0, 160) : null,
          ip_address: ipAddress,
          country_code: countryCode,
          last_active_at: new Date().toISOString(),
        },
        { onConflict: 'device_id' }
      );

    if (error) {
      console.error('Error upserting user presence:', error);
      return NextResponse.json({ success: false, error: 'Presence update failed' }, { status: 500, headers: { 'Cache-Control': 'no-store, max-age=0' } });
    }

    return NextResponse.json({
      success: true,
      resolved_ip: ipAddress,
      resolved_country: countryCode,
    }, { headers: { 'Cache-Control': 'no-store, max-age=0' } });
  } catch (error: any) {
    console.error('Error in presence API route:', error);
    return NextResponse.json({ success: false, error: error.message || 'Internal Server Error' }, { status: 500 });
  }
}
