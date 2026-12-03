import 'dotenv/config';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const app = express();
const port = Number(process.env.PORT || 3000);
const root = path.dirname(fileURLToPath(import.meta.url));
const isProduction = process.env.NODE_ENV === 'production';
const supabaseUrl = process.env.SUPABASE_URL?.replace(/\/+$/, '');
const supabaseKey = process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_PUBLISHABLE_KEY;
const supabaseConfigured = Boolean(supabaseUrl && supabaseKey);
const musicBrainzUserAgent = 'SoundCircle/0.1.0 (https://github.com/chi-264/SoundCircle)';
let musicBrainzQueue = Promise.resolve();
let lastMusicBrainzRequestAt = 0;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

app.disable('x-powered-by');
app.use(express.json({ limit: '32kb' }));

function requireSupabase() {
  if (!supabaseConfigured) {
    throw new HttpError(503, 'Supabase is not configured. Add SUPABASE_URL and SUPABASE_ANON_KEY to .env.');
  }
}

function bearerToken(req) {
  const header = req.get('authorization') || '';
  return header.startsWith('Bearer ') ? header.slice(7) : '';
}

function validateUuid(value) {
  if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value)) {
    throw new HttpError(400, 'Invalid identifier.');
  }
}

async function readResponse(response) {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return { message: text };
  }
}

