-- Cloud saving for version 2 of the lease engine. Run once in Supabase: SQL Editor > New query > Run.
create table if not exists public.lease_v2 (
  user_id    uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  state      text not null,
  revision   integer not null default 1,
  updated_at timestamptz not null default now()
);

-- Each signed-in user can reach only their own row.
alter table public.lease_v2 enable row level security;
drop policy if exists "own lease data" on public.lease_v2;
create policy "own lease data" on public.lease_v2 for all to authenticated
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

revoke all on public.lease_v2 from anon;
grant select, insert, update, delete on public.lease_v2 to authenticated;
