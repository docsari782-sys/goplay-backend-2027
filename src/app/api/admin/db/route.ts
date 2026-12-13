import { NextResponse } from 'next/server';
import { createServiceRoleSupabaseClient, requireAdmin } from '../../../../utils/server-supabase';

export const runtime = 'nodejs';

const ALLOWED_TABLES = new Set([
  'categories', 'channels', 'stream_servers', 'playlists', 'app_settings',
  'sync_versions', 'hero_banners', 'announcements', 'events', 'movie_categories',
  'movies', 'channel_playback_events', 'channel_health', 'channel_health_history',
  'channel_health_scans', 'sync_automations', 'automation_logs',
]);

type Filter = { column: string; operator: 'eq' | 'neq' | 'lt' | 'lte' | 'gt' | 'gte' | 'in' | 'is' | 'not'; value: unknown; notOperator?: string };
type QueryBody = {
  table?: string; operation?: 'select' | 'insert' | 'update' | 'upsert' | 'delete';
  columns?: string; payload?: unknown; filters?: Filter[];
  orders?: Array<{ column: string; ascending?: boolean }>;
  limit?: number; offset?: number; count?: 'exact' | 'planned' | 'estimated'; head?: boolean;
  conflict?: string; returning?: boolean;
};

export async function POST(request: Request) {
  const unauthorized = requireAdmin(request);
  if (unauthorized) return unauthorized;

  try {
    const body = (await request.json()) as QueryBody;
    const { table, operation = 'select' } = body;
    if (!['select', 'insert', 'update', 'upsert', 'delete'].includes(operation)) {
      return NextResponse.json({ success: false, error: 'Unsupported database operation' }, { status: 400 });
    }
    if (!table || !ALLOWED_TABLES.has(table)) {
      return NextResponse.json({ success: false, error: 'Table is not allowed' }, { status: 400 });
    }

    const supabase = createServiceRoleSupabaseClient();
    let query: any;

    if (operation === 'select') {
      query = supabase.from(table).select(body.columns || '*', {
        ...(body.count ? { count: body.count } : {}),
        ...(body.head ? { head: true } : {}),
      });
    } else if (operation === 'insert') {
      query = supabase.from(table).insert(body.payload as Record<string, unknown> | Record<string, unknown>[]);
      if (body.returning) query = query.select(body.columns || '*');
    } else if (operation === 'upsert') {
      query = supabase.from(table).upsert(body.payload as Record<string, unknown> | Record<string, unknown>[], body.conflict ? { onConflict: body.conflict } : undefined);
      if (body.returning) query = query.select(body.columns || '*');
    } else if (operation === 'update') {
      query = supabase.from(table).update(body.payload as Record<string, unknown>);
      if (body.returning) query = query.select(body.columns || '*');
    } else {
      query = supabase.from(table).delete();
      if (body.returning) query = query.select(body.columns || '*');
    }

    for (const filter of body.filters || []) {
      if (!filter || typeof filter.column !== 'string') continue;
      if (filter.operator === 'eq') query = query.eq(filter.column, filter.value);
      else if (filter.operator === 'neq') query = query.neq(filter.column, filter.value);
      else if (filter.operator === 'lt') query = query.lt(filter.column, filter.value);
      else if (filter.operator === 'lte') query = query.lte(filter.column, filter.value);
      else if (filter.operator === 'gt') query = query.gt(filter.column, filter.value);
      else if (filter.operator === 'gte') query = query.gte(filter.column, filter.value);
      else if (filter.operator === 'in' && Array.isArray(filter.value)) query = query.in(filter.column, filter.value);
      else if (filter.operator === 'is') query = query.is(filter.column, filter.value);
      else if (filter.operator === 'not') query = query.not(filter.column, filter.notOperator || 'is', filter.value);
    }

    for (const order of body.orders || []) {
      if (typeof order.column === 'string') query = query.order(order.column, { ascending: order.ascending !== false });
    }
    if (Number.isInteger(body.limit) && body.limit! >= 0) query = query.limit(body.limit);
    if (Number.isInteger(body.offset) && body.offset! >= 0) {
      const end = body.offset! + (Number.isInteger(body.limit) ? body.limit! : 1000) - 1;
      query = query.range(body.offset!, end);
    }

    const { data, error, count } = await query;
    if (error) {
      return NextResponse.json({ success: false, error: error.message, code: error.code }, { status: 400 });
    }
    return NextResponse.json({ success: true, data, count: count ?? null });
  } catch {
    return NextResponse.json({ success: false, error: 'Admin database operation failed' }, { status: 500 });
  }
}