async function supabaseRequest(resource, { method = 'GET', token, body, prefer } = {}) {
  requireSupabase();
  const headers = {
    apikey: supabaseKey,
    authorization: `Bearer ${token || supabaseKey}`,
    accept: 'application/json',
  };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (prefer) headers.prefer = prefer;

  const response = await fetch(`${supabaseUrl}${resource}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await readResponse(response);
  if (!response.ok) {
    throw new HttpError(response.status, data?.msg || data?.message || data?.error_description || 'Supabase request failed.');
  }
  return data;
}

async function supabaseCount(resource) {
  requireSupabase();
  const response = await fetch(`${supabaseUrl}${resource}`, {
    headers: {
      apikey: supabaseKey,
      authorization: `Bearer ${supabaseKey}`,
      accept: 'application/json',
      prefer: 'count=exact',
      range: '0-0',
    },
  });
  const data = await readResponse(response);
  if (!response.ok) {
    throw new HttpError(response.status, data?.msg || data?.message || 'Supabase count request failed.');
  }
  const match = response.headers.get('content-range')?.match(/\/(\d+|\*)$/);
  if (!match || match[1] === '*') throw new HttpError(502, 'Could not determine profile connection counts.');
  return Number(match[1]);
}

async function authRequest(resource, { method = 'GET', token, body } = {}) {
  requireSupabase();
  const headers = { apikey: supabaseKey, accept: 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';

  const response = await fetch(`${supabaseUrl}/auth/v1/${resource}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await readResponse(response);
  if (!response.ok) {
    throw new HttpError(response.status, data?.msg || data?.message || data?.error_description || 'Authentication request failed.');
  }
  return data;
}

async function authenticatedUser(req) {
  const token = bearerToken(req);
  if (!token) throw new HttpError(401, 'Please sign in to continue.');
  const user = await authRequest('user', { token });
  return { token, user };
}

async function profileFor(user, token) {
  const query = new URLSearchParams({ select: 'id,username,avatar_url,bio,created_at', id: `eq.${user.id}`, limit: '1' });
  const rows = await supabaseRequest(`/rest/v1/profiles?${query}`, { token });
  if (rows?.[0]) return rows[0];

  const preferredUsername = user.user_metadata?.username;
  const username = typeof preferredUsername === 'string' && /^[a-zA-Z0-9_]{3,24}$/.test(preferredUsername)
    ? preferredUsername
    : `${String(user.user_metadata?.preferred_username || user.email?.split('@')[0] || 'listener')
      .toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 15) || 'listener'}_${user.id.replaceAll('-', '').slice(0, 8)}`;
  const inserted = await supabaseRequest('/rest/v1/profiles?on_conflict=id', {
    method: 'POST',
    token,
    prefer: 'resolution=merge-duplicates,return=representation',
    body: { id: user.id, username },
  });
  if (!inserted?.[0]) throw new HttpError(500, 'Could not load your profile.');
  return inserted[0];
}

async function findProfileByUsername(username) {
  const query = new URLSearchParams({
    select: 'id,username,avatar_url,bio,created_at',
    username: `eq.${username}`,
    limit: '1',
  });
  const rows = await supabaseRequest(`/rest/v1/profiles?${query}`);
  if (!rows?.[0]) throw new HttpError(404, 'Profile not found.');
  return rows[0];
}

function mapRecommendation(row, currentUserId) {
  const likes = row.likes || [];
  const comments = row.comments || [];
  return {
    id: row.id,
    explanation: row.explanation,
    createdAt: row.created_at,
    author: row.profiles || { username: 'listener' },
    song: row.songs,
    likesCount: likes.length,
    commentsCount: comments.length,
    liked: Boolean(currentUserId && likes.some((like) => like.user_id === currentUserId)),
    saved: Boolean(row.saved),
  };
}

async function savedRecommendationIdsFor(userId, token, recommendationIds) {
  if (!userId || !recommendationIds.length) return new Set();
  const query = new URLSearchParams({
    select: 'recommendation_id',
    user_id: `eq.${userId}`,
    recommendation_id: `in.(${recommendationIds.join(',')})`,
    limit: String(recommendationIds.length),
  });
  const rows = await supabaseRequest(`/rest/v1/saved_recommendations?${query}`, { token });
  return new Set((rows || []).map((row) => row.recommendation_id));
}

function recommendationSelect() {
  return 'id,user_id,song_id,explanation,created_at,profiles!recommendations_user_id_fkey(username,avatar_url),songs(id,title,artist,album,release_date,artwork_url),likes(user_id),comments(id)';
}

async function lookupItunesSong(providerId) {
  const query = new URLSearchParams({ id: providerId, entity: 'song' });
  const data = await catalogJson(`https://itunes.apple.com/lookup?${query}`, 'iTunes');
  if (!Array.isArray(data?.results)) throw new HttpError(502, 'The selected song could not be verified with iTunes.');
  const track = data.results.find((item) => item.wrapperType === 'track' && item.kind === 'song' && String(item.trackId) === providerId);
  if (!track?.trackName) throw new HttpError(400, 'That song is no longer available in the catalog. Search again to choose a current result.');
  return {
    provider: 'itunes',
    provider_id: providerId,
    title: track.trackName,
    artist: track.artistName || null,
    album: track.collectionName || null,
    release_date: track.releaseDate ? track.releaseDate.slice(0, 10) : null,
    artwork_url: track.artworkUrl100 ? track.artworkUrl100.replace('100x100bb', '300x300bb') : null,
  };
}

async function catalogJson(url, provider, headers = {}) {
  let response;
  try {
    response = await fetch(url, {
      headers: { accept: 'application/json', ...headers },
      signal: AbortSignal.timeout(6000),
    });
  } catch {
    throw new HttpError(502, `${provider} is temporarily unavailable.`);
  }
  const data = await readResponse(response);
  if (!response.ok || data?.error) throw new HttpError(502, `${provider} is temporarily unavailable.`);
  return data;
}

function musicBrainzJson(url) {
  // MusicBrainz limits requests by source IP, so serialize them to about one per second.
  const request = musicBrainzQueue.then(async () => {
    const delay = Math.max(0, 1050 - (Date.now() - lastMusicBrainzRequestAt));
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    lastMusicBrainzRequestAt = Date.now();
    return catalogJson(url, 'MusicBrainz', { 'User-Agent': musicBrainzUserAgent });
  });
  musicBrainzQueue = request.then(() => undefined, () => undefined);
  return request;
}

function normalizedCatalogDate(value) {
  const match = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(String(value || '').slice(0, 10));
  if (!match) return null;
  return `${match[1]}-${match[2] || '01'}-${match[3] || '01'}`;
}

function musicBrainzArtistName(credits) {
  return (credits || [])
    .map((credit) => {
      if (typeof credit === 'string') return credit;
      return `${credit.name || credit.artist?.name || ''}${credit.joinphrase || ''}`;
    })
    .join('')
    .trim();
}

function normalizeCatalogText(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^\p{Letter}\p{Number}]+/gu, ' ')
    .trim();
}

function mergeCatalogSongs(providerResults) {
  const songs = [];
  const byIdentity = new Map();
  for (const result of providerResults.flat()) {
    const title = normalizeCatalogText(result.title);
    const artist = normalizeCatalogText(result.artist);
    const key = title && artist ? `${title}|${artist}` : `${result.provider}:${result.providerId}`;
    const group = byIdentity.get(key) || [];
    const duplicate = group.find((song) => (
      !song.durationMs || !result.durationMs || Math.abs(song.durationMs - result.durationMs) <= 5000
    ));
    if (duplicate) {
      duplicate.sources = [...new Set([...duplicate.sources, ...result.sources])];
      duplicate.artworkUrl ||= result.artworkUrl;
      duplicate.album ||= result.album;
      duplicate.releaseDate ||= result.releaseDate;
      duplicate.genre ||= result.genre;
      continue;
    }
    group.push(result);
    byIdentity.set(key, group);
    songs.push(result);
  }
  return songs;
}

