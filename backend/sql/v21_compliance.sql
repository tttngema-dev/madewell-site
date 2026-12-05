-- Made Well v21 – compliance-document tracker (dates typed in by the user; never verified with any authority).
-- Run ONCE in the Supabase SQL editor. Safe to re-run.
create table if not exists public.compliance_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('tax','bbbee','csd','cidb','coida','other')),
  label text,
  reference text,
  issued_on date,
  expires_on date,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists compliance_items_user_idx on public.compliance_items(user_id, expires_on);
alter table public.compliance_items enable row level security;
drop policy if exists "own compliance items" on public.compliance_items;
create policy "own compliance items" on public.compliance_items for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
