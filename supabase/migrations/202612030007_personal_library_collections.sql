create table if not exists public.saved_music (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  song_id uuid not null references public.songs (id) on delete restrict,
  status text not null check (status in ('saved', 'want_to_listen', 'favorite')),
  created_at timestamptz not null default now(),
  unique (user_id, song_id, status)
);

insert into public.saved_music (user_id, song_id, status, created_at)
select distinct on (saved.user_id, recommendation.song_id)
  saved.user_id,
  recommendation.song_id,
  'saved',
  saved.created_at
from public.saved_recommendations as saved
join public.recommendations as recommendation on recommendation.id = saved.recommendation_id
order by saved.user_id, recommendation.song_id, saved.created_at
on conflict (user_id, song_id, status) do nothing;

create index if not exists saved_music_user_status_created_idx
on public.saved_music (user_id, status, created_at desc);

alter table public.saved_music enable row level security;

drop policy if exists "Users read their saved music" on public.saved_music;
create policy "Users read their saved music"
on public.saved_music for select
using (auth.uid() = user_id or status = 'favorite');

drop policy if exists "Users save their own music" on public.saved_music;
create policy "Users save their own music"
on public.saved_music for insert
with check (auth.uid() = user_id);

drop policy if exists "Users remove their saved music" on public.saved_music;
create policy "Users remove their saved music"
on public.saved_music for delete
using (auth.uid() = user_id);

create table if not exists public.collections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  description text not null default '' check (char_length(description) <= 300),
  visibility text not null default 'private' check (visibility in ('private', 'public')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists collections_user_created_idx
on public.collections (user_id, created_at desc);

drop trigger if exists collections_set_updated_at on public.collections;
create trigger collections_set_updated_at
before update on public.collections
for each row execute function public.set_updated_at();

alter table public.collections enable row level security;

drop policy if exists "Public collections and owners can read collections" on public.collections;
create policy "Public collections and owners can read collections"
on public.collections for select
using (visibility = 'public' or auth.uid() = user_id);

drop policy if exists "Users create their own collections" on public.collections;
create policy "Users create their own collections"
on public.collections for insert
with check (auth.uid() = user_id);

drop policy if exists "Users update their own collections" on public.collections;
create policy "Users update their own collections"
on public.collections for update
using (auth.uid() = user_id)
with check (auth.uid() = user_id);

drop policy if exists "Users delete their own collections" on public.collections;
create policy "Users delete their own collections"
on public.collections for delete
using (auth.uid() = user_id);

create table if not exists public.collection_items (
  id uuid primary key default gen_random_uuid(),
  collection_id uuid not null references public.collections (id) on delete cascade,
  song_id uuid not null references public.songs (id) on delete restrict,
  added_at timestamptz not null default now(),
  unique (collection_id, song_id)
);

create index if not exists collection_items_collection_added_idx
on public.collection_items (collection_id, added_at desc);

alter table public.collection_items enable row level security;

drop policy if exists "Public collections and owners can read items" on public.collection_items;
create policy "Public collections and owners can read items"
on public.collection_items for select
using (
  exists (
    select 1
    from public.collections
    where collections.id = collection_items.collection_id
      and (collections.visibility = 'public' or collections.user_id = auth.uid())
  )
);

drop policy if exists "Owners add collection items" on public.collection_items;
create policy "Owners add collection items"
on public.collection_items for insert
with check (
  exists (
    select 1
    from public.collections
    where collections.id = collection_items.collection_id
      and collections.user_id = auth.uid()
  )
);

drop policy if exists "Owners remove collection items" on public.collection_items;
create policy "Owners remove collection items"
on public.collection_items for delete
using (
  exists (
    select 1
    from public.collections
    where collections.id = collection_items.collection_id
      and collections.user_id = auth.uid()
  )
);

grant select on public.saved_music, public.collections, public.collection_items to anon, authenticated;
grant insert, delete on public.saved_music to authenticated;
grant insert, update, delete on public.collections, public.collection_items to authenticated;
