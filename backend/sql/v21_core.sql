-- Made Well v21 – core changes. Run ONCE in the Supabase SQL editor. Safe to re-run; changes nothing that exists.

-- 1. A saved copy of tenders that were emailed, shared or opened, so links keep working after the backend restarts
create table if not exists public.tender_snapshots (
  ocid text primary key,
  data jsonb not null,
  updated_at timestamptz not null default now()
);
create index if not exists tender_snapshots_updated_idx on public.tender_snapshots(updated_at);
alter table public.tender_snapshots enable row level security;   -- backend (service role) only; no policy on purpose

-- 2. Saved tenders: preparation checklist, reminder choice, last opened (notes + status already exist)
alter table public.saved_tenders add column if not exists checklist jsonb not null default '{}'::jsonb;
alter table public.saved_tenders add column if not exists reminder_days integer;      -- null = default (7 days and 1 day before closing)
alter table public.saved_tenders add column if not exists updated_at timestamptz default now();
alter table public.saved_tenders add column if not exists province text;
alter table public.saved_tenders add column if not exists ref_no text;
create unique index if not exists saved_tenders_user_ocid_uidx on public.saved_tenders(user_id, ocid);  -- no duplicate saves
create index if not exists saved_tenders_user_status_idx on public.saved_tenders(user_id, status);
