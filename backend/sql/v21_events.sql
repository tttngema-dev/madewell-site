-- Made Well v21 – privacy-conscious product analytics. No names, emails or search text are stored.
-- Run ONCE in the Supabase SQL editor. Safe to re-run.
create table if not exists public.events (
  id bigserial primary key,
  name text not null,
  anon_id text,                       -- random id kept in the browser, not linked to a person
  user_id uuid references auth.users(id) on delete set null,
  props jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists events_name_idx on public.events(name, created_at);
create index if not exists events_created_idx on public.events(created_at);
alter table public.events enable row level security;          -- backend only
