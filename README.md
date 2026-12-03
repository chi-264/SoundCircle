# SoundCircle

SoundCircle is a responsive, song-first music discovery community. A recommendation is always for one individual song, with artist and album shown only as song metadata. The app does not host or play audio.

## Run locally

```sh
npm install
cp .env.example .env
```

Set `SUPABASE_URL` and `SUPABASE_ANON_KEY` in `.env`, then apply the SQL files in `supabase/migrations/` to your Supabase project in filename order using its SQL Editor or migration tooling. If `202612030001_mvp.sql` is already applied, apply all newer migrations, including `202612030006_music_taste.sql`, `202612030007_personal_library_collections.sql`, `202612030008_social_threads_notifications.sql`, and `202612030009_merge_saved_and_want_to_listen.sql`.

Start the app:

```sh
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). Song search combines iTunes, Deezer, and MusicBrainz results, removing duplicate recordings. Without Supabase credentials the community feed runs in clearly labelled preview mode; account and write actions report that backend setup is required.

Build and run the production app:

```sh
npm run build
npm start
```

Only the Supabase anon/publishable key belongs in application configuration. Never put a Supabase service-role key in the browser or commit it to source control.

## OAuth setup

Google sign-in uses Supabase Auth. Enable Google in the Supabase dashboard and add its client ID and secret there; do not put OAuth secrets in this app's `.env` or share them in chat. Register Supabase's provider callback URL (`https://<project-ref>.supabase.co/auth/v1/callback`) with your Google OAuth client, then allow the app callback in Supabase Auth URL Configuration:

- Local: `http://localhost:3000/auth/callback`
- Production: `https://<your-app-domain>/auth/callback`

Apply `202612030005_oauth_profile_usernames.sql` before the first OAuth signup so new provider accounts receive a valid unique username.

Apple/iTunes is not configured as an OAuth provider. Song detail pages instead link to Apple Music, Spotify, and YouTube Music search results.

## MVP included

- Sign up, log in, and log out through Supabase Auth.
- Sign in with Google when enabled in Supabase Auth.
- A username, profile picture URL, and short bio.
- Search by song title, artist, or album, returning song results only.
- Publish one song with a personal explanation.
- A community feed, likes, and comments.
- Follow listeners, view follower/following counts and lists, browse recommendations in a Following feed, and organize music in a personal library.
- Reply to top-level comments, share song recommendation links, and receive in-app notifications for likes, comments, replies, and new followers.
- Find recommended songs on Apple Music, Spotify, or YouTube Music from song detail pages.
- Responsive desktop, tablet, and mobile layouts.

User following, username search, and saved recommendations are Should-have features that build on the completed Must-have release.

## Personalized discovery

The Home feed includes For You and Latest views. For You uses a rule-based ranking from a user's favorite genres, artists in their liked and saved recommendations, followed listeners, and community engagement, with a small artist-diversity preference. Profile owners can choose up to eight favorite genres; available iTunes genre metadata is stored with new catalog songs and shown on song cards. Genre matching is best-effort where a catalog does not provide genre metadata. To keep the initial ranker bounded, it considers the latest 500 recommendations and up to 100 recent likes and saves.

The Discover page adds genre filtering with Latest, Trending, and Underrated feeds. Trending counts likes and comments from the last seven days; Underrated surfaces recommendations with less engagement in that same period. Surprise me selects a random recommendation, optionally within the selected genre. Ranked and random discovery currently consider the latest 500 recommendations, and feeds load 20 results at a time.

## Personal music library and collections

The Music Library has two distinct song statuses: Saved for Later (a private shelf for songs users may want to revisit) and My Favorites (a personal preference shown on profiles). A song may have both statuses. Users can create private or public collections, rename or delete them, add songs from their library, and remove items. Public collections can be shared by link and appear on profiles. Apply `202612030007_personal_library_collections.sql` to create the library, then `202612030009_merge_saved_and_want_to_listen.sql` to merge the former Want to Listen status into Saved for Later. The merge preserves the earliest save date and existing saved recommendations.

## Replies, sharing, and notifications

Comments support one level of replies, with replies restricted to a top-level comment on the same recommendation. Recommendation links can be shared using the browser's native share sheet where supported, or copied to the clipboard. In-app notifications are generated for likes, comments, replies, and new followers; users can mark one notification or all notifications as read. Apply `202612030008_social_threads_notifications.sql` after migration 007. Its database triggers create the notification records, while row-level security limits notification reads and read-state updates to their recipient.
