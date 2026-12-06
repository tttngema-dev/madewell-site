-- Made Well: Creator Partner Programme (affiliates). Run ONCE in the Supabase SQL editor (safe to re-run).
-- All of these tables are only touched by the backend (service role). No public policies on purpose.

create table if not exists public.affiliates (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references auth.users(id) on delete cascade,
  code text not null unique,                       -- upper case letters and digits, 4-20
  display_name text not null,
  status text not null default 'pending',          -- pending | approved | suspended
  payout_details text,                             -- where to pay them (bank name, account holder, account number)
  agreed_terms_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.affiliate_clicks (
  id bigserial primary key,
  affiliate_id uuid not null references public.affiliates(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index if not exists affiliate_clicks_aff_idx on public.affiliate_clicks(affiliate_id, created_at);

-- one customer belongs to ONE creator, for good (kept on the account, not just in a browser cookie)
create table if not exists public.affiliate_referrals (
  user_id uuid primary key references auth.users(id) on delete cascade,
  affiliate_id uuid not null references public.affiliates(id) on delete cascade,
  code text not null,
  source text not null default 'link',             -- link | code
  created_at timestamptz not null default now()
);
create index if not exists affiliate_referrals_aff_idx on public.affiliate_referrals(affiliate_id);

create table if not exists public.affiliate_payouts (
  id bigserial primary key,
  affiliate_id uuid not null references public.affiliates(id) on delete cascade,
  amount_cents int not null,
  reference text not null,                         -- e.g. the EFT reference
  created_at timestamptz not null default now()
);

create table if not exists public.affiliate_commissions (
  id bigserial primary key,
  affiliate_id uuid not null references public.affiliates(id) on delete cascade,
  referral_user_id uuid references auth.users(id) on delete set null,
  payment_key text not null unique,                -- the PayFast payment id: the same payment can never pay twice
  gross_cents int not null,
  commission_cents int not null,
  status text not null default 'pending',          -- pending | paid | reversed   (approved = pending + holding period over)
  eligible_at timestamptz not null,                -- payable from this date (14-day holding period)
  paid_at timestamptz,
  payout_id bigint references public.affiliate_payouts(id),
  reversed_at timestamptz,
  reverse_reason text,
  created_at timestamptz not null default now()
);
create index if not exists affiliate_commissions_aff_idx on public.affiliate_commissions(affiliate_id, status);

alter table public.affiliates enable row level security;
alter table public.affiliate_clicks enable row level security;
alter table public.affiliate_referrals enable row level security;
alter table public.affiliate_payouts enable row level security;
alter table public.affiliate_commissions enable row level security;
