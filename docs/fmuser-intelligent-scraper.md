# FMUSER Intelligent Scraper — Phase 1

## Current implementation

- Admin-authenticated, read-only catalog preview endpoint:
  `POST /api/scraper/preview`
- Parses standard Extended M3U / M3U8 playlists and normalizes public JSON export records (`name`, `url`, `group`,
  `logo`, `resolution`, `bitrate`, `codec`, `latency`, `testedAt`)
  and optional `country`, `language`, and `tvg_id` metadata.
- Rejects non-HTTP(S), credential-bearing, and obvious local/private-network
  stream URLs before they enter the review list.
- Deduplicates by normalized stream URL; supports search, country, language,
  category, recent-test filter, and bounded pagination.
- Adds the Admin Discovery page at `/dashboard/discovery`: M3U/M3U8/JSON upload, search, country/language/category filters, verified-working filter, paginated selection, selected M3U copy/download, and selected JSON export.
- M3U records provide channel name, group-title, tvg-logo, and stream URL. Country/language/tvg-id are left blank unless the source actually supplies them; stream health remains unknown until separately tested.
- Keeps selected channels in the browser while paging; no automatic database import or stream probing.
- Does not write to `channels` or `stream_servers`, fetch stream URLs, or
  automatically import any channel.

## Request

```json
{
  "channels": [
    {
      "name": "Example TV",
      "url": "https://stream.example/live.m3u8",
      "country": "Bangladesh",
      "language": "Bengali",
      "group": "Entertainment",
      "tvg_id": "example.tv"
    }
  ],
  "filters": {
    "q": "Example",
    "country": "Bangladesh",
    "page": 1,
    "pageSize": 50
  }
}
```

Pass the existing Admin token in `Authorization: Bearer <token>` or
`x-admin-token`.

## Not yet connected

The FMUSER Discover page could not be fetched by the available read-only
inspection path, so its actual public export URL/response format has not yet
been verified. This phase intentionally does not guess a private endpoint or
scrape undocumented APIs. Once the public export is confirmed, add a source
adapter that feeds its records into this preview engine.

The next phases are selected-stream health testing with strict SSRF protections,
Admin selection UI, dry-run import, then an explicitly approved idempotent
write into the existing GoPlay schema.

## Multi-provider resilience architecture (planned)

FMUSER is the first catalog adapter, not a single point of dependency. The channel system is provider-neutral so future licensed providers can be added without changing Viewer playback contracts.

### Provider model

- Each provider has a stable provider ID, display name, adapter type, enabled state, authorization/licence status, and last successful sync metadata.
- Provider adapters use documented APIs, owner-supplied M3U/M3U8/JSON exports, or publicly accessible catalog pages that the operator is authorized to use. Do not bypass authentication, DRM, anti-bot challenges, or access controls; do not guess undocumented private endpoints.
- Normalize provider records into a canonical channel identity. Match by trusted provider channel ID/tvg-id first; otherwise use normalized name plus country/language/category and require review when identity confidence is ambiguous.
- A channel can have multiple source records across multiple providers. Preserve provider provenance, source priority, terms/licence metadata, and per-source health history. Never merge two channels based only on a similar display name.
- Keep FMUSER registered as `setup_required` until its actual feed contract and authorization are verified. Future licensed providers are additive; a provider outage must not delete its channel/source records or disable other providers.

### Health, failover, and recovery

- Reuse the existing monitor scheduler, scan lease/lock, channel health history, and bounded worker pattern rather than creating a competing scheduler.
- Daily scheduled checks cover all eligible sources in bounded batches with rate limits and bounded concurrency. Viewer playback failures enqueue a deduplicated, higher-priority recheck for that exact channel/source; they do not trigger an unbounded full-catalog scan.
- Distinguish working, unstable, offline, and unknown. HTTP reachability alone is not proof of playable video: validate HLS/DASH manifests and a bounded sample of referenced media segments where permitted. Record timestamp, latency, response class, and sanitized failure reason.
- On failure, try the next already-approved, recently healthy source for the same canonical channel. Promote a backup only after fresh validation; keep the previous source in history and support automatic rollback if the replacement fails.
- Discovering a new candidate is not the same as making it Viewer-eligible. New candidates remain pending, are deduplicated and reviewed, then are registered as unapproved/pending health; explicit approval and fresh health evidence are required before playback eligibility.
- If every known source fails, report degraded/unavailable status and continue bounded discovery from enabled, authorized providers. Never invent a replacement URL or copy a stream from an unrelated channel.

