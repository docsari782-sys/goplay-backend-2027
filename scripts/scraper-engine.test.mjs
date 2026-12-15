import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import ts from 'typescript';

const source = await readFile(new URL('../src/utils/scraper-engine.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
}).outputText;
const engine = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);

test('parses M3U names, groups, logos and URLs', () => {
  const rows = engine.parseM3uCatalog([
    '#EXTM3U',
    '#EXTINF:-1 tvg-id="news.one" tvg-logo="https://img.example/logo.png" group-title="News",News One HD',
    'https://stream.example/news.m3u8',
  ].join('\n'));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, 'News One HD');
  assert.equal(rows[0].group, 'News');
  assert.equal(rows[0].tvg_id, 'news.one');
  assert.equal(rows[0].url, 'https://stream.example/news.m3u8');
});

test('normalizes valid records and deduplicates identical stream URLs', () => {
  const result = engine.normalizeScraperCatalog([
    { name: 'Sports HD', url: 'https://stream.example/live.m3u8', logo: '' },
    { name: 'Sports HD', url: 'https://stream.example/live.m3u8', logo: 'https://img.example/sports.png' },
  ]);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].duplicateCount, 1);
  assert.equal(result.items[0].logo, 'https://img.example/sports.png');
});

test('rejects non-HTTP and private-network stream URLs', () => {
  const result = engine.normalizeScraperCatalog([
    { name: 'Local', url: 'http://127.0.0.1/live.m3u8' },
    { name: 'Private', url: 'http://192.168.1.10/live.m3u8' },
    { name: 'FTP', url: 'ftp://stream.example/live' },
    { name: 'Public', url: 'https://stream.example/live.m3u8' },
  ]);
  assert.equal(result.items.length, 1);
  assert.equal(result.rejected, 3);
});

test('matches only existing channel identities and never imports unmatched rows', () => {
  const normalized = engine.normalizeScraperCatalog([
    { name: 'Sports HD', url: 'https://a.example/sports.m3u8' },
    { name: 'Unknown Movie', url: 'https://a.example/movie.m3u8' },
  ]);
  const matched = engine.matchCatalogToExistingChannels(normalized.items, [
    { id: 'channel-1', name: 'Sports' },
  ]);
  assert.equal(matched.items.length, 1);
  assert.equal(matched.items[0].channelId, 'channel-1');
  assert.equal(matched.unmatchedCount, 1);
});

test('does not attach a country-qualified FMUSER variant to a different existing channel', () => {
  const normalized = engine.normalizeScraperCatalog([
    { name: 'Channel S (United Kingdom)', url: 'https://stream.example/channel-s-uk.m3u8', country: 'United Kingdom' },
  ]);
  const matched = engine.matchCatalogToExistingChannels(normalized.items, [
    { id: 'channel-s-bangla', name: 'Channel S', country: null, language: null },
  ]);
  assert.equal(matched.items.length, 0);
  assert.equal(matched.unmatchedCount, 1);
});

test('working-only filter excludes stale or unverified candidates', () => {
  const normalized = engine.normalizeScraperCatalog([
    { name: 'Fresh', url: 'https://a.example/fresh.m3u8', status: 'working', testedAt: new Date().toISOString() },
    { name: 'Unverified', url: 'https://a.example/unknown.m3u8', status: 'working', testedAt: 'not-a-date' },
  ]);
  const result = engine.filterScraperCatalog(normalized.items, { workingOnly: true });
  assert.equal(result.total, 1);
  assert.equal(result.items[0].name, 'Fresh');
});

test('accepts FMUSER JSON exports as arrays and common wrapped objects', () => {
  const rows = [{ name: 'News', url: 'https://stream.example/news.m3u8' }];
  assert.deepEqual(engine.extractScraperRows(rows), rows);
  assert.deepEqual(engine.extractScraperRows({ channels: rows }), rows);
  assert.deepEqual(engine.extractScraperRows({ data: { results: rows } }), rows);
  assert.throws(() => engine.extractScraperRows({ status: 'ok' }), /must contain/);
});

test('normalizes FMUSER display-label fields and Test Pass status', () => {
  const result = engine.normalizeScraperCatalog([
    { 'Channel Name': 'Sports HD', 'Stream URL': 'https://stream.example/sports.m3u8', 'Logo URL': 'https://img.example/sports.png', test_status: 'Test Pass' },
  ]);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].name, 'Sports HD');
  assert.equal(result.items[0].streamUrl, 'https://stream.example/sports.m3u8');
  assert.equal(result.items[0].logo, 'https://img.example/sports.png');
  assert.equal(result.items[0].status, 'working');
});

