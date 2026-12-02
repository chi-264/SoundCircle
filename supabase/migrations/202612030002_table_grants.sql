grant usage on schema public to anon, authenticated;

grant select on public.profiles, public.songs, public.recommendations, public.likes, public.comments
to anon, authenticated;

grant insert, update on public.profiles to authenticated;
grant insert on public.songs to authenticated;
grant insert, update, delete on public.recommendations to authenticated;
grant insert, delete on public.likes to authenticated;
grant insert, update, delete on public.comments to authenticated;
