import 'dotenv/config';
import express from 'express';
import { randomInt } from 'node:crypto';
import { createServer as createViteServer } from 'vite';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAX_FAVORITE_GENRES, MUSIC_GENRES } from './music-genres.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const musicBrainzUserAgent = 'SoundCircle/0.1.0 (https://github.com/chi-264/SoundCircle)';
const libraryStatuses = new Set(['saved', 'want_to_listen', 'favorite']);
const collectionVisibilities = new Set(['private', 'public']);

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function validateUuid(value) {
  if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value)) {
    throw new HttpError(400, 'Invalid identifier.');
  }
}

export function parsePagination(query = {}, { defaultLimit = 20, maxLimit = 50 } = {}) {
  const limit = Number(query.limit ?? defaultLimit);
  const offset = Number(query.offset ?? 0);
  if (!Number.isInteger(limit) || limit < 1 || limit > maxLimit || !Number.isInteger(offset) || offset < 0) {
    throw new HttpError(400, 'Invalid pagination parameters.');
  }
  return { limit, offset };
}

export function chunkArray(items, size = 100) {
  const chunks = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
}

export function normalizedCatalogDate(value) {
  const match = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(String(value || '').slice(0, 10));
  if (!match) return null;
  return `${match[1]}-${match[2] || '01'}-${match[3] || '01'}`;
}

export function musicBrainzArtistName(credits) {
  return (credits || [])
    .map((credit) => {
      if (typeof credit === 'string') return credit;
      return `${credit.name || credit.artist?.name || ''}${credit.joinphrase || ''}`;
    })
    .join('')
    .trim();
}

export function normalizeCatalogText(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^\p{Letter}\p{Number}]+/gu, ' ')
    .trim();
}

