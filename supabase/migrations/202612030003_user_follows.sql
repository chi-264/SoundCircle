create table if not exists public.follows (
  follower_id uuid not null references public.profiles (id) on delete cascade,
  following_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (follower_id, following_id),
  check (follower_id <> following_id)
);

create index if not exists follows_following_id_idx on public.follows (following_id, created_at desc);

alter table public.follows enable row level security;

create policy "Follows are publicly readable"
on public.follows for select
using (true);

create policy "Users follow as themselves"
on public.follows for insert
with check (auth.uid() = follower_id and follower_id <> following_id);

create policy "Users unfollow themselves"
on public.follows for delete
using (auth.uid() = follower_id);

grant select on public.follows to anon, authenticated;
grant insert, delete on public.follows to authenticated;