async function searchItunesSongs(term) {
  const query = new URLSearchParams({ term, entity: 'song', limit: '20', media: 'music' });
  const data = await catalogJson(`https://itunes.apple.com/search?${query}`, 'iTunes');
  if (!Array.isArray(data?.results)) throw new HttpError(502, 'iTunes is temporarily unavailable.');
  return data.results
    .filter((item) => item.wrapperType === 'track' && item.kind === 'song' && item.trackId && item.trackName)
    .map((item) => ({
      provider: 'itunes',
      providerId: String(item.trackId),
      title: item.trackName,
      artist: item.artistName || '',
      album: item.collectionName || '',
      artworkUrl: (item.artworkUrl100 || '').replace('100x100bb', '300x300bb'),
      releaseDate: normalizedCatalogDate(item.releaseDate),
      durationMs: item.trackTimeMillis || null,
      genre: item.primaryGenreName || '',
      sources: ['iTunes'],
    }));
}

async function searchDeezerSongs(term) {
  const query = new URLSearchParams({ q: term, limit: '20' });
  const data = await catalogJson(`https://api.deezer.com/search/track?${query}`, 'Deezer');
  if (!Array.isArray(data?.data)) throw new HttpError(502, 'Deezer is temporarily unavailable.');
  return data.data
    .filter((track) => track.id && track.title)
    .map((track) => ({
      provider: 'deezer',
      providerId: String(track.id),
      title: track.title,
      artist: track.artist?.name || '',
      album: track.album?.title || '',
      artworkUrl: track.album?.cover_xl || track.album?.cover_big || track.album?.cover_medium || '',
      releaseDate: normalizedCatalogDate(track.release_date || track.album?.release_date),
      durationMs: track.duration ? track.duration * 1000 : null,
      genre: '',
      sources: ['Deezer'],
    }));
}

async function searchMusicBrainzSongs(term) {
  const query = new URLSearchParams({ query: term, fmt: 'json', limit: '20' });
  const data = await musicBrainzJson(`https://musicbrainz.org/ws/2/recording/?${query}`);
  if (!Array.isArray(data?.recordings)) throw new HttpError(502, 'MusicBrainz is temporarily unavailable.');
  return data.recordings
    .filter((recording) => recording.id && recording.title)
    .map((recording) => ({
      provider: 'musicbrainz',
      providerId: recording.id,
      title: recording.title,
      artist: musicBrainzArtistName(recording['artist-credit']),
      album: recording.releases?.[0]?.title || '',
      artworkUrl: '',
      releaseDate: normalizedCatalogDate(recording['first-release-date'] || recording.releases?.[0]?.date),
      durationMs: recording.length || null,
      genre: '',
      sources: ['MusicBrainz'],
    }));
}

async function lookupDeezerSong(providerId) {
  const data = await catalogJson(`https://api.deezer.com/track/${providerId}`, 'Deezer');
  if (String(data?.id) !== providerId || !data.title) {
    throw new HttpError(400, 'That song is no longer available in Deezer. Search again to choose a current result.');
  }
  return {
    provider: 'deezer',
    provider_id: providerId,
    title: data.title,
    artist: data.artist?.name || null,
    album: data.album?.title || null,
    release_date: normalizedCatalogDate(data.release_date),
    artwork_url: data.album?.cover_xl || data.album?.cover_big || data.album?.cover_medium || null,
  };
}

async function lookupMusicBrainzSong(providerId) {
  const query = new URLSearchParams({ fmt: 'json', inc: 'artists releases', limit: '5' });
  const recording = await musicBrainzJson(`https://musicbrainz.org/ws/2/recording/${providerId}?${query}`);
  if (recording?.id !== providerId || !recording.title) {
    throw new HttpError(400, 'That song is no longer available in MusicBrainz. Search again to choose a current result.');
  }
  const release = recording.releases?.find((item) => item.status === 'Official') || recording.releases?.[0];
  const artist = musicBrainzArtistName(recording['artist-credit'] || release?.['artist-credit']);
  return {
    provider: 'musicbrainz',
    provider_id: providerId,
    title: recording.title,
    artist: artist || null,
    album: release?.title || null,
    release_date: normalizedCatalogDate(recording['first-release-date'] || release?.date),
    artwork_url: null,
  };
}

