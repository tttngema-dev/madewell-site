-- Saved buyer logos (v22.3). Run once in the Supabase SQL editor.
create table if not exists public.buyer_logos (
  host text primary key,
  ok boolean not null default false,
  type text,
  data_b64 text,
  fetched_at timestamptz not null default now()
);
alter table public.buyer_logos enable row level security; -- backend-only: no public policies
