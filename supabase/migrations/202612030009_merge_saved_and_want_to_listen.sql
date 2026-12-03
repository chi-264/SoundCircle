insert into public.saved_music as existing_saved (user_id, song_id, status, created_at)
select user_id, song_id, 'saved', min(created_at)
from public.saved_music
where status = 'want_to_listen'
group by user_id, song_id
on conflict (user_id, song_id, status)
do update set created_at = least(existing_saved.created_at, excluded.created_at);

delete from public.saved_music
where status = 'want_to_listen';

alter table public.saved_music
  drop constraint if exists saved_music_status_check;

alter table public.saved_music
  add constraint saved_music_status_check
  check (status in ('saved', 'favorite'));