async function lookupCatalogSong(provider, providerId) {
  if (provider === 'itunes') return lookupItunesSong(providerId);
  if (provider === 'deezer') return lookupDeezerSong(providerId);
  if (provider === 'musicbrainz') return lookupMusicBrainzSong(providerId);
  throw new HttpError(400, 'Select a song from the search results.');
}

app.get('/api/config', (_req, res) => {
  res.json({
    supabaseConfigured,
    ...(supabaseConfigured ? { supabaseUrl, supabaseAnonKey: supabaseKey } : {}),
    musicSearchAvailable: true,
  });
});

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', supabaseConfigured });
});

app.post('/api/auth/signup', async (req, res, next) => {
  try {
    const { email, password, username } = req.body || {};
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email || '')) throw new HttpError(400, 'Enter a valid email address.');
    if (typeof password !== 'string' || password.length < 8) throw new HttpError(400, 'Password must be at least 8 characters.');
    if (typeof username !== 'string' || !/^[a-zA-Z0-9_]{3,24}$/.test(username)) {
      throw new HttpError(400, 'Username must be 3–24 letters, numbers, or underscores.');
    }

    const data = await authRequest('signup', { method: 'POST', body: { email, password, data: { username } } });
    res.status(201).json({
      user: data.user,
      session: data.access_token ? data : null,
      confirmationRequired: !data.access_token,
    });
  } catch (error) {
    next(error);
  }
});

app.post('/api/auth/login', async (req, res, next) => {
  try {
    const { email, password } = req.body || {};
    if (!email || !password) throw new HttpError(400, 'Enter your email and password.');
    const data = await authRequest('token?grant_type=password', { method: 'POST', body: { email, password } });
    res.json(data);
  } catch (error) {
    next(error);
  }
});

app.post('/api/auth/logout', async (req, res, next) => {
  try {
    const { token } = await authenticatedUser(req);
    await authRequest('logout', { method: 'POST', token });
    res.status(204).end();
  } catch (error) {
    next(error);
  }
});

app.get('/api/auth/me', async (req, res, next) => {
  try {
    const { token, user } = await authenticatedUser(req);
    const profile = await profileFor(user, token);
    res.json({ user: { id: user.id, email: user.email }, profile });
  } catch (error) {
    next(error);
  }
});

app.get('/api/music/search', async (req, res, next) => {
  try {
    const term = String(req.query.q || '').trim();
    if (term.length < 2) throw new HttpError(400, 'Enter at least 2 characters to search.');
    if (term.length > 100) throw new HttpError(400, 'Search must be 100 characters or fewer.');

    const providers = [
      { name: 'iTunes', search: searchItunesSongs },
      { name: 'Deezer', search: searchDeezerSongs },
      { name: 'MusicBrainz', search: searchMusicBrainzSongs },
    ];
    const results = await Promise.allSettled(providers.map(({ search }) => search(term)));
    const availableResults = [];
    const warnings = [];
    results.forEach((result, index) => {
      if (result.status === 'fulfilled') availableResults.push(result.value);
      else warnings.push(providers[index].name);
    });
    if (!availableResults.length) {
      throw new HttpError(502, 'All song catalogs are temporarily unavailable. Please try again.');
    }
    res.json({ songs: mergeCatalogSongs(availableResults), warnings });
  } catch (error) {
    next(error);
  }
});

app.get('/api/recommendations', async (req, res, next) => {
  try {
    let currentUserId = null;
    const token = bearerToken(req);
    if (token) currentUserId = (await authRequest('user', { token })).id;
    const query = new URLSearchParams({
      select: recommendationSelect(),
      order: 'created_at.desc',
      limit: '30',
    });
    const rows = await supabaseRequest(`/rest/v1/recommendations?${query}`, { token });
    const savedIds = await savedRecommendationIdsFor(currentUserId, token, (rows || []).map((row) => row.id));
    res.json({ recommendations: (rows || []).map((row) => mapRecommendation({ ...row, saved: savedIds.has(row.id) }, currentUserId)) });
  } catch (error) {
    next(error);
  }
});

