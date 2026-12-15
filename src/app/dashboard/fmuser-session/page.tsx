'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useAuth } from '@/providers/auth-provider';
import { KeyRound, ShieldCheck, Trash2 } from 'lucide-react';

type SessionStatus = { success?: boolean; configured?: boolean; error?: string };

export default function FmuserSessionPage() {
  const { adminToken } = useAuth();
  const [cookie, setCookie] = useState('');
  const [cookieExport, setCookieExport] = useState<unknown | null>(null);
  const [cookieFileName, setCookieFileName] = useState('');
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  const loadStatus = useCallback(async () => {
    if (!adminToken) return;
    try {
      const response = await fetch('/api/scraper/fmuser/session', {
        headers: { 'x-admin-token': adminToken },
        cache: 'no-store',
      });
      const data = await response.json() as SessionStatus;
      if (!response.ok || !data.success) throw new Error(data.error || 'Could not read session status');
      setConfigured(Boolean(data.configured));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Session status unavailable');
    }
  }, [adminToken]);

  useEffect(() => { void loadStatus(); }, [loadStatus]);

  async function saveSession(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if ((!cookie.trim() && !cookieExport) || busy) return;
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch('/api/scraper/fmuser/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-token': adminToken },
        body: JSON.stringify(cookieExport ? { cookieExport } : { cookie: cookie.trim() }),
        cache: 'no-store',
      });
      const data = await response.json() as SessionStatus & { upstreamStatus?: number };
      if (!response.ok || !data.success) {
        throw new Error(data.error || 'Session could not be saved');
      }
      setConfigured(true);
      setCookie('');
      setCookieExport(null);
      setCookieFileName('');
      setMessage('FMUSER browser clearance accepted and encrypted in backend storage.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Session setup failed');
    } finally {
      setBusy(false);
    }
  }

  async function revokeSession() {
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch('/api/scraper/fmuser/session', {
        method: 'DELETE',
        headers: { 'x-admin-token': adminToken },
        cache: 'no-store',
      });
      const data = await response.json() as SessionStatus;
      if (!response.ok || !data.success) throw new Error(data.error || 'Could not revoke session');
      setConfigured(false);
      setCookie('');
      setMessage('Stored FMUSER session removed.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Session revoke failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mx-auto max-w-3xl space-y-6">
      <header>
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-violet-400">Source authorization</p>
        <h1 className="mt-2 text-2xl font-bold text-white">FMUSER Browser Session</h1>
        <p className="mt-2 text-sm text-zinc-400">FMUSER does not require an account login. You may optionally connect the browser's Cloudflare clearance/session cookie (such as cf_clearance) for channel-targeted checks. This does not bypass Cloudflare challenges.</p>
      </header>

      <div className="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-5">
        <div className="flex items-center gap-3">
          <div className="rounded-xl bg-violet-500/10 p-3 text-violet-300"><ShieldCheck className="h-5 w-5" /></div>
          <div>
            <p className="font-semibold text-white">Backend session status</p>
            <p className="text-sm text-zinc-400">{configured === null ? 'Checking…' : configured ? 'A session is stored (value is never displayed).' : 'No session is stored.'}</p>
          </div>
          <span className={`ml-auto rounded-full border px-3 py-1 text-xs ${configured ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300' : 'border-zinc-700 text-zinc-400'}`}>
            {configured ? 'Connected' : configured === null ? 'Unknown' : 'Not connected'}
          </span>
        </div>
      </div>

      <form onSubmit={saveSession} className="space-y-4 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-5">
        <div className="flex items-center gap-2 text-white"><KeyRound className="h-4 w-4 text-violet-300" /><h2 className="font-semibold">Add optional browser clearance</h2></div>
        <p className="text-sm leading-6 text-zinc-400">This is an optional browser-clearance cookie, not an FMUSER account login. Paste the Cookie request-header value here only on the official GoPlay Admin HTTPS page. Never paste it into chat, screenshots, support messages, or public issue trackers.</p>
        <label className="block space-y-2 text-sm text-zinc-300">
          <span>Import Cookie Manager JSON export</span>
          <input
            type="file"
            accept=".json,application/json"
            onChange={async (event) => {
              const file = event.target.files?.[0];
              if (!file) return;
              try {
                const parsed: unknown = JSON.parse(await file.text());
                setCookieExport(parsed);
                setCookie('');
                setCookieFileName(file.name);
                setMessage('Cookie JSON loaded. Only cookies belonging to fmuser.net will be submitted.');
              } catch {
                setCookieExport(null);
                setCookieFileName('');
                setMessage('The selected file is not valid JSON.');
              }
            }}
            className="block w-full rounded-xl border border-zinc-700 bg-zinc-950 p-3 text-xs text-zinc-200 file:mr-3 file:rounded-lg file:border-0 file:bg-violet-600 file:px-3 file:py-2 file:text-white"
          />
          {cookieFileName && <span className="block text-xs text-emerald-300">Loaded: {cookieFileName}</span>}
        </label>
        <p className="text-xs text-zinc-500">Or paste a Cookie request-header value:</p>
        <textarea
          value={cookie}
          onChange={(event) => { setCookie(event.target.value); setCookieExport(null); setCookieFileName(''); }}
          rows={4}
          autoComplete="off"
          spellCheck={false}
          placeholder="Cookie header value — kept only in this form until submitted"
          className="w-full rounded-xl border border-zinc-700 bg-zinc-950 p-3 font-mono text-xs text-zinc-100 outline-none focus:border-violet-500"
        />
        <div className="flex flex-wrap gap-3">
          <button type="submit" disabled={busy || (!cookie.trim() && !cookieExport)} className="rounded-xl bg-violet-600 px-4 py-2.5 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50">{busy ? 'Working…' : 'Validate & Save Session'}</button>
          {configured && <button type="button" onClick={revokeSession} disabled={busy} className="inline-flex items-center gap-2 rounded-xl border border-rose-900/60 px-4 py-2.5 text-sm text-rose-300 disabled:opacity-50"><Trash2 className="h-4 w-4" /> Remove stored session</button>}
        </div>
        {message && <p role="status" className="rounded-lg border border-zinc-700 bg-zinc-950 p-3 text-sm text-zinc-300">{message}</p>}
      </form>

      <div className="rounded-xl border border-amber-500/20 bg-amber-500/5 p-4 text-sm leading-6 text-amber-100/80">
        <strong className="text-amber-200">Important:</strong> Saving a session only tests whether FMUSER accepts the request. It does not yet prove catalog extraction works or guarantee Cloudflare will allow backend requests. Viewer channel sources are not changed by this page.
      </div>
    </section>
  );
}
