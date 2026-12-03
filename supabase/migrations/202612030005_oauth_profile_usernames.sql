create or replace function public.create_profile_for_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  requested_username text;
  username_base text;
begin
  requested_username := new.raw_user_meta_data ->> 'username';
  if requested_username is null or requested_username !~ '^[A-Za-z0-9_]{3,24}$' then
    username_base := coalesce(
      nullif(
        lower(regexp_replace(
          coalesce(new.raw_user_meta_data ->> 'preferred_username', split_part(coalesce(new.email, ''), '@', 1), 'listener'),
          '[^A-Za-z0-9_]',
          '',
          'g'
        )),
        ''
      ),
      'listener'
    );
    username_base := left(username_base, 15);
    if char_length(username_base) < 3 then
      username_base := 'listener';
    end if;
    requested_username := username_base || '_' || left(replace(new.id::text, '-', ''), 8);
  end if;

  insert into public.profiles (id, username)
  values (new.id, requested_username)
  on conflict (id) do nothing;

  return new;
end;
$$;