app.get('/api/recommendations/:id', async (req, res, next) => {
  try {
    validateUuid(req.params.id);
    let currentUserId = null;
    const token = bearerToken(req);
    if (token) currentUserId = (await authRequest('user', { token })).id;
    const query = new URLSearchParams({
      select: recommendationSelect(),
      id: `eq.${req.params.id}`,
      limit: '1',
    });
    const rows = await supabaseRequest(`/rest/v1/recommendations?${query}`, { token });
    if (!rows?.[0]) throw new HttpError(404, 'Recommendation not found.');
    const savedIds = await savedRecommendationIdsFor(currentUserId, token, [rows[0].id]);
    res.json({ recommendation: mapRecommendation({ ...rows[0], saved: savedIds.has(rows[0].id) }, currentUserId) });
  } catch (error) {
    next(error);
  }
});

app.post('/api/recommendations', async (req, res, next) => {
  try {
    const { token, user } = await authenticatedUser(req);
    const { song, explanation } = req.body || {};
    const provider = String(song?.provider || '');
    const providerId = String(song?.providerId || '');
    const validProviderId = provider === 'itunes' || provider === 'deezer'
      ? /^\d+$/.test(providerId)
      : provider === 'musicbrainz' && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(providerId);
    if (!validProviderId) {
      throw new HttpError(400, 'Select a song from the music search results.');
    }
    if (typeof explanation !== 'string' || explanation.trim().length < 8 || explanation.length > 1000) {
      throw new HttpError(400, 'Add a personal explanation between 8 and 1,000 characters.');
    }
    const verifiedSong = await lookupCatalogSong(provider, providerId);

    const songQuery = new URLSearchParams({
      select: 'id',
      provider: `eq.${verifiedSong.provider}`,
      provider_id: `eq.${verifiedSong.provider_id}`,
      limit: '1',
    });
    let catalogSong = (await supabaseRequest(`/rest/v1/songs?${songQuery}`, { token }))?.[0];
    if (!catalogSong) {
      try {
        const insertedSongs = await supabaseRequest('/rest/v1/songs', {
          method: 'POST',
          token,
          prefer: 'return=representation',
          body: {
            ...verifiedSong,
          },
        });
        catalogSong = insertedSongs?.[0];
      } catch (insertError) {
        if (insertError.status !== 409) throw insertError;
        catalogSong = (await supabaseRequest(`/rest/v1/songs?${songQuery}`, { token }))?.[0];
      }
    }
    if (!catalogSong?.id) throw new HttpError(500, 'The selected song could not be saved to the catalog.');

    const recommendations = await supabaseRequest('/rest/v1/recommendations', {
      method: 'POST',
      token,
      prefer: 'return=representation',
      body: { user_id: user.id, song_id: catalogSong.id, explanation: explanation.trim() },
    });
    if (!recommendations?.[0]) throw new HttpError(500, 'The recommendation could not be published.');
    res.status(201).json({ id: recommendations[0].id });
  } catch (error) {
    next(error);
  }
});

app.post('/api/recommendations/:id/like', async (req, res, next) => {
  try {
    const { token, user } = await authenticatedUser(req);
    validateUuid(req.params.id);
    await supabaseRequest('/rest/v1/likes?on_conflict=user_id,recommendation_id', {
      method: 'POST',
      token,
      prefer: 'resolution=ignore-duplicates,return=minimal',
      body: { user_id: user.id, recommendation_id: req.params.id },
    });
    res.status(204).end();
  } catch (error) {
    next(error);
  }
});

app.delete('/api/recommendations/:id/like', async (req, res, next) => {
  try {
    const { token, user } = await authenticatedUser(req);
    validateUuid(req.params.id);
    const query = new URLSearchParams({
      user_id: `eq.${user.id}`,
      recommendation_id: `eq.${req.params.id}`,
    });
    await supabaseRequest(`/rest/v1/likes?${query}`, { method: 'DELETE', token });
    res.status(204).end();
  } catch (error) {
    next(error);
  }
});

app.post('/api/recommendations/:id/save', async (req, res, next) => {
  try {
    const { token, user } = await authenticatedUser(req);
    validateUuid(req.params.id);
    const query = new URLSearchParams({ on_conflict: 'user_id,recommendation_id' });
    await supabaseRequest(`/rest/v1/saved_recommendations?${query}`, {
      method: 'POST',
      token,
      prefer: 'resolution=ignore-duplicates,return=minimal',
      body: { user_id: user.id, recommendation_id: req.params.id },
    });
    res.status(204).end();
  } catch (error) {
    next(error);
  }
});

