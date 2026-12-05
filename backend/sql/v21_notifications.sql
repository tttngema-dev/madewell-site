-- Made Well v21 – in-app notification centre. Run ONCE in the Supabase SQL editor. Safe to re-run.
create table if not exists public.notifications (
  id bigserial primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null,                 -- closing | briefing | compliance | match | document | payment_* | subscription_*
  title text not null,
  body text,
  link text,
  dedupe_key text,
  created_at timestamptz not null default now(),
  read_at timestamptz,
  unique (user_id, dedupe_key)
);
create index if not exists notifications_user_idx on public.notifications(user_id, created_at desc);
create index if not exists notifications_unread_idx on public.notifications(user_id) where read_at is null;
alter table public.notifications enable row level security;
drop policy if exists "own notifications" on public.notifications;
create policy "own notifications" on public.notifications for select using (auth.uid() = user_id);

create table if not exists public.notification_prefs (
  user_id uuid primary key references auth.users(id) on delete cascade,
  closing_soon boolean not null default true,
  new_matches boolean not null default true,
  payments boolean not null default true,
  documents boolean not null default true,
  updated_at timestamptz default now()
);
alter table public.notification_prefs enable row level security;
drop policy if exists "own notification prefs" on public.notification_prefs;
create policy "own notification prefs" on public.notification_prefs for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