test('honors FMUSER Test Pass and excludes Test Fail records', () => {
  const result = engine.normalizeScraperCatalog([
    { 'Channel Name': 'Passed', 'Stream URL': 'https://stream.example/pass.m3u8', 'Test Pass': true },
    { 'Channel Name': 'Failed', 'Stream URL': 'https://stream.example/fail.m3u8', 'Test Fail': true },
    { 'Channel Name': 'Failed Text', 'Stream URL': 'https://stream.example/fail-text.m3u8', 'Test Pass': 'Test Fail' },
  ]);
  assert.equal(result.items.find(item => item.name === 'Passed')?.status, 'working');
  assert.equal(result.items.find(item => item.name === 'Failed')?.status, 'offline');
  assert.equal(result.items.find(item => item.name === 'Failed Text')?.status, 'offline');
});

test('accepts plain M3U text through the common extraction entry point', () => {
  const rows = engine.extractScraperRows([
    '#EXTM3U',
    '#EXTINF:-1 tvg-id="sports.one" group-title="Sports",Sports One HD',
    'https://stream.example/sports-one.m3u8',
  ].join('\n'));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, 'Sports One HD');
  assert.equal(rows[0].url, 'https://stream.example/sports-one.m3u8');
});

test('accepts common FMUSER stream-list wrappers and URL field aliases', () => {
  const rows = engine.extractScraperRows({
    data: { streams: [{ channel_title: 'News HD', play_url: 'https://stream.example/news.m3u8' }] },
  });
  const normalized = engine.normalizeScraperCatalog(rows);
  assert.equal(normalized.items.length, 1);
  assert.equal(normalized.items[0].name, 'News HD');
  assert.equal(normalized.items[0].streamUrl, 'https://stream.example/news.m3u8');
});

test('rejects malformed playlist text instead of silently importing an empty catalog', () => {
  assert.throws(() => engine.extractScraperRows('not a playlist'), /valid JSON or an M3U playlist/);
});

test('marks M3U rows separately so the importer can probe them without Test Pass metadata', () => {
  const rows = engine.extractScraperRows([
    '#EXTM3U',
    '#EXTINF:-1 group-title="Sports",Sports One',
    'https://stream.example/sports-one.m3u8',
  ].join('\n'));
  const normalized = engine.normalizeScraperCatalog(rows);
  assert.equal(normalized.items[0].catalogFormat, 'm3u');
  assert.equal(normalized.items[0].status, 'unknown');
  assert.equal(normalized.items[0].streamUrl, 'https://stream.example/sports-one.m3u8');
});

test('keeps an explicit FMUSER Test Fail when the same URL also appears in M3U', () => {
  const rows = engine.parseM3uCatalog([
    '#EXTM3U',
    '#EXTINF:-1,Same Channel',
    'https://stream.example/same.m3u8',
  ].join('\n'));
  rows.push({
    name: 'Same Channel',
    url: 'https://stream.example/same.m3u8',
    'Test Fail': true,
  });
  const normalized = engine.normalizeScraperCatalog(rows);
  assert.equal(normalized.items.length, 1);
  assert.equal(normalized.items[0].status, 'offline');
});

test('accepts the uploaded FMUSER JSON export shape with testedAt and latency health evidence', () => {
  const rows = engine.extractScraperRows([{
    name: 'Akaku 55 (1080p)',
    url: 'https://stream.example/akaku/video.m3u8',
    group: 'General',
    logo: 'https://img.example/akaku.png',
    resolution: '1080p',
    bitrate: 2503,
    codec: null,
    latency: 1208,
    testedAt: '2026-12-15T03:33:58.087Z',
  }]);
  const normalized = engine.normalizeScraperCatalog(rows);
  assert.equal(normalized.items.length, 1);
  assert.equal(normalized.items[0].name, 'Akaku 55 (1080p)');
  assert.equal(normalized.items[0].status, 'working');
  assert.equal(normalized.items[0].catalogFormat, 'json');
  assert.equal(normalized.items[0].latencyMs, 1208);
});


test('does not trust stale testedAt plus latency as a current Test Pass', () => {
  const rows = engine.normalizeScraperCatalog([
    { name: 'Stale', url: 'https://stream.example/stale.m3u8', latency: 100, testedAt: '2020-01-01T00:00:00.000Z' },
  ]);
  assert.equal(rows.items[0].status, 'unknown');
});

test('preserves TV as part of a channel identity instead of stripping it as a quality label', () => {
  const normalized = engine.normalizeScraperCatalog([
    { name: 'TV 5', url: 'https://stream.example/tv5.m3u8' },
  ]);
  const matched = engine.matchCatalogToExistingChannels(normalized.items, [
    { id: 'channel-5', name: '5' },
  ]);
  assert.equal(matched.items.length, 0);
  assert.equal(matched.unmatchedCount, 1);
});

test('refuses to guess when multiple existing channels normalize to the same identity', () => {
  const normalized = engine.normalizeScraperCatalog([
    { name: 'News HD', url: 'https://stream.example/news.m3u8' },
  ]);
  const matched = engine.matchCatalogToExistingChannels(normalized.items, [
    { id: 'channel-news', name: 'News' },
    { id: 'channel-news-hd', name: 'News HD' },
  ]);
  assert.equal(matched.items.length, 0);
  assert.equal(matched.unmatchedCount, 1);
});