app.delete('/api/recommendations/:id/save', async (req, res, next) => {
  try {
    const { token, user } = await authenticatedUser(req);
    validateUuid(req.params.id);
    const query = new URLSearchParams({
      user_id: `eq.${user.id}`,
      recommendation_id: `eq.${req.params.id}`,
    });
    await supabaseRequest(`/rest/v1/saved_recommendations?${query}`, { method: 'DELETE', token });
    res.status(204).end();
  } catch (error) {
    next(error);
  }
});

app.get('/api/saved-recommendations', async (req, res, next) => {
  try {
    const { token, user } = await authenticatedUser(req);
    const pageSize = 500;
    const savedRows = [];
    for (let offset = 0; ; offset += pageSize) {
      const savedQuery = new URLSearchParams({
        select: 'recommendation_id,created_at',
        user_id: `eq.${user.id}`,
        order: 'created_at.desc',
        limit: String(pageSize),
        offset: String(offset),
      });
      const page = await supabaseRequest(`/rest/v1/saved_recommendations?${savedQuery}`, { token });
      savedRows.push(...(page || []));
      if (!page || page.length < pageSize) break;
    }
    if (!savedRows?.length) return res.json({ recommendations: [] });
    const rowsById = new Map();
    for (let offset = 0; offset < savedRows.length; offset += 100) {
      const recommendationIds = savedRows.slice(offset, offset + 100).map((row) => row.recommendation_id);
      const recommendationsQuery = new URLSearchParams({
        select: recommendationSelect(),
        id: `in.(${recommendationIds.join(',')})`,
        limit: String(recommendationIds.length),
      });
      const rows = await supabaseRequest(`/rest/v1/recommendations?${recommendationsQuery}`, { token });
      for (const row of rows || []) rowsById.set(row.id, row);
    }
    const recommendations = savedRows
      .map((saved) => {
        const row = rowsById.get(saved.recommendation_id);
        return row ? { ...mapRecommendation({ ...row, saved: true }, user.id), savedAt: saved.created_at } : null;
      })
      .filter(Boolean);
    res.json({ recommendations });
  } catch (error) {
    next(error);
  }
});

app.get('/api/recommendations/:id/comments', async (req, res, next) => {
  try {
    validateUuid(req.params.id);
    const query = new URLSearchParams({
      select: 'id,content,created_at,profiles!comments_user_id_fkey(username,avatar_url)',
      recommendation_id: `eq.${req.params.id}`,
      order: 'created_at.asc',
    });
    const comments = await supabaseRequest(`/rest/v1/comments?${query}`, { token: bearerToken(req) });
    res.json({ comments: comments || [] });
  } catch (error) {
    next(error);
  }
});

app.post('/api/recommendations/:id/comments', async (req, res, next) => {
  try {
    const { token, user } = await authenticatedUser(req);
    validateUuid(req.params.id);
    const content = typeof req.body?.content === 'string' ? req.body.content.trim() : '';
    if (content.length < 1 || content.length > 500) throw new HttpError(400, 'Comments must be between 1 and 500 characters.');
    const rows = await supabaseRequest('/rest/v1/comments', {
      method: 'POST',
      token,
      prefer: 'return=representation',
      body: { user_id: user.id, recommendation_id: req.params.id, content },
    });
    res.status(201).json({ comment: rows?.[0] });
  } catch (error) {
    next(error);
  }
});

app.get('/api/follows/:username', async (req, res, next) => {
  try {
    const { user } = await authenticatedUser(req);
    const username = String(req.params.username || '');
    if (!/^[a-zA-Z0-9_]{3,24}$/.test(username)) throw new HttpError(400, 'Invalid username.');
    const target = await findProfileByUsername(username);
    if (target.id === user.id) return res.json({ following: false });
    const query = new URLSearchParams({
      select: 'follower_id',
      follower_id: `eq.${user.id}`,
      following_id: `eq.${target.id}`,
      limit: '1',
    });
    const rows = await supabaseRequest(`/rest/v1/follows?${query}`);
    res.json({ following: Boolean(rows?.length) });
  } catch (error) {
    next(error);
  }
});

app.post('/api/follows/:username', async (req, res, next) => {
  try {
    const { token, user } = await authenticatedUser(req);
    const username = String(req.params.username || '');
    if (!/^[a-zA-Z0-9_]{3,24}$/.test(username)) throw new HttpError(400, 'Invalid username.');
    const target = await findProfileByUsername(username);
    if (target.id === user.id) throw new HttpError(400, 'You cannot follow your own profile.');
    const query = new URLSearchParams({ on_conflict: 'follower_id,following_id' });
    await supabaseRequest(`/rest/v1/follows?${query}`, {
      method: 'POST',
      token,
      prefer: 'resolution=ignore-duplicates,return=minimal',
      body: { follower_id: user.id, following_id: target.id },
    });
    res.status(204).end();
  } catch (error) {
    next(error);
  }
});

