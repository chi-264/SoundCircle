create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  username text not null check (username ~ '^[A-Za-z0-9_]{3,24}$'),
  avatar_url text,
  bio text not null default '' check (char_length(bio) <= 160),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists profiles_username_lower_idx on public.profiles (lower(username));

create table if not exists public.songs (
  id uuid primary key default gen_random_uuid(),
  provider text not null,
  provider_id text not null,
  title text not null,
  artist text,
  album text,
  release_date date,
  artwork_url text,
  created_at timestamptz not null default now(),
  unique (provider, provider_id)
);

create table if not exists public.recommendations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  song_id uuid not null references public.songs (id) on delete restrict,
  explanation text not null check (char_length(explanation) between 8 and 1000),
  created_at timestamptz not null default now()
);

create table if not exists public.likes (
  user_id uuid not null references public.profiles (id) on delete cascade,
  recommendation_id uuid not null references public.recommendations (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, recommendation_id)
);

create table if not exists public.comments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  recommendation_id uuid not null references public.recommendations (id) on delete cascade,
  content text not null check (char_length(content) between 1 and 500),
  created_at timestamptz not null default now()
);

create index if not exists recommendations_created_at_idx on public.recommendations (created_at desc);
create index if not exists recommendations_user_id_idx on public.recommendations (user_id, created_at desc);
create index if not exists comments_recommendation_id_idx on public.comments (recommendation_id, created_at);

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists profiles_set_updated_at on public.profiles;
create trigger profiles_set_updated_at
before update on public.profiles
for each row execute function public.set_updated_at();

create or replace function public.create_profile_for_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  requested_username text;
begin
  requested_username := coalesce(
    new.raw_user_meta_data ->> 'username',
    split_part(new.email, '@', 1),
    'listener'
  );

  insert into public.profiles (id, username)
  values (
    new.id,
    coalesce(nullif(lower(regexp_replace(requested_username, '[^A-Za-z0-9_]', '', 'g')), ''), 'listener')
  )
  on conflict (id) do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created_profile on auth.users;
create trigger on_auth_user_created_profile
after insert on auth.users
for each row execute function public.create_profile_for_new_user();

alter table public.profiles enable row level security;
alter table public.songs enable row level security;
alter table public.recommendations enable row level security;
alter table public.likes enable row level security;
alter table public.comments enable row level security;

create policy "Profiles are publicly readable"
on public.profiles for select
using (true);

create policy "Users create their own profile"
on public.profiles for insert
with check (auth.uid() = id);

create policy "Users update their own profile"
on public.profiles for update
using (auth.uid() = id)
with check (auth.uid() = id);

create policy "Songs are publicly readable"
on public.songs for select
using (true);

create policy "Authenticated users add catalog songs"
on public.songs for insert
with check (auth.uid() is not null);

create policy "Recommendations are publicly readable"
on public.recommendations for select
using (true);

create policy "Users publish their own recommendations"
on public.recommendations for insert
with check (auth.uid() = user_id);

create policy "Users edit their own recommendations"
on public.recommendations for update
using (auth.uid() = user_id)
with check (auth.uid() = user_id);

create policy "Users delete their own recommendations"
on public.recommendations for delete
using (auth.uid() = user_id);

create policy "Likes are publicly readable"
on public.likes for select
using (true);

create policy "Users like recommendations as themselves"
on public.likes for insert
with check (auth.uid() = user_id);

create policy "Users remove their own likes"
on public.likes for delete
using (auth.uid() = user_id);

create policy "Comments are publicly readable"
on public.comments for select
using (true);

create policy "Authenticated users comment as themselves"
on public.comments for insert
with check (auth.uid() = user_id);

create policy "Users edit their own comments"
on public.comments for update
using (auth.uid() = user_id)
with check (auth.uid() = user_id);

create policy "Users delete their own comments"
on public.comments for delete
using (auth.uid() = user_id);
