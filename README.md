# SoundCircle

SoundCircle is a responsive, song-first music discovery community. A recommendation is always for one individual song, with artist and album shown only as song metadata. The app does not host or play audio.

## Run locally

```sh
npm install
cp .env.example .env
```

Set `SUPABASE_URL` and `SUPABASE_ANON_KEY` in `.env`, then apply the SQL files in `supabase/migrations/` to your Supabase project in filename order using its SQL Editor or migration tooling. If `202612030001_mvp.sql` is already applied, apply the newer migration only.

Start the app:

```sh
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). Without Supabase credentials the community feed runs in clearly labelled preview mode and the public iTunes song search remains available. Account and write actions report that backend setup is required.

Build and run the production app:

```sh
npm run build
npm start
```

Only the Supabase anon/publishable key belongs in application configuration. Never put a Supabase service-role key in the browser or commit it to source control.

## MVP included

- Sign up, log in, and log out through Supabase Auth.
- A username, profile picture URL, and short bio.
- Search by song title, artist, or album, returning song results only.
- Publish one song with a personal explanation.
- A community feed, likes, and comments.
- Follow listeners, browse their recommendations in a Following feed, and save recommendations to a personal library.
- Responsive desktop, tablet, and mobile layouts.

User following, username search, and saved recommendations are Should-have features that build on the completed Must-have release.
