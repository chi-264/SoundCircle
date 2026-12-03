alter table public.profiles
  add column if not exists favorite_genres text[] not null default '{}';

alter table public.profiles
  drop constraint if exists profiles_favorite_genres_valid;

alter table public.profiles
  add constraint profiles_favorite_genres_valid
  check (
    cardinality(favorite_genres) <= 8
    and favorite_genres <@ array[
      'Pop', 'Rock', 'Hip-Hop', 'R&B', 'Jazz', 'Classical', 'Electronic',
      'Indie', 'Metal', 'Country', 'Folk', 'K-Pop', 'J-Pop', 'OPM', 'Latin',
      'Reggae', 'Blues', 'World Music', 'Soundtrack', 'Alternative', 'Dance',
      'Afrobeats'
    ]::text[]
  );

alter table public.songs
  add column if not exists genre text;

alter table public.songs
  drop constraint if exists songs_genre_length_check;

alter table public.songs
  add constraint songs_genre_length_check
  check (genre is null or char_length(genre) <= 80);
