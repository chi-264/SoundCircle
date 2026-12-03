create table if not exists public.saved_recommendations (
  user_id uuid not null references public.profiles (id) on delete cascade,
  recommendation_id uuid not null references public.recommendations (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, recommendation_id)
);

create index if not exists saved_recommendations_user_created_idx
on public.saved_recommendations (user_id, created_at desc);

alter table public.saved_recommendations enable row level security;

create policy "Users read their own saved recommendations"
on public.saved_recommendations for select
using (auth.uid() = user_id);

create policy "Users save recommendations as themselves"
on public.saved_recommendations for insert
with check (auth.uid() = user_id);

create policy "Users remove their own saved recommendations"
on public.saved_recommendations for delete
using (auth.uid() = user_id);

grant select, insert, delete on public.saved_recommendations to authenticated;
