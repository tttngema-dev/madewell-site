-- Made Well v21 – subscription states + payment history. Run ONCE in the Supabase SQL editor. Safe to re-run.

-- subscriptions.status can now be: active | past_due | suspended | cancelled   (no check constraint existed, none is added)
alter table public.subscriptions add column if not exists last_payment_status text;   -- COMPLETE | FAILED | PENDING | CANCELLED
alter table public.subscriptions add column if not exists last_failed_at timestamptz;

-- Every PayFast notification we accepted, once. dedupe_key stops a repeated notification being counted twice.
create table if not exists public.payments (
  id bigserial primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  m_payment_id text,
  pf_payment_id text,
  payment_status text not null,
  amount_gross numeric(10,2),
  token text,
  dedupe_key text not null,
  raw jsonb,
  created_at timestamptz not null default now(),
  unique (user_id, dedupe_key)
);
create index if not exists payments_user_idx on public.payments(user_id, created_at desc);
alter table public.payments enable row level security;
drop policy if exists "read own payments" on public.payments;
create policy "read own payments" on public.payments for select using (auth.uid() = user_id);
