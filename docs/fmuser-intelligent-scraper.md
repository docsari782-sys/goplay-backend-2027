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
