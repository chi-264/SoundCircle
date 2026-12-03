alter table public.comments
  add column if not exists parent_comment_id uuid references public.comments (id) on delete set null;

create index if not exists comments_parent_created_idx
on public.comments (parent_comment_id, created_at);

create or replace function public.validate_comment_parent()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  parent_recommendation_id uuid;
  parent_parent_comment_id uuid;
begin
  if new.parent_comment_id is null then
    return new;
  end if;

  select recommendation_id, parent_comment_id
  into parent_recommendation_id, parent_parent_comment_id
  from public.comments
  where id = new.parent_comment_id;

  if not found then
    raise exception 'Parent comment not found.' using errcode = '23503';
  end if;

  if parent_recommendation_id <> new.recommendation_id then
    raise exception 'Replies must belong to the same recommendation.' using errcode = '23514';
  end if;

  if parent_parent_comment_id is not null then
    raise exception 'Replies must target a top-level comment.' using errcode = '23514';
  end if;

  return new;
end;
$$;

drop trigger if exists comments_validate_parent on public.comments;
create trigger comments_validate_parent
before insert or update of parent_comment_id, recommendation_id on public.comments
for each row execute function public.validate_comment_parent();

create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  recipient_id uuid not null references public.profiles (id) on delete cascade,
  actor_id uuid not null references public.profiles (id) on delete cascade,
  type text not null check (type in ('like', 'comment', 'reply', 'follow')),
  recommendation_id uuid references public.recommendations (id) on delete cascade,
  comment_id uuid references public.comments (id) on delete cascade,
  created_at timestamptz not null default now(),
  read_at timestamptz,
  check (recipient_id <> actor_id)
);

create index if not exists notifications_recipient_created_idx
on public.notifications (recipient_id, created_at desc);

create index if not exists notifications_unread_recipient_idx
on public.notifications (recipient_id)
where read_at is null;

alter table public.notifications enable row level security;

drop policy if exists "Users read their notifications" on public.notifications;
create policy "Users read their notifications"
on public.notifications for select
using (auth.uid() = recipient_id);

drop policy if exists "Users mark their notifications read" on public.notifications;
create policy "Users mark their notifications read"
on public.notifications for update
using (auth.uid() = recipient_id)
with check (auth.uid() = recipient_id);

grant select on public.notifications to authenticated;
grant update (read_at) on public.notifications to authenticated;

create or replace function public.notify_recommendation_like()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_user_id uuid;
begin
  select user_id into target_user_id
  from public.recommendations
  where id = new.recommendation_id;

  if target_user_id is not null and target_user_id <> new.user_id then
    insert into public.notifications (recipient_id, actor_id, type, recommendation_id)
    values (target_user_id, new.user_id, 'like', new.recommendation_id);
  end if;
  return new;
end;
$$;

create or replace function public.notify_recommendation_comment()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_user_id uuid;
  notification_type text;
begin
  if new.parent_comment_id is null then
    select user_id into target_user_id
    from public.recommendations
    where id = new.recommendation_id;
    notification_type := 'comment';
  else
    select user_id into target_user_id
    from public.comments
    where id = new.parent_comment_id;
    notification_type := 'reply';
  end if;

  if target_user_id is not null and target_user_id <> new.user_id then
    insert into public.notifications (recipient_id, actor_id, type, recommendation_id, comment_id)
    values (target_user_id, new.user_id, notification_type, new.recommendation_id, new.id);
  end if;
  return new;
end;
$$;

create or replace function public.notify_new_follower()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.follower_id <> new.following_id then
    insert into public.notifications (recipient_id, actor_id, type)
    values (new.following_id, new.follower_id, 'follow');
  end if;
  return new;
end;
$$;

drop trigger if exists likes_create_notification on public.likes;
create trigger likes_create_notification
after insert on public.likes
for each row execute function public.notify_recommendation_like();

drop trigger if exists comments_create_notification on public.comments;
create trigger comments_create_notification
after insert on public.comments
for each row execute function public.notify_recommendation_comment();

drop trigger if exists follows_create_notification on public.follows;
create trigger follows_create_notification
after insert on public.follows
for each row execute function public.notify_new_follower();

revoke all on function public.notify_recommendation_like() from public, anon, authenticated;
revoke all on function public.notify_recommendation_comment() from public, anon, authenticated;
revoke all on function public.notify_new_follower() from public, anon, authenticated;