### Viewer error feedback

- Viewer reports channel ID, source ID, app/player error class, and event time. Do not send full signed URLs, credentials, authorization headers, or raw tokens.
- Deduplicate repeated reports by channel/source and a short time window. Rate-limit per device/session so a broken client cannot cause a backend scan storm.
- The recovery worker rechecks the failed source and eligible backups, then updates the channel's active-source pointer atomically only after validation.
- Return a fresh, approved source list to the Viewer; keep the client failover path as a second layer if a source dies after the list is returned.

### Cricket Guru patterns to reuse

The Cricket Guru backend already demonstrates patterns suitable for this system:

- Separate provider adapters feeding a normalized backend-owned format, with cross-source matching/deduplication and read-only discovery before writes.
- Discovery candidates are pending; accepting a candidate is separate from registering it, and registration creates an unapproved/pending source.
- Source approval/enable/priority changes require exact IDs, fresh health evidence, owner confirmation, compare-and-set checks, and audit history. AI may propose allowlisted actions but must not directly execute privileged changes.
- Reuse a shared notification outbox with stable deduplication IDs, bounded exponential retries, sanitized errors, and owner-visible delivery history for recovery alerts.
- Use one scan lease to prevent overlapping workers, bounded retries/backoff, and recovery notices rather than creating duplicate queues or schedulers.

### Security and operational safeguards

- The existing stream-check endpoint requires a security review before being used by automated catalog scans: health-check endpoints must be admin/service-authenticated and protected against SSRF, including DNS rebinding, IPv4/IPv6 private/reserved ranges, redirects, unsafe ports, and arbitrary caller-supplied headers.
- Resolve and validate each destination before connecting; pin the validated address for the request and revalidate every redirect (prefer disallowing redirects). Never allow probes to reach loopback, private, link-local, multicast, or cloud metadata endpoints.
- Enforce request/response byte limits, timeouts, concurrency caps, per-provider rate limits, and URL/token redaction in logs.
- Initial implementation remains preview/read-only. Do not mutate production channel data, merge provider records, approve sources, or deploy until the corresponding review and explicit approval.

### Delivery phases

1. Audit current schema, monitor worker, Viewer source-selection contract, and existing stream-check endpoint.
2. Harden health-check networking and authentication; add selected-source dry-run probes.
3. Add provider registry and FMUSER adapter using the verified public catalog/export only.
4. Add canonical channel matching, multi-provider source inventory, pending-candidate review, and idempotent dry-run import.
5. Add daily batch checks and Viewer-error-triggered, deduplicated recovery jobs.
6. Add verified backup promotion, rollback, owner audit/alerts, and Admin observability.
7. Add each future licensed provider through a separate adapter and its documented feed contract.


## Channel-targeted implementation slice (2026-12-15)

The following isolated foundation is now committed on `feature/fmuser-intelligent-scraper`:

- Additive migration `20261215_add_channel_targeted_scraper.sql` creates provider registry, per-channel provider candidate inventory, deduplicated recovery queue, and daily-scan state.
- FMUSER is registered as `setup_required` / authorization `pending`. It is intentionally not enabled because the public catalog export contract has not yet been verified.
- New admin-only endpoint `POST /api/scraper/recovery/queue` accepts an existing GoPlay `channelId` and `streamServerId`, verifies that they belong together, and queues a deduplicated targeted job.
- The queue endpoint never fetches a stream, changes `stream_servers`, alters the legacy primary URL, or exposes a candidate to Viewer.
- Queue records contain IDs and sanitized error classes only; they do not accept stream URLs, headers, or credentials.

### Compatibility boundary

This is an additive, opt-in slice. Existing `channels`, `stream_servers`, legacy stream-check route, monitor worker, playback APIs, and Viewer contracts were not modified. The migration has not been applied to any database and no deployment was requested or performed.

### Remaining work before a real end-to-end test