app.delete('/api/follows/:username', async (req, res, next) => {
  try {
    const { token, user } = await authenticatedUser(req);
    const username = String(req.params.username || '');
    if (!/^[a-zA-Z0-9_]{3,24}$/.test(username)) throw new HttpError(400, 'Invalid username.');
    const target = await findProfileByUsername(username);
    const query = new URLSearchParams({
      follower_id: `eq.${user.id}`,
      following_id: `eq.${target.id}`,
    });
    await supabaseRequest(`/rest/v1/follows?${query}`, { method: 'DELETE', token });
    res.status(204).end();
  } catch (error) {
    next(error);
  }
});

app.get('/api/following', async (req, res, next) => {
  try {
    const { user } = await authenticatedUser(req);
    const followsQuery = new URLSearchParams({
      select: 'following_id,created_at',
      follower_id: `eq.${user.id}`,
      order: 'created_at.desc',
      limit: '500',
    });
    const follows = await supabaseRequest(`/rest/v1/follows?${followsQuery}`);
    if (!follows?.length) return res.json({ profiles: [] });
    const profilesQuery = new URLSearchParams({
      select: 'id,username,avatar_url,bio,created_at',
      id: `in.(${follows.map((follow) => follow.following_id).join(',')})`,
    });
    const profiles = await supabaseRequest(`/rest/v1/profiles?${profilesQuery}`);
    const profilesById = new Map((profiles || []).map((profile) => [profile.id, profile]));
    res.json({
      profiles: follows.map((follow) => profilesById.get(follow.following_id)).filter(Boolean),
    });
  } catch (error) {
    next(error);
  }
});

app.get('/api/following/recommendations', async (req, res, next) => {
  try {
    const { token, user } = await authenticatedUser(req);
    const followsQuery = new URLSearchParams({
      select: 'following_id',
      follower_id: `eq.${user.id}`,
      order: 'created_at.desc',
      limit: '500',
    });
    const follows = await supabaseRequest(`/rest/v1/follows?${followsQuery}`, { token });
    if (!follows?.length) return res.json({ recommendations: [] });
    const query = new URLSearchParams({
      select: recommendationSelect(),
      user_id: `in.(${follows.map((follow) => follow.following_id).join(',')})`,
      order: 'created_at.desc',
      limit: '30',
    });
    const rows = await supabaseRequest(`/rest/v1/recommendations?${query}`, { token });
    const savedIds = await savedRecommendationIdsFor(user.id, token, (rows || []).map((row) => row.id));
    res.json({
      recommendations: (rows || []).map((row) => mapRecommendation({ ...row, saved: savedIds.has(row.id) }, user.id)),
    });
  } catch (error) {
    next(error);
  }
});

app.get('/api/users/search', async (req, res, next) => {
  try {
    const username = String(req.query.q || '').trim();
    if (!/^[a-zA-Z0-9_]{2,24}$/.test(username)) {
      throw new HttpError(400, 'Search with 2–24 letters, numbers, or underscores.');
    }
    const query = new URLSearchParams({
      select: 'id,username,avatar_url,bio',
      username: `ilike.*${username}*`,
      order: 'username.asc',
      limit: '20',
    });
    const profiles = await supabaseRequest(`/rest/v1/profiles?${query}`);
    res.json({ profiles: profiles || [] });
  } catch (error) {
    next(error);
  }
});

app.get('/api/profiles/:username', async (req, res, next) => {
  try {
    const username = String(req.params.username || '');
    if (!/^[a-zA-Z0-9_]{3,24}$/.test(username)) throw new HttpError(400, 'Invalid username.');
    const target = await findProfileByUsername(username);
    const recommendationsQuery = new URLSearchParams({
      select: recommendationSelect(),
      user_id: `eq.${target.id}`,
      order: 'created_at.desc',
      limit: '30',
    });
    const followersQuery = new URLSearchParams({
      select: 'follower_id',
      following_id: `eq.${target.id}`,
    });
    const followingQuery = new URLSearchParams({
      select: 'following_id',
      follower_id: `eq.${target.id}`,
    });
    const [recommendations, followersCount, followingCount] = await Promise.all([
      supabaseRequest(`/rest/v1/recommendations?${recommendationsQuery}`),
      supabaseCount(`/rest/v1/follows?${followersQuery}`),
      supabaseCount(`/rest/v1/follows?${followingQuery}`),
    ]);
    res.json({
      profile: target,
      stats: { followersCount, followingCount },
      recommendations: (recommendations || []).map((row) => mapRecommendation(row, null)),
    });
  } catch (error) {
    next(error);
  }
});

