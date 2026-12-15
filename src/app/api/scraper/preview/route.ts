import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/utils/server-supabase';
import {
  filterScraperCatalog,
  getScraperCatalogFacets,
  normalizeScraperCatalog,
} from '@/utils/scraper-engine';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Admin-only, read-only catalog preview.
 * Accepts a public JSON export in memory and returns searchable, paginated,
 * deduplicated results. It does not persist or import any channel.
 */
export async function POST(request: NextRequest) {
  const unauthorized = requireAdmin(request);
  if (unauthorized) return unauthorized;

  try {
    const contentLength = Number(request.headers.get('content-length') || 0);
    if (contentLength > 16 * 1024 * 1024) {
      return NextResponse.json(
        { success: false, error: 'Catalog payload exceeds the 16 MB request limit' },
        { status: 413, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    const body = await request.json();
    if (!body || typeof body !== 'object' || !Array.isArray(body.channels)) {
      return NextResponse.json(
        { success: false, error: 'Expected a channels array from a public catalog export' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    const normalized = normalizeScraperCatalog(body.channels);
    const result = filterScraperCatalog(normalized.items, body.filters || {});
    return NextResponse.json({
      success: true,
      mode: 'preview-only',
      importPerformed: false,
      sourceCount: body.channels.length,
      acceptedCount: normalized.items.length,
      rejectedCount: normalized.rejected,
      duplicateCount: normalized.items.reduce((sum, item) => sum + item.duplicateCount, 0),
      truncated: normalized.truncated,
      facets: getScraperCatalogFacets(normalized.items),
      ...result,
    }, {
      headers: { 'Cache-Control': 'no-store, max-age=0' },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Catalog preview failed';
    return NextResponse.json(
      { success: false, error: message },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
