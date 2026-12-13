-- Stores anonymous viewer presence; all reads/writes are server-side only.
create table if not exists public.user_presence (
  device_id text primary key,
  device_name text not null default 'Generic Device',
  os_version text not null default 'Unknown OS',
  app_version text not null default '1.0.0',
  status text not null default 'online',
  current_page text,
  current_channel_id text,
  current_channel_name text,
  current_event_id text,
  current_event_name text,
  ip_address inet,
  country_code char(2) not null default 'UN',
  last_active_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create index if not exists user_presence_last_active_at_idx
  on public.user_presence (last_active_at desc);

alter table public.user_presence enable row level security;
revoke all on table public.user_presence from anon, authenticated;
grant all on table public.user_presence to service_role;
