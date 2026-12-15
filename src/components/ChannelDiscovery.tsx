'use client';

import { useMemo, useState } from 'react';
import { useAuth } from '../providers/auth-provider';
import { parseM3uCatalog } from '../utils/scraper-engine';
import { Search, Upload, Download, Copy, CheckSquare, Square, Database, AlertCircle } from 'lucide-react';

type CatalogItem = {
  key: string; name: string; streamUrl: string; group: string; country: string;
  language: string; logo: string; tvgId: string; resolution: string | null;
  bitrate: number | null; codec: string | null; latencyMs: number | null;
  testedAt: string | null; status: 'working' | 'unstable' | 'offline' | 'unknown';
  duplicateCount: number; channelId: string; channelName: string; matchType: string;
};
type Preview = {
  success: boolean; mode: string; importPerformed: boolean; sourceCount: number;
  acceptedCount: number; matchedCount: number; unmatchedCount: number; rejectedCount: number; duplicateCount: number; targetScope: string;
  truncated: boolean; facets: { countries: string[]; languages: string[]; categories: string[] };
  total: number; page: number; pageSize: number; totalPages: number; items: CatalogItem[];
  error?: string;
};

export default function ChannelDiscovery() {
  const { adminToken } = useAuth();
  const [catalog, setCatalog] = useState<unknown[] | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [query, setQuery] = useState('');
  const [country, setCountry] = useState('');
  const [language, setLanguage] = useState('');
  const [category, setCategory] = useState('');
  const [workingOnly, setWorkingOnly] = useState(false);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Record<string, CatalogItem>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const selectedItems = useMemo(() => Object.values(selected), [selected]);

  async function loadPreview(source: unknown[], nextPage = 1) {
    setBusy(true); setError(''); setNotice('');
    try {
      const response = await fetch('/api/scraper/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-token': adminToken },
        body: JSON.stringify({
          channels: source,
          filters: { q: query, country, language, category, workingOnly, page: nextPage, pageSize: 50 },
        }),
        cache: 'no-store',
      });
      const data = await response.json();
      if (!response.ok || !data.success) throw new Error(data.error || 'Catalog preview failed');
      setCatalog(source); setPreview(data); setPage(nextPage);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to preview catalog');
    } finally { setBusy(false); }
  }

  async function handleFile(file?: File) {
    if (!file) return;
    setError(''); setNotice('');
    try {
      if (file.size > 15 * 1024 * 1024) throw new Error('File is too large. Maximum supported size is 15 MB.');
      const content = await file.text();
      const isM3u = /\.(m3u|m3u8)$/i.test(file.name) || content.trimStart().startsWith('#EXTM3U');
      let rows: unknown[] | null = null;
      if (isM3u) {
        rows = parseM3uCatalog(content);
        if (!rows.length) throw new Error('No valid #EXTINF channel records were found in this playlist.');
      } else {
        const parsed = JSON.parse(content);
        rows = Array.isArray(parsed) ? parsed : Array.isArray(parsed.channels) ? parsed.channels : null;
        if (!rows) throw new Error('JSON must be an array or an object containing a channels array.');
      }
      await loadPreview(rows, 1);
    } catch (e) { setError(e instanceof Error ? e.message : 'Invalid catalog JSON'); }
  }

  function applyFilters() {
    if (catalog) void loadPreview(catalog, 1);
  }
  function toggle(item: CatalogItem) {
    setSelected(prev => {
      const next = { ...prev };
      if (next[item.key]) delete next[item.key]; else next[item.key] = item;
      return next;
    });
  }
  function togglePage() {
    if (!preview) return;
    const allSelected = preview.items.length > 0 && preview.items.every(item => selected[item.key]);
    setSelected(prev => {
      const next = { ...prev };
      preview.items.forEach(item => { if (allSelected) delete next[item.key]; else next[item.key] = item; });
      return next;
    });
  }
  function saveJson() {
    const blob = new Blob([JSON.stringify(selectedItems, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob); const a = document.createElement('a');
    a.href = url; a.download = 'goplay-selected-channels.json'; a.click(); URL.revokeObjectURL(url);
  }
  function downloadM3u() {
    const body = '#EXTM3U\n' + selectedItems.map(item =>
      '#EXTINF:-1 tvg-id="' + item.tvgId.replace(/"/g, '') + '" tvg-logo="' + item.logo.replace(/"/g, '') + '" group-title="' + item.group.replace(/"/g, '') + '",' + item.name.replace(/[\r\n]/g, '') + '\n' + item.streamUrl
    ).join('\n');
    const blob = new Blob([body], { type: 'audio/x-mpegurl' });
    const url = URL.createObjectURL(blob); const a = document.createElement('a');
    a.href = url; a.download = 'goplay-selected-channels.m3u'; a.click(); URL.revokeObjectURL(url);
  }
  async function copyM3u() {
    const body = '#EXTM3U\n' + selectedItems.map(item => '#EXTINF:-1,' + item.name + '\n' + item.streamUrl).join('\n');
    try { await navigator.clipboard.writeText(body); setNotice('Selected M3U copied to clipboard.'); }
    catch { setError('Clipboard access was blocked by the browser.'); }
  }

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div><h1 className="text-2xl font-bold text-white">Channel Discovery</h1>
          <p className="mt-1 text-sm text-zinc-400">Compare an authorized provider export only against channels already active in GoPlay. Unmatched channels are hidden.</p></div>
        <div className="rounded-lg border border-cyan-500/20 bg-cyan-500/10 px-3 py-2 text-xs text-cyan-300">Preview mode · No database writes</div>
      </header>

      <section className="rounded-2xl border border-zinc-800 bg-zinc-900 p-5 space-y-3">
        <div className="flex items-center gap-2 text-white font-semibold"><Upload className="h-4 w-4" /> Public catalog file</div>
        <p className="text-xs text-zinc-400">Upload an authorized public catalog export. Supported formats: M3U / M3U8 playlists and JSON arrays or objects with a channels array. Maximum 15 MB.</p>
        <input type="file" accept=".m3u,.m3u8,.json,application/json,audio/x-mpegurl,application/vnd.apple.mpegurl" onChange={e => void handleFile(e.target.files?.[0])}
          className="block w-full text-sm text-zinc-300 file:mr-3 file:rounded-lg file:border-0 file:bg-violet-600 file:px-4 file:py-2 file:font-semibold file:text-white hover:file:bg-violet-500" />
        {preview && <p className="text-xs text-zinc-400">Loaded {preview.sourceCount.toLocaleString()} source rows · {preview.matchedCount.toLocaleString()} matched to existing GoPlay channels · {preview.unmatchedCount.toLocaleString()} unrelated rows ignored</p>}
        {preview?.truncated && <p className="text-xs text-amber-300">Catalog capped at 20,000 rows for this preview. Split larger exports into smaller files.</p>}
      </section>

      {error && <div className="flex items-start gap-2 rounded-xl border border-red-900 bg-red-950/40 p-3 text-sm text-red-300"><AlertCircle className="h-4 w-4 mt-0.5" />{error}</div>}
      {notice && <div className="rounded-xl border border-emerald-900 bg-emerald-950/30 p-3 text-sm text-emerald-300">{notice}</div>}

      {preview && <>
        <section className="rounded-2xl border border-zinc-800 bg-zinc-900 p-5 space-y-4">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
            <label className="text-xs text-zinc-400">Channel name / tvg-id<input value={query} onChange={e => setQuery(e.target.value)} onKeyDown={e => e.key === 'Enter' && applyFilters()} placeholder="Search channels..." className="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white" /></label>
            <label className="text-xs text-zinc-400">Country<select value={country} onChange={e => setCountry(e.target.value)} className="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"><option value="">All countries</option>{preview.facets.countries.map(v => <option key={v}>{v}</option>)}</select></label>
            <label className="text-xs text-zinc-400">Language<select value={language} onChange={e => setLanguage(e.target.value)} className="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"><option value="">All languages</option>{preview.facets.languages.map(v => <option key={v}>{v}</option>)}</select></label>
            <label className="text-xs text-zinc-400">Category<select value={category} onChange={e => setCategory(e.target.value)} className="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"><option value="">All categories</option>{preview.facets.categories.map(v => <option key={v}>{v}</option>)}</select></label>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="flex items-center gap-2 text-sm text-zinc-300"><input type="checkbox" checked={workingOnly} onChange={e => setWorkingOnly(e.target.checked)} /> Working only (verified within 24 hours)</label>
            <button onClick={applyFilters} disabled={busy} className="inline-flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"><Search className="h-4 w-4" />{busy ? 'Searching…' : 'Apply filters'}</button>
          </div>
        </section>

        <section className="rounded-2xl border border-zinc-800 bg-zinc-900 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 p-4">
            <div><p className="font-semibold text-white">{preview.total.toLocaleString()} matching existing GoPlay channels</p><p className="text-xs text-zinc-500">Page {preview.page} of {Math.max(preview.totalPages, 1)} · select only what you need</p></div>
            <button onClick={togglePage} className="inline-flex items-center gap-2 text-xs text-violet-300">{preview.items.every(item => selected[item.key]) ? <CheckSquare className="h-4 w-4" /> : <Square className="h-4 w-4" />} Select page</button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead className="bg-zinc-950 text-xs uppercase text-zinc-500"><tr><th className="p-3">Select</th><th className="p-3">Channel</th><th className="p-3">Country / Language</th><th className="p-3">Category</th><th className="p-3">Status</th><th className="p-3">Format</th></tr></thead>
              <tbody className="divide-y divide-zinc-800">{preview.items.map(item => <tr key={item.key} className="hover:bg-zinc-800/40">
                <td className="p-3"><input aria-label={'Select ' + item.name} type="checkbox" checked={!!selected[item.key]} onChange={() => toggle(item)} /></td>
                <td className="p-3"><div className="flex items-center gap-2">{item.logo && <img src={item.logo} alt="" className="h-8 w-8 rounded bg-zinc-800 object-contain" onError={e => { e.currentTarget.style.display = 'none'; }} />}<div><div className="font-medium text-white">{item.channelName || item.name}</div><div className="max-w-[300px] truncate text-[10px] text-zinc-500">{item.tvgId || item.streamUrl}</div></div></div></td>
                <td className="p-3 text-xs text-zinc-400">{item.country || '—'} / {item.language || '—'}</td><td className="p-3 text-xs text-zinc-400">{item.group || '—'}</td>
                <td className="p-3"><span className={item.status === 'working' ? 'text-emerald-400' : item.status === 'offline' ? 'text-red-400' : item.status === 'unstable' ? 'text-amber-300' : 'text-zinc-500'}>{item.status}</span></td>
                <td className="p-3 text-xs text-zinc-400">{item.resolution || item.codec || '—'}</td>
              </tr>)}</tbody>
            </table>
          </div>
          <div className="flex items-center justify-between border-t border-zinc-800 p-3">
            <button disabled={page <= 1 || busy} onClick={() => catalog && void loadPreview(catalog, page - 1)} className="rounded-lg border border-zinc-700 px-3 py-2 text-xs text-zinc-300 disabled:opacity-40">Previous</button>
            <button disabled={page >= preview.totalPages || busy} onClick={() => catalog && void loadPreview(catalog, page + 1)} className="rounded-lg border border-zinc-700 px-3 py-2 text-xs text-zinc-300 disabled:opacity-40">Next</button>
          </div>
        </section>

        <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-zinc-800 bg-zinc-900 p-4">
          <div><p className="font-semibold text-white">{selectedItems.length} selected</p><p className="text-xs text-zinc-500">Selection is kept while you browse pages.</p></div>
          <div className="flex flex-wrap gap-2">
            <button disabled={!selectedItems.length} onClick={copyM3u} className="inline-flex items-center gap-2 rounded-lg border border-zinc-700 px-3 py-2 text-xs text-zinc-200 disabled:opacity-40"><Copy className="h-4 w-4" />Copy M3U</button>
            <button disabled={!selectedItems.length} onClick={downloadM3u} className="inline-flex items-center gap-2 rounded-lg border border-zinc-700 px-3 py-2 text-xs text-zinc-200 disabled:opacity-40"><Download className="h-4 w-4" />Download .m3u</button>
            <button disabled={!selectedItems.length} onClick={saveJson} className="inline-flex items-center gap-2 rounded-lg bg-violet-600 px-3 py-2 text-xs font-semibold text-white disabled:opacity-40"><Download className="h-4 w-4" />Save JSON</button>
          </div>
        </section>
        <div className="flex items-start gap-2 rounded-xl border border-amber-900/50 bg-amber-950/20 p-3 text-xs text-amber-200"><Database className="h-4 w-4 mt-0.5 shrink-0" />Only exact normalized-name matches to active GoPlay channels are displayed. Database import and provider auto-fetch are intentionally not enabled yet. They require the real source export schema and an approved, SSRF-safe test pipeline; this preview never writes to GoPlay.</div>
      </>}
    </div>
  );
}