export function mergeCatalogSongs(providerResults) {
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

function recommendationSelect({ includeInteractionDates = false } = {}) {
  const likes = includeInteractionDates ? 'likes(user_id,created_at)' : 'likes(user_id)';
  const comments = includeInteractionDates ? 'comments(id,created_at)' : 'comments(id)';
  return `id,user_id,song_id,explanation,created_at,profiles!recommendations_user_id_fkey(username,avatar_url),songs(id,title,artist,album,release_date,artwork_url,genre),${likes},${comments}`;
}

function mapRecommendation(row, currentUserId) {
  const likes = row.likes || [];
  const comments = row.comments || [];
  return {
    id: row.id,
    userId: row.user_id,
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

function libraryStatus(value, { required = false } = {}) {
  if (value === undefined && !required) return '';
  if (typeof value !== 'string' || !libraryStatuses.has(value)) {
    throw new HttpError(400, 'Choose a supported music library status.');
  }
  return value;
}

function mapLibraryEntry(row) {
  const { songs, ...entry } = row;
  return { ...entry, song: songs };
}

function genreTokens(genre) {
  const tokens = normalizeCatalogText(genre).split(' ').filter(Boolean);
  return tokens[0] === 'world' ? ['world'] : tokens;
}

function matchesFavoriteGenre(songGenre, favoriteGenres) {
  const songTokens = new Set(genreTokens(songGenre));
  return favoriteGenres.some((favorite) => {
    const preferenceTokens = genreTokens(favorite);
    return preferenceTokens.length > 0 && preferenceTokens.every((token) => songTokens.has(token));
  });
}

export function rankForYouRecommendations(rows, {
  userId,
  followedUserIds = [],
  likedArtists = [],
  savedArtists = [],
  favoriteGenres = [],
} = {}) {
  const followedUsers = new Set(followedUserIds);
  const likedArtistNames = new Set(likedArtists.map(normalizeCatalogText).filter(Boolean));
  const savedArtistNames = new Set(savedArtists.map(normalizeCatalogText).filter(Boolean));
  const ranked = (rows || [])
    .filter((row) => row.user_id !== userId)
    .map((row) => {
      const artist = normalizeCatalogText(row.songs?.artist);
      const engagement = (row.likes || []).length + (row.comments || []).length;
      const score = (followedUsers.has(row.user_id) ? 15 : 0)
        + (artist && likedArtistNames.has(artist) ? 35 : 0)
        + (artist && savedArtistNames.has(artist) ? 20 : 0)
        + (matchesFavoriteGenre(row.songs?.genre, favoriteGenres) ? 30 : 0)
        + (engagement >= 5 ? 10 : 0);
      return { row, artist, score };
    })
    .sort((left, right) => (
      right.score - left.score
      || Date.parse(right.row.created_at || '') - Date.parse(left.row.created_at || '')
    ));

  const recommendations = [];
  while (ranked.length) {
    const top = ranked[0];
    const previousArtist = recommendations.length
      ? normalizeCatalogText(recommendations[recommendations.length - 1].songs?.artist)
      : '';
    const diverseIndex = recommendations.length
      ? ranked.findIndex((candidate) => (
        (!previousArtist || !candidate.artist || candidate.artist !== previousArtist)
        && candidate.score >= top.score - 10
      ))
      : -1;
    recommendations.push(ranked.splice(diverseIndex > -1 ? diverseIndex : 0, 1)[0].row);
  }
  return recommendations;
}

export function rankDiscoveryRecommendations(rows, { sort = 'trending', now = Date.now() } = {}) {
  const weekAgo = now - 7 * 24 * 60 * 60 * 1000;
  const ranked = (rows || []).map((row) => {
    const recentLikes = (row.likes || []).filter((like) => Date.parse(like.created_at || '') >= weekAgo).length;
    const recentComments = (row.comments || []).filter((comment) => Date.parse(comment.created_at || '') >= weekAgo).length;
    return { row, recentEngagement: recentLikes + recentComments };
  });
  ranked.sort((left, right) => (
    (sort === 'underrated'
      ? left.recentEngagement - right.recentEngagement
      : right.recentEngagement - left.recentEngagement)
    || Date.parse(right.row.created_at || '') - Date.parse(left.row.created_at || '')
  ));
  return ranked.map(({ row }) => row);
}

function parseGenreFilter(value) {
  const genre = String(value || '').trim();
  if (genre && !MUSIC_GENRES.includes(genre)) {
    throw new HttpError(400, 'Choose a genre from the available list.');
  }
  return genre;
}

function bearerToken(req) {
  const header = req.get('authorization') || '';
  return header.startsWith('Bearer ') ? header.slice(7) : '';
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

export async function createApp({
  supabaseUrl = process.env.SUPABASE_URL?.replace(/\/+$/, ''),
  supabaseKey = process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_PUBLISHABLE_KEY,
  isProduction = process.env.NODE_ENV === 'production',
  serveFrontend = true,
  fetchFn = globalThis.fetch,
  musicBrainzMinIntervalMs = 1050,
} = {}) {
  const app = express();
  const normalizedSupabaseUrl = supabaseUrl?.replace(/\/+$/, '');
  const supabaseConfigured = Boolean(normalizedSupabaseUrl && supabaseKey);
  let musicBrainzQueue = Promise.resolve();
  let lastMusicBrainzRequestAt = 0;

  app.disable('x-powered-by');
  app.use(express.json({ limit: '32kb' }));

  function requireSupabase() {
    if (!supabaseConfigured) {
      throw new HttpError(503, 'Supabase is not configured. Add SUPABASE_URL and SUPABASE_ANON_KEY to .env.');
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

    const response = await fetchFn(`${normalizedSupabaseUrl}${resource}`, {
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

  async function supabaseCount(resource, { token, errorMessage = 'Could not determine profile connection counts.' } = {}) {
    requireSupabase();
    const response = await fetchFn(`${normalizedSupabaseUrl}${resource}`, {
      headers: {
        apikey: supabaseKey,
        authorization: `Bearer ${token || supabaseKey}`,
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
    if (!match || match[1] === '*') throw new HttpError(502, errorMessage);
    return Number(match[1]);
  }

  async function authRequest(resource, { method = 'GET', token, body } = {}) {
    requireSupabase();
    const headers = { apikey: supabaseKey, accept: 'application/json' };
    if (token) headers.authorization = `Bearer ${token}`;
    if (body !== undefined) headers['content-type'] = 'application/json';

    const response = await fetchFn(`${normalizedSupabaseUrl}/auth/v1/${resource}`, {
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

  async function optionalAuthenticatedUser(req) {
    const token = bearerToken(req);
    if (!token) return { token: '', user: null };
    try {
      const user = await authRequest('user', { token });
      return { token, user };
    } catch (error) {
      if (error instanceof HttpError && (error.status === 401 || error.status === 403)) {
        return { token: '', user: null };
      }
      throw error;
    }
  }

  async function profileFor(user, token) {
    const query = new URLSearchParams({ select: 'id,username,avatar_url,bio,favorite_genres,created_at', id: `eq.${user.id}`, limit: '1' });
    const rows = await supabaseRequest(`/rest/v1/profiles?${query}`, { token });
    if (rows?.[0]) return rows[0];

    const preferredUsername = user.user_metadata?.username;
    const username = typeof preferredUsername === 'string' && /^[a-zA-Z0-9_]{3,24}$/.test(preferredUsername)
      ? preferredUsername.toLowerCase()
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

  async function lookupProfileByUsername(username) {
    const escaped = username.replaceAll('\\', '\\\\').replaceAll('_', '\\_').replaceAll('%', '\\%');
    const query = new URLSearchParams({
      select: 'id,username,avatar_url,bio,favorite_genres,created_at',
      username: `ilike.${escaped}`,
      limit: '5',
    });
    const rows = await supabaseRequest(`/rest/v1/profiles?${query}`);
    return (rows || []).find((row) => row.username.toLowerCase() === username.toLowerCase()) || null;
  }

  async function findProfileByUsername(username) {
    const profile = await lookupProfileByUsername(username);
    if (!profile) throw new HttpError(404, 'Profile not found.');
    return profile;
  }

  async function songIdForRecommendation(id, token) {
    const query = new URLSearchParams({ select: 'song_id', id: `eq.${id}`, limit: '1' });
    const rows = await supabaseRequest(`/rest/v1/recommendations?${query}`, { token });
    if (!rows?.[0]) throw new HttpError(404, 'Recommendation not found.');
    return rows[0].song_id;
  }

  async function savedSongIdsFor(userId, token, songIds) {
    if (!userId || !songIds.length) return new Set();
    const saved = new Set();
    for (const batch of chunkArray(songIds, 100)) {
      const query = new URLSearchParams({
        select: 'song_id',
        user_id: `eq.${userId}`,
        song_id: `in.(${batch.join(',')})`,
        status: 'eq.saved',
        limit: String(batch.length),
      });
      const rows = await supabaseRequest(`/rest/v1/saved_music?${query}`, { token });
      for (const row of rows || []) saved.add(row.song_id);
    }
    return saved;
  }

  async function hydrateRecommendations(rows, currentUserId, token) {
    const list = rows || [];
    const savedSongIds = await savedSongIdsFor(currentUserId, token, list.map((row) => row.songs?.id).filter(Boolean));
    return list.map((row) => mapRecommendation({ ...row, saved: savedSongIds.has(row.songs?.id) }, currentUserId));
  }

  async function catalogJson(url, provider, headers = {}, timeoutMs = 6000) {
    let response;
    try {
      response = await fetchFn(url, {
        headers: { accept: 'application/json', ...headers },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new HttpError(502, `${provider} is temporarily unavailable.`);
    }
    const data = await readResponse(response);
    if (!response.ok || data?.error) throw new HttpError(502, `${provider} is temporarily unavailable.`);
    return data;
  }

  function musicBrainzJson(url, timeoutMs = 6000) {
    // MusicBrainz limits requests by source IP, so serialize them to about one per second.
    const request = musicBrainzQueue.then(async () => {
      const delay = Math.max(0, musicBrainzMinIntervalMs - (Date.now() - lastMusicBrainzRequestAt));
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      lastMusicBrainzRequestAt = Date.now();
      return catalogJson(url, 'MusicBrainz', { 'User-Agent': musicBrainzUserAgent }, timeoutMs);
    });
    musicBrainzQueue = request.then(() => undefined, () => undefined);
    return request;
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
    const data = await musicBrainzJson(`https://musicbrainz.org/ws/2/recording/?${query}`, 4500);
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
      release_date: normalizedCatalogDate(track.releaseDate),
      artwork_url: track.artworkUrl100 ? track.artworkUrl100.replace('100x100bb', '300x300bb') : null,
      genre: track.primaryGenreName || null,
    };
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
      genre: null,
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
      genre: null,
    };
  }

  async function lookupCatalogSong(provider, providerId) {
    if (provider === 'itunes') return lookupItunesSong(providerId);
    if (provider === 'deezer') return lookupDeezerSong(providerId);
    if (provider === 'musicbrainz') return lookupMusicBrainzSong(providerId);
    throw new HttpError(400, 'Select a song from the search results.');
  }

  async function fetchRecommendationById(id, currentUserId, token) {
    const query = new URLSearchParams({
      select: recommendationSelect(),
      id: `eq.${id}`,
      limit: '1',
    });
    const rows = await supabaseRequest(`/rest/v1/recommendations?${query}`, { token });
    if (!rows?.[0]) return null;
    const [hydrated] = await hydrateRecommendations(rows, currentUserId, token);
    return hydrated;
  }

  app.get('/api/config', (_req, res) => {
    res.json({
      supabaseConfigured,
      ...(supabaseConfigured ? { supabaseUrl: normalizedSupabaseUrl, supabaseAnonKey: supabaseKey } : {}),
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

      const existingProfile = await lookupProfileByUsername(username);
      if (existingProfile) {
        throw new HttpError(409, 'That username is already taken. Choose another one.');
      }

      const normalizedUsername = username.toLowerCase();
      const data = await authRequest('signup', { method: 'POST', body: { email, password, data: { username: normalizedUsername } } });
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

  app.post('/api/auth/refresh', async (req, res, next) => {
    try {
      const refreshToken = req.body?.refreshToken || req.body?.refresh_token;
      if (typeof refreshToken !== 'string' || !refreshToken) {
        throw new HttpError(400, 'Refresh token is required.');
      }
      const data = await authRequest('token?grant_type=refresh_token', {
        method: 'POST',
        body: { refresh_token: refreshToken },
      });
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

  app.get('/api/discover', async (req, res, next) => {
    try {
      const { limit, offset } = parsePagination(req.query, { defaultLimit: 20, maxLimit: 50 });
      const sort = String(req.query.sort || 'trending');
      if (!['latest', 'trending', 'underrated'].includes(sort)) {
        throw new HttpError(400, 'Choose a supported discovery feed.');
      }
      const genre = parseGenreFilter(req.query.genre);
      const { token, user } = await optionalAuthenticatedUser(req);
      const query = new URLSearchParams({
        select: recommendationSelect({ includeInteractionDates: sort !== 'latest' }),
        order: 'created_at.desc',
        limit: '500',
      });
      const rows = await supabaseRequest(`/rest/v1/recommendations?${query}`, { token });
      const candidates = (rows || []).filter((row) => (
        !genre || matchesFavoriteGenre(row.songs?.genre, [genre])
      ));
      const ranked = sort === 'latest'
        ? candidates
        : rankDiscoveryRecommendations(candidates, { sort });
      const pageRows = ranked.slice(offset, offset + limit);
      const recommendations = await hydrateRecommendations(pageRows, user?.id || null, token);
      res.json({
        recommendations,
        hasMore: ranked.length > offset + pageRows.length,
        nextOffset: offset + pageRows.length,
      });
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/discover/random', async (req, res, next) => {
    try {
      const genre = parseGenreFilter(req.query.genre);
      const { token, user } = await optionalAuthenticatedUser(req);
      const query = new URLSearchParams({
        select: recommendationSelect(),
        order: 'created_at.desc',
        limit: '500',
      });
      const rows = await supabaseRequest(`/rest/v1/recommendations?${query}`, { token });
      const candidates = (rows || []).filter((row) => (
        !genre || matchesFavoriteGenre(row.songs?.genre, [genre])
      ));
      if (!candidates.length) {
        res.json({ recommendation: null });
        return;
      }
      const recommendation = (await hydrateRecommendations(
        [candidates[randomInt(candidates.length)]],
        user?.id || null,
        token,
      ))[0];
      res.json({ recommendation });
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/recommendations', async (req, res, next) => {
    try {
      const { limit, offset } = parsePagination(req.query, { defaultLimit: 20, maxLimit: 50 });
      const { token, user } = await optionalAuthenticatedUser(req);
      const query = new URLSearchParams({
        select: recommendationSelect(),
        order: 'created_at.desc',
        limit: String(limit + 1),
        offset: String(offset),
      });
      const rows = await supabaseRequest(`/rest/v1/recommendations?${query}`, { token });
      const list = rows || [];
      const hasMore = list.length > limit;
      const pageRows = list.slice(0, limit);
      const recommendations = await hydrateRecommendations(pageRows, user?.id || null, token);
      res.json({ recommendations, hasMore, nextOffset: offset + pageRows.length });
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/recommendations/for-you', async (req, res, next) => {
    try {
      const { limit, offset } = parsePagination(req.query, { defaultLimit: 20, maxLimit: 50 });
      const { token, user } = await authenticatedUser(req);
      const currentProfile = await profileFor(user, token);
      const userQuery = (table, select, limit, filters = {}) => {
        const query = new URLSearchParams({
          select,
          user_id: `eq.${user.id}`,
          order: 'created_at.desc',
          limit: String(limit),
          ...filters,
        });
        return supabaseRequest(`/rest/v1/${table}?${query}`, { token });
      };
      const [likedRows, savedRows, followingRows] = await Promise.all([
        userQuery('likes', 'recommendation_id', 100),
        userQuery('saved_music', 'song_id', 100, { status: 'eq.saved' }),
        (async () => {
          const query = new URLSearchParams({
            select: 'following_id',
            follower_id: `eq.${user.id}`,
            limit: '1000',
          });
          return supabaseRequest(`/rest/v1/follows?${query}`, { token });
        })(),
      ]);
      const likedIds = (likedRows || []).map((row) => row.recommendation_id);
      const savedSongIds = (savedRows || []).map((row) => row.song_id);
      const fetchAffinityRows = async (table, select, ids) => {
        const batches = await Promise.all(chunkArray(ids, 100).map((batch) => {
          const query = new URLSearchParams({
            select,
            id: `in.(${batch.join(',')})`,
            limit: String(batch.length),
          });
          return supabaseRequest(`/rest/v1/${table}?${query}`, { token });
        }));
        return batches.flatMap((rows) => rows || []);
      };
      const [likedArtistRows, savedArtistRows] = await Promise.all([
        fetchAffinityRows('recommendations', 'songs(artist)', likedIds),
        fetchAffinityRows('songs', 'artist', savedSongIds),
      ]);
      const likedArtists = likedArtistRows.map((row) => row.songs?.artist).filter(Boolean);
      const savedArtists = savedArtistRows.map((row) => row.artist).filter(Boolean);
      const candidateQuery = new URLSearchParams({
        select: recommendationSelect(),
        order: 'created_at.desc',
        limit: '500',
      });
      const candidates = await supabaseRequest(`/rest/v1/recommendations?${candidateQuery}`, { token });
      const ranked = rankForYouRecommendations(candidates, {
        userId: user.id,
        followedUserIds: (followingRows || []).map((row) => row.following_id),
        likedArtists,
        savedArtists,
        favoriteGenres: currentProfile.favorite_genres || [],
      });
      const pageRows = ranked.slice(offset, offset + limit);
      const recommendations = await hydrateRecommendations(pageRows, user.id, token);
      res.json({
        recommendations,
        hasMore: ranked.length > offset + pageRows.length,
        nextOffset: offset + pageRows.length,
      });
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/recommendations/:id', async (req, res, next) => {
    try {
      validateUuid(req.params.id);
      const { token, user } = await optionalAuthenticatedUser(req);
      const recommendation = await fetchRecommendationById(req.params.id, user?.id || null, token);
      if (!recommendation) throw new HttpError(404, 'Recommendation not found.');
      res.json({ recommendation });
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
            body: { ...verifiedSong },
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

  app.put('/api/recommendations/:id', async (req, res, next) => {
    try {
      const { token, user } = await authenticatedUser(req);
      validateUuid(req.params.id);
      const explanation = typeof req.body?.explanation === 'string' ? req.body.explanation.trim() : '';
      if (explanation.length < 8 || explanation.length > 1000) {
        throw new HttpError(400, 'Add a personal explanation between 8 and 1,000 characters.');
      }
      const query = new URLSearchParams({
        id: `eq.${req.params.id}`,
        user_id: `eq.${user.id}`,
      });
      const updated = await supabaseRequest(`/rest/v1/recommendations?${query}`, {
        method: 'PATCH',
        token,
        prefer: 'return=representation',
        body: { explanation },
      });
      if (!updated?.[0]) throw new HttpError(404, 'Recommendation not found.');
      const recommendation = await fetchRecommendationById(req.params.id, user.id, token);
      res.json({ recommendation });
    } catch (error) {
      next(error);
    }
  });

  app.delete('/api/recommendations/:id', async (req, res, next) => {
    try {
      const { token, user } = await authenticatedUser(req);
      validateUuid(req.params.id);
      const query = new URLSearchParams({
        id: `eq.${req.params.id}`,
        user_id: `eq.${user.id}`,
      });
      const deleted = await supabaseRequest(`/rest/v1/recommendations?${query}`, {
        method: 'DELETE',
        token,
        prefer: 'return=representation',
      });
      if (!deleted?.[0]) throw new HttpError(404, 'Recommendation not found.');
      res.status(204).end();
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

  app.get('/api/library', async (req, res, next) => {
    try {
      const { token, user } = await authenticatedUser(req);
      const { limit, offset } = parsePagination(req.query, { defaultLimit: 20, maxLimit: 50 });
      const status = req.query.status === undefined ? '' : libraryStatus(req.query.status, { required: true });
      let songId = '';
      if (req.query.recommendationId !== undefined) {
        const recommendationId = String(req.query.recommendationId);
        validateUuid(recommendationId);
        songId = await songIdForRecommendation(recommendationId, token);
      }
      const query = new URLSearchParams({
        select: 'id,song_id,status,created_at,songs(id,title,artist,album,release_date,artwork_url,genre)',
        user_id: `eq.${user.id}`,
        order: 'created_at.desc',
        limit: String(limit + 1),
        offset: String(offset),
      });
      if (status) query.set('status', `eq.${status}`);
      if (songId) query.set('song_id', `eq.${songId}`);
      const rows = await supabaseRequest(`/rest/v1/saved_music?${query}`, { token });
      const list = rows || [];
      const pageRows = list.slice(0, limit);
      res.json({
        items: pageRows.map(mapLibraryEntry),
        hasMore: list.length > limit,
        nextOffset: offset + pageRows.length,
      });
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/library', async (req, res, next) => {
    try {
      const { token, user } = await authenticatedUser(req);
      const status = libraryStatus(req.body?.status, { required: true });
      const recommendationId = req.body?.recommendationId ? String(req.body.recommendationId) : '';
      const songId = req.body?.songId ? String(req.body.songId) : '';
      if (Boolean(recommendationId) === Boolean(songId)) {
        throw new HttpError(400, 'Provide exactly one recommendationId or songId.');
      }
      let resolvedSongId = songId;
      if (recommendationId) {
        validateUuid(recommendationId);
        resolvedSongId = await songIdForRecommendation(recommendationId, token);
      } else {
        validateUuid(songId);
        const songQuery = new URLSearchParams({ select: 'id', id: `eq.${songId}`, limit: '1' });
        const songs = await supabaseRequest(`/rest/v1/songs?${songQuery}`, { token });
        if (!songs?.[0]) throw new HttpError(404, 'Song not found.');
      }
      const query = new URLSearchParams({ on_conflict: 'user_id,song_id,status' });
      let rows = await supabaseRequest(`/rest/v1/saved_music?${query}`, {
        method: 'POST',
        token,
        prefer: 'resolution=ignore-duplicates,return=representation',
        body: { user_id: user.id, song_id: resolvedSongId, status },
      });
      if (!rows?.[0]) {
        const lookup = new URLSearchParams({
          select: 'id,song_id,status,created_at,songs(id,title,artist,album,release_date,artwork_url,genre)',
          user_id: `eq.${user.id}`,
          song_id: `eq.${resolvedSongId}`,
          status: `eq.${status}`,
          limit: '1',
        });
        rows = await supabaseRequest(`/rest/v1/saved_music?${lookup}`, { token });
      }
      if (!rows?.[0]) throw new HttpError(500, 'Could not add this song to your library.');
      let entry;
      if (rows[0].songs) {
        entry = mapLibraryEntry(rows[0]);
      } else {
        const songQuery = new URLSearchParams({
          select: 'id,title,artist,album,release_date,artwork_url,genre',
          id: `eq.${resolvedSongId}`,
          limit: '1',
        });
        const songs = await supabaseRequest(`/rest/v1/songs?${songQuery}`, { token });
        if (!songs?.[0]) throw new HttpError(404, 'Song not found.');
        entry = { ...rows[0], song: songs[0] };
      }
      res.status(201).json({ item: entry });
    } catch (error) {
      next(error);
    }
  });

  app.delete('/api/library/:id', async (req, res, next) => {
    try {
      const { token, user } = await authenticatedUser(req);
      validateUuid(req.params.id);
      const query = new URLSearchParams({
        id: `eq.${req.params.id}`,
        user_id: `eq.${user.id}`,
      });
      const rows = await supabaseRequest(`/rest/v1/saved_music?${query}`, {
        method: 'DELETE',
        token,
        prefer: 'return=representation',
      });
      if (!rows?.length) throw new HttpError(404, 'Library entry not found.');
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/recommendations/:id/save', async (req, res, next) => {
    try {
      const { token, user } = await authenticatedUser(req);
      validateUuid(req.params.id);
      const songId = await songIdForRecommendation(req.params.id, token);
      const query = new URLSearchParams({ on_conflict: 'user_id,song_id,status' });
      await supabaseRequest(`/rest/v1/saved_music?${query}`, {
        method: 'POST',
        token,
        prefer: 'resolution=ignore-duplicates,return=minimal',
        body: { user_id: user.id, song_id: songId, status: 'saved' },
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
      const songId = await songIdForRecommendation(req.params.id, token);
      const query = new URLSearchParams({
        user_id: `eq.${user.id}`,
        song_id: `eq.${songId}`,
        status: 'eq.saved',
      });
      await supabaseRequest(`/rest/v1/saved_music?${query}`, { method: 'DELETE', token });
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
          select: 'song_id,created_at',
          user_id: `eq.${user.id}`,
          status: 'eq.saved',
          order: 'created_at.desc',
          limit: String(pageSize),
          offset: String(offset),
        });

        const page = await supabaseRequest(`/rest/v1/saved_music?${savedQuery}`, { token });
        savedRows.push(...(page || []));
        if (!page || page.length < pageSize) break;
      }
      if (!savedRows?.length) return res.json({ recommendations: [] });
      const rowsBySongId = new Map();
      for (const batch of chunkArray(savedRows, 100)) {
        const songIds = batch.map((row) => row.song_id);
        const recommendationsQuery = new URLSearchParams({
          select: recommendationSelect(),
          song_id: `in.(${songIds.join(',')})`,
          order: 'created_at.desc',
          limit: '1000',
        });
        const rows = await supabaseRequest(`/rest/v1/recommendations?${recommendationsQuery}`, { token });
        for (const row of rows || []) {
          if (!rowsBySongId.has(row.song_id)) rowsBySongId.set(row.song_id, row);
        }
      }
      const recommendations = savedRows
        .map((saved) => {
          const row = rowsBySongId.get(saved.song_id);
          return row ? { ...mapRecommendation({ ...row, saved: true }, user.id), savedAt: saved.created_at } : null;
        })
        .filter(Boolean);
      res.json({ recommendations });
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/notifications', async (req, res, next) => {
    try {
      const { token, user } = await authenticatedUser(req);
      const { limit, offset } = parsePagination(req.query, { defaultLimit: 20, maxLimit: 50 });
      const query = new URLSearchParams({
        select: 'id,type,created_at,read_at,actor:profiles!notifications_actor_id_fkey(username,avatar_url),recommendation:recommendations!notifications_recommendation_id_fkey(id,songs(title,artist)),comment:comments!notifications_comment_id_fkey(id,content)',
        recipient_id: `eq.${user.id}`,
        order: 'created_at.desc',
        limit: String(limit + 1),
        offset: String(offset),
      });
      const unreadQuery = new URLSearchParams({
        select: 'id',
        recipient_id: `eq.${user.id}`,
        read_at: 'is.null',
      });
      const [rows, unreadCount] = await Promise.all([
        supabaseRequest(`/rest/v1/notifications?${query}`, { token }),
        supabaseCount(`/rest/v1/notifications?${unreadQuery}`, {
          token,
          errorMessage: 'Could not determine unread notification count.',
        }),
      ]);
      const list = rows || [];
      const notifications = list.slice(0, limit);
      res.json({
        notifications,
        unreadCount,
        hasMore: list.length > limit,
        nextOffset: offset + notifications.length,
      });
    } catch (error) {
      next(error);
    }
  });

  app.patch('/api/notifications/read-all', async (req, res, next) => {
    try {
      const { token, user } = await authenticatedUser(req);
      const query = new URLSearchParams({
        recipient_id: `eq.${user.id}`,
        read_at: 'is.null',
      });
      await supabaseRequest(`/rest/v1/notifications?${query}`, {
        method: 'PATCH',
        token,
        prefer: 'return=minimal',
        body: { read_at: new Date().toISOString() },
      });
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  app.patch('/api/notifications/:id/read', async (req, res, next) => {
    try {
      const { token, user } = await authenticatedUser(req);
      validateUuid(req.params.id);
      const query = new URLSearchParams({
        id: `eq.${req.params.id}`,
        recipient_id: `eq.${user.id}`,
        read_at: 'is.null',
      });
      await supabaseRequest(`/rest/v1/notifications?${query}`, {
        method: 'PATCH',
        token,
        prefer: 'return=minimal',
        body: { read_at: new Date().toISOString() },
      });
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/collections', async (req, res, next) => {
    try {
      const { token, user } = await authenticatedUser(req);
      const query = new URLSearchParams({
        select: 'id,name,description,visibility,created_at,updated_at',
        user_id: `eq.${user.id}`,
        order: 'created_at.desc',
        limit: '1000',
      });
      const collections = await supabaseRequest(`/rest/v1/collections?${query}`, { token });
      res.json({ collections: collections || [] });
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/collections', async (req, res, next) => {
    try {
      const { token, user } = await authenticatedUser(req);
      const { name, description = '', visibility = 'private' } = req.body || {};
      if (typeof name !== 'string' || name.trim().length < 1 || name.trim().length > 60) {
        throw new HttpError(400, 'Collection name must be 1–60 characters.');
      }
      if (typeof description !== 'string' || description.trim().length > 300) {
        throw new HttpError(400, 'Collection description must be 300 characters or fewer.');
      }
      if (typeof visibility !== 'string' || !collectionVisibilities.has(visibility)) {
        throw new HttpError(400, 'Collection visibility must be public or private.');
      }
      const rows = await supabaseRequest('/rest/v1/collections', {
        method: 'POST',
        token,
        prefer: 'return=representation',
        body: {
          user_id: user.id,
          name: name.trim(),
          description: description.trim(),
          visibility,
        },
      });
      if (!rows?.[0]) throw new HttpError(500, 'Could not create the collection.');
      res.status(201).json({ collection: rows[0] });
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/collections/:id', async (req, res, next) => {
    try {
      validateUuid(req.params.id);
      const { token } = await optionalAuthenticatedUser(req);
      const { limit, offset } = parsePagination(req.query, { defaultLimit: 50, maxLimit: 100 });
      const collectionQuery = new URLSearchParams({
        select: 'id,user_id,name,description,visibility,created_at,updated_at,profiles!collections_user_id_fkey(username,avatar_url)',
        id: `eq.${req.params.id}`,
        limit: '1',
      });
      const collections = await supabaseRequest(`/rest/v1/collections?${collectionQuery}`, { token });
      if (!collections?.[0]) throw new HttpError(404, 'Collection not found.');
      const itemsQuery = new URLSearchParams({
        select: 'id,song_id,added_at,songs(id,title,artist,album,release_date,artwork_url,genre)',
        collection_id: `eq.${req.params.id}`,
        order: 'added_at.desc',
        limit: String(limit + 1),
        offset: String(offset),
      });
      const items = await supabaseRequest(`/rest/v1/collection_items?${itemsQuery}`, { token });
      const list = items || [];
      const pageItems = list.slice(0, limit).map(({ songs, ...item }) => ({ ...item, song: songs }));
      res.json({
        collection: collections[0],
        items: pageItems,
        hasMore: list.length > limit,
        nextOffset: offset + pageItems.length,
      });
    } catch (error) {
      next(error);
    }
  });

  app.put('/api/collections/:id', async (req, res, next) => {
    try {
      const { token, user } = await authenticatedUser(req);
      validateUuid(req.params.id);
      const body = req.body || {};
      const updates = {};
      if (Object.hasOwn(body, 'name')) {
        if (typeof body.name !== 'string' || body.name.trim().length < 1 || body.name.trim().length > 60) {
          throw new HttpError(400, 'Collection name must be 1–60 characters.');
        }
        updates.name = body.name.trim();
      }
      if (Object.hasOwn(body, 'description')) {
        if (typeof body.description !== 'string' || body.description.trim().length > 300) {
          throw new HttpError(400, 'Collection description must be 300 characters or fewer.');
        }
        updates.description = body.description.trim();
      }
      if (Object.hasOwn(body, 'visibility')) {
        if (typeof body.visibility !== 'string' || !collectionVisibilities.has(body.visibility)) {
          throw new HttpError(400, 'Collection visibility must be public or private.');
        }
        updates.visibility = body.visibility;
      }
      if (!Object.keys(updates).length) throw new HttpError(400, 'Provide a collection field to update.');
      const query = new URLSearchParams({ id: `eq.${req.params.id}`, user_id: `eq.${user.id}` });
      const rows = await supabaseRequest(`/rest/v1/collections?${query}`, {
        method: 'PATCH',
        token,
        prefer: 'return=representation',
        body: updates,
      });
      if (!rows?.[0]) throw new HttpError(404, 'Collection not found.');
      res.json({ collection: rows[0] });
    } catch (error) {
      next(error);
    }
  });

  app.delete('/api/collections/:id', async (req, res, next) => {
    try {
      const { token, user } = await authenticatedUser(req);
      validateUuid(req.params.id);
      const query = new URLSearchParams({ id: `eq.${req.params.id}`, user_id: `eq.${user.id}` });
      const rows = await supabaseRequest(`/rest/v1/collections?${query}`, {
        method: 'DELETE',
        token,
        prefer: 'return=representation',
      });
      if (!rows?.length) throw new HttpError(404, 'Collection not found.');
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/collections/:id/items', async (req, res, next) => {
    try {
      const { token, user } = await authenticatedUser(req);
      validateUuid(req.params.id);
      const songId = String(req.body?.songId || '');
      validateUuid(songId);
      const collectionQuery = new URLSearchParams({
        select: 'id',
        id: `eq.${req.params.id}`,
        user_id: `eq.${user.id}`,
        limit: '1',
      });
      const collections = await supabaseRequest(`/rest/v1/collections?${collectionQuery}`, { token });
      if (!collections?.[0]) throw new HttpError(404, 'Collection not found.');
      const songQuery = new URLSearchParams({ select: 'id', id: `eq.${songId}`, limit: '1' });
      const songs = await supabaseRequest(`/rest/v1/songs?${songQuery}`, { token });
      if (!songs?.[0]) throw new HttpError(404, 'Song not found.');
      const conflict = new URLSearchParams({ on_conflict: 'collection_id,song_id' });
      const rows = await supabaseRequest(`/rest/v1/collection_items?${conflict}`, {
        method: 'POST',
        token,
        prefer: 'resolution=ignore-duplicates,return=representation',
        body: { collection_id: req.params.id, song_id: songId },
      });
      if (!rows?.length) {
        res.status(204).end();
        return;
      }
      res.status(201).json({ item: rows[0] });
    } catch (error) {
      next(error);
    }
  });

  app.delete('/api/collections/:id/items/:itemId', async (req, res, next) => {
    try {
      const { token } = await authenticatedUser(req);
      validateUuid(req.params.id);
      validateUuid(req.params.itemId);
      const query = new URLSearchParams({
        id: `eq.${req.params.itemId}`,
        collection_id: `eq.${req.params.id}`,
      });
      const rows = await supabaseRequest(`/rest/v1/collection_items?${query}`, {
        method: 'DELETE',
        token,
        prefer: 'return=representation',
      });
      if (!rows?.length) throw new HttpError(404, 'Collection item not found.');
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/profiles/:username/collections', async (req, res, next) => {
    try {
      const username = String(req.params.username || '');
      if (!/^[a-zA-Z0-9_]{3,24}$/.test(username)) throw new HttpError(400, 'Invalid username.');
      const { token, user } = await optionalAuthenticatedUser(req);
      const profile = await findProfileByUsername(username);
      const query = new URLSearchParams({
        select: 'id,name,description,visibility,created_at,updated_at',
        user_id: `eq.${profile.id}`,
        visibility: 'eq.public',
        order: 'created_at.desc',
        limit: '100',
      });
      const collections = await supabaseRequest(`/rest/v1/collections?${query}`, { token });
      res.json({ collections: collections || [] });
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/profiles/:username/library', async (req, res, next) => {
    try {
      const username = String(req.params.username || '');
      if (!/^[a-zA-Z0-9_]{3,24}$/.test(username)) throw new HttpError(400, 'Invalid username.');
      const status = libraryStatus(req.query.status, { required: true });
      if (status !== 'favorite') throw new HttpError(403, 'Only favorite music is publicly available.');
      const { limit, offset } = parsePagination(req.query, { defaultLimit: 20, maxLimit: 50 });
      const { token } = await optionalAuthenticatedUser(req);
      const profile = await findProfileByUsername(username);
      const query = new URLSearchParams({
        select: 'id,song_id,status,created_at,songs(id,title,artist,album,release_date,artwork_url,genre)',
        user_id: `eq.${profile.id}`,
        status: 'eq.favorite',
        order: 'created_at.desc',
        limit: String(limit + 1),
        offset: String(offset),
      });
      const rows = await supabaseRequest(`/rest/v1/saved_music?${query}`, { token });
      const list = rows || [];
      const pageItems = list.slice(0, limit);
      res.json({
        items: pageItems.map(mapLibraryEntry),
        hasMore: list.length > limit,
        nextOffset: offset + pageItems.length,
      });
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/recommendations/:id/comments', async (req, res, next) => {
    try {
      validateUuid(req.params.id);
      const { token } = await optionalAuthenticatedUser(req);
      const query = new URLSearchParams({
        select: 'id,user_id,content,created_at,parent_comment_id,profiles!comments_user_id_fkey(username,avatar_url)',
        recommendation_id: `eq.${req.params.id}`,
        order: 'created_at.asc',
      });
      const comments = await supabaseRequest(`/rest/v1/comments?${query}`, { token });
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
      const parentCommentId = req.body?.parentCommentId ?? null;
      if (parentCommentId !== null) {
        if (typeof parentCommentId !== 'string') throw new HttpError(400, 'Invalid parent comment.');
        validateUuid(parentCommentId);
        const parentQuery = new URLSearchParams({
          select: 'id,parent_comment_id',
          id: `eq.${parentCommentId}`,
          recommendation_id: `eq.${req.params.id}`,
          limit: '1',
        });
        const parentRows = await supabaseRequest(`/rest/v1/comments?${parentQuery}`, { token });
        if (!parentRows?.[0]) throw new HttpError(404, 'Parent comment not found.');
        if (parentRows[0].parent_comment_id) throw new HttpError(400, 'Replies must be attached to a top-level comment.');
      }
      const rows = await supabaseRequest('/rest/v1/comments', {
        method: 'POST',
        token,
        prefer: 'return=representation',
        body: { user_id: user.id, recommendation_id: req.params.id, parent_comment_id: parentCommentId, content },
      });
      res.status(201).json({ comment: rows?.[0] });
    } catch (error) {
      next(error);
    }
  });

  app.put('/api/comments/:id', async (req, res, next) => {
    try {
      const { token, user } = await authenticatedUser(req);
      validateUuid(req.params.id);
      const content = typeof req.body?.content === 'string' ? req.body.content.trim() : '';
      if (content.length < 1 || content.length > 500) throw new HttpError(400, 'Comments must be between 1 and 500 characters.');
      const query = new URLSearchParams({
        id: `eq.${req.params.id}`,
        user_id: `eq.${user.id}`,
      });
      const rows = await supabaseRequest(`/rest/v1/comments?${query}`, {
        method: 'PATCH',
        token,
        prefer: 'return=representation',
        body: { content },
      });
      if (!rows?.[0]) throw new HttpError(404, 'Comment not found.');
      res.json({ comment: rows[0] });
    } catch (error) {
      next(error);
    }
  });

  app.delete('/api/comments/:id', async (req, res, next) => {
    try {
      const { token, user } = await authenticatedUser(req);
      validateUuid(req.params.id);
      const query = new URLSearchParams({
        id: `eq.${req.params.id}`,
        user_id: `eq.${user.id}`,
      });
      const rows = await supabaseRequest(`/rest/v1/comments?${query}`, {
        method: 'DELETE',
        token,
        prefer: 'return=representation',
      });
      if (!rows?.[0]) throw new HttpError(404, 'Comment not found.');
      res.status(204).end();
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

      const profilesById = new Map();
      for (const batch of chunkArray(follows.map((follow) => follow.following_id), 100)) {
        const profilesQuery = new URLSearchParams({
          select: 'id,username,avatar_url,bio,created_at',
          id: `in.(${batch.join(',')})`,
        });
        const profiles = await supabaseRequest(`/rest/v1/profiles?${profilesQuery}`);
        for (const profile of profiles || []) profilesById.set(profile.id, profile);
      }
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
      const { limit, offset } = parsePagination(req.query, { defaultLimit: 20, maxLimit: 50 });
      const followsQuery = new URLSearchParams({
        select: 'following_id',
        follower_id: `eq.${user.id}`,
        order: 'created_at.desc',
        limit: '500',
      });
      const follows = await supabaseRequest(`/rest/v1/follows?${followsQuery}`, { token });
      if (!follows?.length) return res.json({ recommendations: [], hasMore: false, nextOffset: offset });

      const followingIds = follows.map((follow) => follow.following_id);
      let pageRows = [];
      let hasMore = false;

      if (followingIds.length <= 100) {
        const query = new URLSearchParams({
          select: recommendationSelect(),
          user_id: `in.(${followingIds.join(',')})`,
          order: 'created_at.desc',
          limit: String(limit + 1),
          offset: String(offset),
        });
        const rows = await supabaseRequest(`/rest/v1/recommendations?${query}`, { token });
        const list = rows || [];
        hasMore = list.length > limit;
        pageRows = list.slice(0, limit);
      } else {
        const batchResults = await Promise.all(chunkArray(followingIds, 100).map((batch) => {
          const query = new URLSearchParams({
            select: recommendationSelect(),
            user_id: `in.(${batch.join(',')})`,
            order: 'created_at.desc',
            limit: String(offset + limit + 1),
          });
          return supabaseRequest(`/rest/v1/recommendations?${query}`, { token });
        }));
        const combined = batchResults
          .flat()
          .filter(Boolean)
          .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
        hasMore = combined.length > offset + limit;
        pageRows = combined.slice(offset, offset + limit);
      }

      const recommendations = await hydrateRecommendations(pageRows, user.id, token);
      res.json({ recommendations, hasMore, nextOffset: offset + pageRows.length });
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
      const escaped = username.replaceAll('\\', '\\\\').replaceAll('_', '\\_').replaceAll('%', '\\%');
      const query = new URLSearchParams({
        select: 'id,username,avatar_url,bio',
        username: `ilike.*${escaped}*`,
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
      const { limit, offset } = parsePagination(req.query, { defaultLimit: 20, maxLimit: 50 });
      const { token, user } = await optionalAuthenticatedUser(req);
      const target = await findProfileByUsername(username);
      const recommendationsQuery = new URLSearchParams({
        select: recommendationSelect(),
        user_id: `eq.${target.id}`,
        order: 'created_at.desc',
        limit: String(limit + 1),
        offset: String(offset),
      });
      const followersQuery = new URLSearchParams({
        select: 'follower_id',
        following_id: `eq.${target.id}`,
      });
      const followingQuery = new URLSearchParams({
        select: 'following_id',
        follower_id: `eq.${target.id}`,
      });
      const [rows, followersCount, followingCount] = await Promise.all([
        supabaseRequest(`/rest/v1/recommendations?${recommendationsQuery}`, { token }),
        supabaseCount(`/rest/v1/follows?${followersQuery}`),
        supabaseCount(`/rest/v1/follows?${followingQuery}`),
      ]);
      const list = rows || [];
      const hasMore = list.length > limit;
      const pageRows = list.slice(0, limit);
      const recommendations = await hydrateRecommendations(pageRows, user?.id || null, token);
      res.json({
        profile: target,
        stats: { followersCount, followingCount },
        recommendations,
        hasMore,
        nextOffset: offset + pageRows.length,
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
      const { limit, offset } = parsePagination(req.query, { defaultLimit: 30, maxLimit: 100 });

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
      const { username, bio, avatarUrl, favoriteGenres } = req.body || {};
      if (!/^[a-zA-Z0-9_]{3,24}$/.test(username || '')) throw new HttpError(400, 'Username must be 3–24 letters, numbers, or underscores.');
      if (typeof bio !== 'string' || bio.length > 160) throw new HttpError(400, 'Bio must be 160 characters or fewer.');
      if (avatarUrl && (typeof avatarUrl !== 'string' || !/^https:\/\//i.test(avatarUrl))) {
        throw new HttpError(400, 'Profile picture URL must use HTTPS.');
      }
      if (favoriteGenres !== undefined && (
        !Array.isArray(favoriteGenres)
        || favoriteGenres.length > MAX_FAVORITE_GENRES
        || favoriteGenres.some((genre) => typeof genre !== 'string' || !MUSIC_GENRES.includes(genre))
      )) {
        throw new HttpError(400, `Choose up to ${MAX_FAVORITE_GENRES} genres from the available list.`);
      }
      const favoriteGenresUpdate = favoriteGenres === undefined
        ? {}
        : { favorite_genres: [...new Set(favoriteGenres)] };
      const rows = await supabaseRequest(`/rest/v1/profiles?id=eq.${encodeURIComponent(user.id)}`, {
        method: 'PATCH',
        token,
        prefer: 'return=representation',
        body: {
          username: username.toLowerCase(),
          bio: bio.trim(),
          avatar_url: avatarUrl || null,
          ...favoriteGenresUpdate,
          updated_at: new Date().toISOString(),
        },
      });
      if (!rows?.[0]) throw new HttpError(500, 'Your profile could not be updated.');
      res.json({ profile: rows[0] });
    } catch (error) {
      next(error);
    }
  });

  if (serveFrontend) {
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
  }

  app.use((error, _req, res, _next) => {
    if (error instanceof HttpError) {
      return res.status(error.status).json({ error: error.message });
    }
    console.error('Request failed:', error.message);
    return res.status(500).json({ error: 'Something went wrong. Please try again.' });
  });

  return app;
}

const isMainModule = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMainModule) {
  const port = Number(process.env.PORT || 3000);
  const app = await createApp();
  app.listen(port, '0.0.0.0', () => {
    console.log(`SoundCircle listening on http://localhost:${port}`);
  });
}
