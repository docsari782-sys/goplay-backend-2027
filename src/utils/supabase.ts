import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const getSupabaseConfig = () => ({
  supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL || '',
  supabaseAnonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '',
});

type Filter = { column: string; operator: 'eq' | 'neq' | 'lt' | 'lte' | 'gt' | 'gte' | 'in' | 'is' | 'not'; value: unknown; notOperator?: string };
type QueryState = {
  table: string; operation: 'select' | 'insert' | 'update' | 'upsert' | 'delete';
  columns: string; payload?: unknown; filters: Filter[];
  orders: Array<{ column: string; ascending?: boolean }>;
  limit?: number; offset?: number; count?: 'exact' | 'planned' | 'estimated'; head?: boolean;
  conflict?: string; singleMode?: 'single' | 'maybeSingle'; returning?: boolean;
};

class AdminQueryBuilder implements PromiseLike<any> {
  private state: QueryState;
  constructor(table: string) {
    this.state = { table, operation: 'select', columns: '*', filters: [], orders: [] };
  }
  select(columns = '*', options?: { count?: 'exact' | 'planned' | 'estimated'; head?: boolean }) {
    this.state.columns = columns;
    if (this.state.operation !== 'select') this.state.returning = true;
    this.state.count = options?.count;
    this.state.head = options?.head;
    return this;
  }
  insert(payload: unknown) { this.state.operation = 'insert'; this.state.payload = payload; return this; }
  update(payload: unknown) { this.state.operation = 'update'; this.state.payload = payload; return this; }
  upsert(payload: unknown, options?: { onConflict?: string }) {
    this.state.operation = 'upsert'; this.state.payload = payload; this.state.conflict = options?.onConflict; return this;
  }
  delete() { this.state.operation = 'delete'; return this; }
  eq(column: string, value: unknown) { this.state.filters.push({ column, operator: 'eq', value }); return this; }
  neq(column: string, value: unknown) { this.state.filters.push({ column, operator: 'neq', value }); return this; }
  lt(column: string, value: unknown) { this.state.filters.push({ column, operator: 'lt', value }); return this; }
  lte(column: string, value: unknown) { this.state.filters.push({ column, operator: 'lte', value }); return this; }
  gt(column: string, value: unknown) { this.state.filters.push({ column, operator: 'gt', value }); return this; }
  gte(column: string, value: unknown) { this.state.filters.push({ column, operator: 'gte', value }); return this; }
  in(column: string, value: unknown[]) { this.state.filters.push({ column, operator: 'in', value }); return this; }
  is(column: string, value: unknown) { this.state.filters.push({ column, operator: 'is', value }); return this; }
  not(column: string, operator: string, value: unknown) {
    this.state.filters.push({ column, operator: 'not', notOperator: operator, value }); return this;
  }
  order(column: string, options?: { ascending?: boolean }) {
    this.state.orders.push({ column, ascending: options?.ascending }); return this;
  }
  limit(value: number) { this.state.limit = value; return this; }
  range(from: number, to: number) { this.state.offset = from; this.state.limit = Math.max(0, to - from + 1); return this; }
  single() { this.state.singleMode = 'single'; return this; }
  maybeSingle() { this.state.singleMode = 'maybeSingle'; return this; }
  then<TResult1 = any, TResult2 = never>(
    onfulfilled?: ((value: any) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return this.execute().then(onfulfilled, onrejected);
  }
  private async execute() {
    try {
      const response = await fetch('/api/admin/db', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-token': this.token },
        body: JSON.stringify(this.state),
        cache: 'no-store',
      });
      const result = await response.json();
      if (!response.ok || !result.success) return { data: null, error: { message: result.error || 'Admin database request failed', code: result.code }, count: null };
      let data = result.data;
      if (this.state.singleMode) {
        const rows = Array.isArray(data) ? data : data == null ? [] : [data];
        if ((this.state.singleMode === 'single' && rows.length !== 1) ||
            (this.state.singleMode === 'maybeSingle' && rows.length > 1)) {
          return {
            data: null,
            error: {
              message: 'JSON object requested, multiple (or no) rows returned',
              code: 'PGRST116',
            },
            count: result.count,
          };
        }
        data = rows[0] ?? null;
      }
      return { data, error: null, count: result.count };
    } catch (error) {
      return { data: null, error: { message: error instanceof Error ? error.message : 'Network error' }, count: null };
    }
  }
  private token = '';
  setToken(token: string) { this.token = token; return this; }
}

let cachedAdminClient: any = null;
let cachedToken = '';

export const createAdminSupabaseClient = (adminToken: string) => {
  if (cachedAdminClient && cachedToken === adminToken) return cachedAdminClient;
  const { supabaseUrl, supabaseAnonKey } = getSupabaseConfig();
  const publicClient = createClient(supabaseUrl, supabaseAnonKey, {
    global: { headers: { 'x-admin-token': adminToken } },
  });
  cachedToken = adminToken;
  const storage = {
    from: (bucket: string) => ({
      upload: async (path: string, file: File | Blob, options?: { cacheControl?: string; upsert?: boolean; contentType?: string }) => {
        try {
          const form = new FormData();
          form.set('bucket', bucket); form.set('path', path); form.set('file', file);
          form.set('cacheControl', options?.cacheControl || '3600');
          form.set('upsert', String(options?.upsert === true));
          const response = await fetch('/api/admin/storage', { method: 'POST', headers: { 'x-admin-token': adminToken }, body: form, cache: 'no-store' });
          const result = await response.json();
          if (!response.ok || !result.success) return { data: null, error: { message: result.error || 'Storage upload failed' } };
          return { data: result.data, error: null };
        } catch (error) {
          return { data: null, error: { message: error instanceof Error ? error.message : 'Storage upload failed' } };
        }
      },
      getPublicUrl: (path: string) => {
        const encoded = path.split('/').map((part) => encodeURIComponent(part)).join('/');
        return { data: { publicUrl: supabaseUrl.replace(/\/+$/, '') + '/storage/v1/object/public/' + bucket + '/' + encoded } };
      },
    }),
  };
  cachedAdminClient = {
    storage,
    from: (table: string) => new AdminQueryBuilder(table).setToken(adminToken),
    rpc: (fn: string, args?: Record<string, unknown>) => publicClient.rpc(fn, args),
  } as unknown as SupabaseClient;
  return cachedAdminClient as SupabaseClient;
};

export const bumpChannelsVersion = async (supabaseAdmin: SupabaseClient) => {
  try {
    const { data: currentSettings } = await supabaseAdmin
      .from('app_settings')
      .select('channels_version')
      .limit(1)
      .maybeSingle();
    const nextVersion = ((currentSettings as any)?.channels_version || 0) + 1;
    await supabaseAdmin
      .from('app_settings')
      .update({ channels_version: nextVersion, updated_at: new Date().toISOString() })
      .not('channels_version', 'is', null);
  } catch (err) {
    console.warn('Failed to bump channels_version:', err);
  }
};
