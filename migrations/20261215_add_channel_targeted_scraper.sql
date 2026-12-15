-- Additive foundation for the opt-in, channel-targeted multi-provider recovery system.
-- This migration deliberately does not alter channels, stream_servers, playback routes,
-- existing monitor jobs, triggers, or Viewer contracts.

create table if not exists public.scraper_providers (
  id uuid primary key default gen_random_uuid(),
  provider_key text not null unique,
  display_name text not null,
  adapter_type text not null,
  status text not null default 'setup_required'
    check (status in ('setup_required','enabled','paused','disabled')),
  authorization_status text not null default 'pending'
    check (authorization_status in ('pending','verified','expired','revoked')),
  config jsonb not null default '{}'::jsonb,
  last_catalog_sync_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Provider discoveries are tied to an existing GoPlay channel. Candidates never
-- become Viewer-playable merely by being discovered.
create table if not exists public.scraper_channel_sources (
  id uuid primary key default gen_random_uuid(),
  channel_id text not null references public.channels(id) on delete cascade,
  provider_id uuid not null references public.scraper_providers(id) on delete restrict,
  provider_channel_id text,
  source_url text not null,
  source_name text,
  identity_status text not null default 'pending'
    check (identity_status in ('pending','matched','ambiguous','rejected')),
  approval_status text not null default 'pending'
    check (approval_status in ('pending','approved','rejected','revoked')),
  health_status text not null default 'unknown'
    check (health_status in ('unknown','working','unstable','offline')),
  last_checked_at timestamptz,
  last_error_code text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (provider_id, source_url)
);

create index if not exists idx_scraper_sources_channel_approval
  on public.scraper_channel_sources (channel_id, approval_status, health_status);

-- Only channel-specific Viewer failures are queued. Signed URLs and request
-- headers must never be placed in this table.
create table if not exists public.scraper_recovery_jobs (
  id uuid primary key default gen_random_uuid(),
  channel_id text not null references public.channels(id) on delete cascade,
  stream_server_id text references public.stream_servers(id) on delete set null,
  trigger_type text not null check (trigger_type in ('daily','viewer_error','admin_test')),
  error_class text,
  status text not null default 'pending'
    check (status in ('pending','processing','completed','failed','cancelled')),
  attempts integer not null default 0 check (attempts >= 0),
  dedupe_key text not null unique,
  requested_at timestamptz not null default now(),
  started_at timestamptz,
  completed_at timestamptz,
  result_summary jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_scraper_recovery_pending
  on public.scraper_recovery_jobs (status, requested_at)
  where status in ('pending','processing');
create index if not exists idx_scraper_recovery_channel
  on public.scraper_recovery_jobs (channel_id, requested_at desc);

create table if not exists public.scraper_scan_state (
  id smallint primary key check (id = 1),
  last_daily_scan_at timestamptz,
  daily_scan_enabled boolean not null default false,
  updated_at timestamptz not null default now()
);
insert into public.scraper_scan_state (id) values (1)
on conflict (id) do nothing;

-- Initial provider is registered but deliberately not enabled until its public
-- feed format and authorization are verified by the operator.
insert into public.scraper_providers (provider_key, display_name, adapter_type, status, authorization_status)
values ('fmuser', 'FMUSER', 'public_catalog_adapter', 'setup_required', 'pending')
on conflict (provider_key) do nothing;

alter table public.scraper_providers enable row level security;
alter table public.scraper_channel_sources enable row level security;
alter table public.scraper_recovery_jobs enable row level security;
alter table public.scraper_scan_state enable row level security;

revoke all on public.scraper_providers from anon, authenticated;
revoke all on public.scraper_channel_sources from anon, authenticated;
revoke all on public.scraper_recovery_jobs from anon, authenticated;
revoke all on public.scraper_scan_state from anon, authenticated;

grant all on public.scraper_providers to service_role;
grant all on public.scraper_channel_sources to service_role;
grant all on public.scraper_recovery_jobs to service_role;
grant all on public.scraper_scan_state to service_role;
