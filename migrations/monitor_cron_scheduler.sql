-- GoPlay production health-monitor scheduler prerequisites.
-- pg_cron invokes the protected Vercel route; pg_net performs the HTTP request.
create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net;

-- A database-backed lease prevents duplicate scans across serverless instances.
create table if not exists public.monitor_scan_lock (
  id smallint primary key check (id = 1),
  locked_until timestamptz null,
  updated_at timestamptz not null default now()
);

insert into public.monitor_scan_lock (id, locked_until)
values (1, null)
on conflict (id) do nothing;

alter table public.monitor_scan_lock enable row level security;
revoke all on public.monitor_scan_lock from anon, authenticated;
grant all on public.monitor_scan_lock to service_role;
