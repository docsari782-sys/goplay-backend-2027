import { NextResponse } from 'next/server';
import { encryptFmuserSessionCookie } from '@/utils/fmuser-session';
import { createServiceRoleSupabaseClient, requireAdmin } from '@/utils/server-supabase';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const unauthorized = requireAdmin(request);
  if (unauthorized) return unauthorized;
  const supabase = createServiceRoleSupabaseClient();
  const { data, error } = await supabase.from('scraper_providers')
    .select('config').eq('provider_key', 'fmuser').maybeSingle();
  if (error) return NextResponse.json({ success: false, error: 'FMUSER_SESSION_STATUS_FAILED' }, { status: 503 });
  const configured = Boolean(data?.config?.session_cookie?.ciphertext);
  return NextResponse.json({
    success: true,
    configured,
    storage: configured ? 'encrypted_aes_256_gcm' : 'not_configured',
    cookieValueReturned: false,
  }, { headers: { 'Cache-Control': 'no-store, max-age=0' } });
}

export async function POST(request: Request) {
  const unauthorized = requireAdmin(request);
  if (unauthorized) return unauthorized;
  try {
    const body = await request.json() as { cookie?: unknown };
    const cookie = typeof body.cookie === 'string' ? body.cookie.trim() : '';
    if (!cookie || cookie.length > 16000 || /[\r\n]/.test(cookie) ||
        !/(?:cf_clearance|session|sess|auth|token)=/i.test(cookie)) {
      return NextResponse.json({ success: false, error: 'Provide a valid FMUSER browser session cookie header' }, { status: 400 });
    }

    // Validate the cookie against FMUSER only; never follow redirects to other hosts.
    const probe = await fetch('https://fmuser.net/mvp/iptv-m3u-url-test-mvp-page/discover/', {
      method: 'GET',
      headers: { cookie, accept: 'text/html,application/json;q=0.9,*/*;q=0.8', 'user-agent': 'Mozilla/5.0' },
      redirect: 'manual',
      cache: 'no-store',
      signal: AbortSignal.timeout(12000),
    });
    const status = probe.status;
    const contentType = probe.headers.get('content-type') || '';
    const responseBody = (status >= 200 && status < 300) ? await probe.text() : '';
    const looksLikeChallenge = /cf-chl-|challenge-platform|just a moment|attention required|enable javascript and cookies to continue/i.test(responseBody);
    const looksLikeLoginPage = /<input[^>]+type=["']password["']/i.test(responseBody) &&
      /login|sign in|log in/i.test(responseBody.slice(0, 12000));
    if (status !== 200 || looksLikeChallenge || looksLikeLoginPage || !responseBody.trim()) {
      return NextResponse.json({
        success: false,
        error: looksLikeChallenge
          ? 'FMUSER returned a Cloudflare challenge page; the session was not stored.'
          : looksLikeLoginPage
            ? 'FMUSER returned a login page; the supplied session is not authenticated.'
            : 'FMUSER did not return a usable Discover page. No challenge bypass was attempted.',
        upstreamStatus: status,
        upstreamContentType: contentType,
      }, { status: 422, headers: { 'Cache-Control': 'no-store' } });
    }

    const sealed = encryptFmuserSessionCookie(cookie);
    const supabase = createServiceRoleSupabaseClient();
    const { data: existing, error: readError } = await supabase.from('scraper_providers')
      .select('id,config').eq('provider_key', 'fmuser').maybeSingle();
    if (readError || !existing) throw new Error('FMUSER_PROVIDER_NOT_INITIALIZED');
    const config = { ...(existing.config || {}), session_cookie: sealed };
    const { error: updateError } = await supabase.from('scraper_providers')
      .update({ config, authorization_status: 'verified', updated_at: new Date().toISOString() })
      .eq('id', existing.id);
    if (updateError) throw new Error('FMUSER_SESSION_SAVE_FAILED');

    return NextResponse.json({
      success: true,
      configured: true,
      storage: 'encrypted_aes_256_gcm',
      upstreamStatus: status,
      cookieValueReturned: false,
    }, { headers: { 'Cache-Control': 'no-store, max-age=0' } });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'FMUSER_SESSION_SETUP_FAILED';
    return NextResponse.json({ success: false, error: message }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
}

export async function DELETE(request: Request) {
  const unauthorized = requireAdmin(request);
  if (unauthorized) return unauthorized;
  const supabase = createServiceRoleSupabaseClient();
  const { data: existing, error: readError } = await supabase.from('scraper_providers')
    .select('id,config').eq('provider_key', 'fmuser').maybeSingle();
  if (readError || !existing) return NextResponse.json({ success: false, error: 'FMUSER_PROVIDER_NOT_INITIALIZED' }, { status: 503 });
  const config = { ...(existing.config || {}) };
  delete config.session_cookie;
  const { error } = await supabase.from('scraper_providers')
    .update({ config, authorization_status: 'pending', updated_at: new Date().toISOString() })
    .eq('id', existing.id);
  if (error) return NextResponse.json({ success: false, error: 'FMUSER_SESSION_REVOKE_FAILED' }, { status: 503 });
  return NextResponse.json({ success: true, configured: false }, { headers: { 'Cache-Control': 'no-store' } });
}