app.get('/api/profiles/:username/connections', async (req, res, next) => {
  try {
    const username = String(req.params.username || '');
    if (!/^[a-zA-Z0-9_]{3,24}$/.test(username)) throw new HttpError(400, 'Invalid username.');
    const direction = String(req.query.direction || '');
    if (direction !== 'followers' && direction !== 'following') {
      throw new HttpError(400, 'Choose followers or following.');
    }
    const limit = Number(req.query.limit ?? 30);
    const offset = Number(req.query.offset ?? 0);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isInteger(offset) || offset < 0) {
      throw new HttpError(400, 'Invalid profile connection page.');
    }

    const target = await findProfileByUsername(username);
    const idColumn = direction === 'followers' ? 'follower_id' : 'following_id';
    const targetColumn = direction === 'followers' ? 'following_id' : 'follower_id';
    const followsQuery = new URLSearchParams({
      select: idColumn,
      [targetColumn]: `eq.${target.id}`,
      order: 'created_at.desc',
      limit: String(limit),
      offset: String(offset),
    });
    const follows = await supabaseRequest(`/rest/v1/follows?${followsQuery}`);
    const profileIds = (follows || []).map((follow) => follow[idColumn]);
    if (!profileIds.length) return res.json({ profiles: [], hasMore: false, nextOffset: offset });

    const profilesQuery = new URLSearchParams({
      select: 'id,username,avatar_url,bio,created_at',
      id: `in.(${profileIds.join(',')})`,
    });
    const profiles = await supabaseRequest(`/rest/v1/profiles?${profilesQuery}`);
    const profilesById = new Map((profiles || []).map((profile) => [profile.id, profile]));
    res.json({
      profiles: profileIds.map((id) => profilesById.get(id)).filter(Boolean),
      hasMore: follows.length === limit,
      nextOffset: offset + follows.length,
    });
  } catch (error) {
    next(error);
  }
});

app.put('/api/profile', async (req, res, next) => {
  try {
    const { token, user } = await authenticatedUser(req);
    const { username, bio, avatarUrl } = req.body || {};
    if (!/^[a-zA-Z0-9_]{3,24}$/.test(username || '')) throw new HttpError(400, 'Username must be 3–24 letters, numbers, or underscores.');
    if (typeof bio !== 'string' || bio.length > 160) throw new HttpError(400, 'Bio must be 160 characters or fewer.');
    if (avatarUrl && (typeof avatarUrl !== 'string' || !/^https:\/\//i.test(avatarUrl))) {
      throw new HttpError(400, 'Profile picture URL must use HTTPS.');
    }
    const rows = await supabaseRequest(`/rest/v1/profiles?id=eq.${encodeURIComponent(user.id)}`, {
      method: 'PATCH',
      token,
      prefer: 'return=representation',
      body: { username: username.toLowerCase(), bio: bio.trim(), avatar_url: avatarUrl || null, updated_at: new Date().toISOString() },
    });
    if (!rows?.[0]) throw new HttpError(500, 'Your profile could not be updated.');
    res.json({ profile: rows[0] });
  } catch (error) {
    next(error);
  }
});

if (isProduction) {
  app.use(express.static(path.join(root, 'dist')));
  app.use((req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/api/')) return next();
    res.sendFile(path.join(root, 'dist', 'index.html'));
  });
} else {
  const vite = await createViteServer({
    root,
    appType: 'custom',
    server: { middlewareMode: true },
  });
  app.use(vite.middlewares);
  app.use(async (req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/api/')) return next();
    try {
      const template = await vite.transformIndexHtml(req.originalUrl, await readFile(path.join(root, 'index.html'), 'utf8'));
      res.status(200).setHeader('content-type', 'text/html').end(template);
    } catch (error) {
      vite.ssrFixStacktrace(error);
      next(error);
    }
  });
}

app.use((error, _req, res, _next) => {
  if (error instanceof HttpError) {
    return res.status(error.status).json({ error: error.message });
  }
  console.error('Request failed:', error.message);
  return res.status(500).json({ error: 'Something went wrong. Please try again.' });
});

app.listen(port, '0.0.0.0', () => {
  console.log(`SoundCircle listening on http://localhost:${port}`);
});