- Add the isolated worker that safely validates queued sources (DNS/IP pinning, redirect revalidation, strict limits); do not reuse the current unsafe arbitrary-URL probe paths.
- Add a once-daily scheduler that selects only existing GoPlay channels/sources and is separate from the existing legacy monitor interval.
- Verify FMUSER's authorized public feed/export format and implement its adapter; keep future licensed providers pluggable.
- Implement candidate-to-channel identity checks, review/approval, and validated backup promotion/rollback.
- Add a Viewer error-report contract with abuse controls, then wire it to the queue.
- Apply the migration to a test database, run typecheck/lint/build and targeted tests, then test in the Vercel preview before any production decision.

Do not treat the current queue as a functioning self-healing scraper yet. It is the safe persistence and admin-queue foundation only.


## Automated existing-source health checks (2026-12-15)

Added an isolated first worker slice:

- `src/utils/scraper-safe-probe.ts` performs bounded public HTTP(S) checks with DNS resolution, rejects IP-literal/private or reserved destinations, pins the resolved address for the request, rejects redirects, blocks nonstandard ports, limits response size/time, and does not accept arbitrary caller headers.
- HLS checks validate the playlist and a bounded child playlist/segment sample; DASH checks validate the MPD marker. This is a conservative health signal, not a full device/player compatibility guarantee.
- `src/utils/scraper-recovery-runner.ts` enqueues daily jobs from existing `stream_servers` rows only and checks the exact existing source plus same-channel candidates that are both identity-matched and approved.
- `POST /api/scraper/recovery/run` is Admin-only and processes a bounded batch.
- `GET /api/scraper/recovery/daily` accepts the existing Admin token or `CRON_SECRET`; it is gated by `scraper_scan_state.daily_scan_enabled`, which defaults to false. It queues only existing GoPlay source rows and processes a bounded batch.
- Results are stored in the new scraper tables. The worker intentionally does not update `stream_servers.active`, `channels.stream_url`, the legacy monitor, or Viewer playback configuration.

### Important boundaries

- The automated check is currently a health-check/recovery-queue foundation, not automatic source discovery or automatic failover.
- The FMUSER Discover URL is still not accessible to the repository inspection path, so its actual public export/API format is unverified. No endpoint has been guessed and no WordPress changes were made.
- New provider links cannot be populated until the FMUSER public export contract is verified. The provider registry keeps FMUSER in `setup_required` / authorization `pending`.
- Daily scanning remains disabled until the additive migration is applied to a test database and the operator explicitly enables `daily_scan_enabled`.
- Jobs beyond the first bounded batch remain pending; a recurring queue-drain worker/scheduler is still required for large channel inventories.
- This branch has not been merged or deployed to production. Build verification is still pending.


## Existing-channel targeting and current validation status

- The Discovery preview now loads active GoPlay channel identities from the existing database and matches provider records by exact normalized channel name (Unicode-aware; punctuation and common quality suffixes normalized). It displays only matched existing channels; unmatched catalog entries are counted and hidden. No fuzzy match or new channel import is performed.
- The daily queue reads only active rows from the existing `stream_servers` table. A read-only schema/count check on the connected GoPlay-2027 database found 287 channels, 252 active source rows, and no scraper migration tables installed yet.
- The daily worker batch limit is 300 with bounded concurrency. Approved same-channel backups are checked only if the existing source is not confirmed working. Sources that require stored custom headers are reported as unknown rather than incorrectly probed without their headers.
- The additive migration adds foreign keys from candidate/job records to existing GoPlay channels and stream servers. It remains unapplied; daily scanning remains disabled until the migration is applied to a test database and explicitly enabled.
- The FMUSER Discover page URL is not accessible through the available inspection route. Its export/feed format is still unverified, so the provider adapter cannot safely be completed without a documented public export or a sample export file. No private endpoint is guessed.
- The latest preview deployment is being queued for build; the previous preview build failed on a malformed catalog parser block, which has been rewritten. Do not treat the branch as build-verified until the latest deployment reports READY.
- Automatic source discovery, Viewer-error reporting integration, candidate approval UI, automatic failover, and rollback remain intentionally unimplemented. Legacy playback paths remain unchanged.
