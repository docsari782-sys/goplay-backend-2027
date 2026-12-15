import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, createServiceRoleSupabaseClient } from '@/utils/server-supabase';
import {
  filterScraperCatalog,
  getScraperCatalogFacets,
  normalizeScraperCatalog,
  matchCatalogToExistingChannels,
  extractScraperRows,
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
    let rows;
    try { rows = extractScraperRows(body); } catch (error) {
      return NextResponse.json(
        { success: false, error: error instanceof Error ? error.message : 'Invalid JSON catalog' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    const normalized = normalizeScraperCatalog(rows);
    const supabase = createServiceRoleSupabaseClient();
    const { data: existingChannels, error: channelError } = await supabase
      .from('channels')
      .select('id, name, country, language')
      .eq('active', true)
      .eq('is_active', true);
    if (channelError) throw new Error('Unable to load existing GoPlay channel identities');
    const matched = matchCatalogToExistingChannels(normalized.items, existingChannels || []);
    const result = filterScraperCatalog(matched.items, body.filters || {});
    return NextResponse.json({
      success: true,
      mode: 'preview-only',
      importPerformed: false,
      sourceCount: rows.length,
      acceptedCount: normalized.items.length,
      matchedCount: matched.items.length,
      unmatchedCount: matched.unmatchedCount,
      targetScope: 'existing_active_goplay_channels_only',
      rejectedCount: normalized.rejected,
      duplicateCount: normalized.items.reduce((sum, item) => sum + item.duplicateCount, 0),
      truncated: normalized.truncated,
      facets: getScraperCatalogFacets(matched.items),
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
