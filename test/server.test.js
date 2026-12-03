import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HttpError,
  chunkArray,
  createApp,
  mergeCatalogSongs,
  normalizeCatalogText,
  normalizedCatalogDate,
  parsePagination,
  rankDiscoveryRecommendations,
  rankForYouRecommendations,
  validateUuid,
} from '../server.js';

function jsonResponse(body, { status = 200, headers = {} } = {}) {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

async function startTestServer(fetchFn) {
  const app = await createApp({
    supabaseUrl: 'https://test.supabase.co',
    supabaseKey: 'test-anon-key',
    serveFrontend: false,
    fetchFn,
    musicBrainzMinIntervalMs: 0,
  });
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  const address = server.address();
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

test('helper utilities validate, chunk, and normalize catalog metadata', () => {
  assert.throws(() => validateUuid('not-a-uuid'), HttpError);
  assert.doesNotThrow(() => validateUuid('123e4567-e89b-12d3-a456-426614174000'));

  assert.deepEqual(parsePagination({ limit: '10', offset: '20' }), { limit: 10, offset: 20 });
  assert.throws(() => parsePagination({ limit: '0' }), HttpError);
  assert.throws(() => parsePagination({ offset: '-1' }), HttpError);

  assert.deepEqual(chunkArray([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  assert.equal(normalizedCatalogDate('2023'), '2023-01-01');
  assert.equal(normalizedCatalogDate('2023-05-11T00:00:00Z'), '2023-05-11');
  assert.equal(normalizedCatalogDate('invalid'), null);
  assert.equal(normalizeCatalogText('Café & Déjà Vu!'), 'cafe and deja vu');
});

test('mergeCatalogSongs deduplicates matching tracks and keeps distinct durations separate', () => {
  const merged = mergeCatalogSongs([
    [
      {
        provider: 'itunes',
        providerId: '1',
        title: 'Space Song',
        artist: 'Beach House',
        album: 'Depression Cherry',
        artworkUrl: 'https://img/space.jpg',
        releaseDate: '2015-08-28',
        durationMs: 320000,
        genre: 'Dream Pop',
        sources: ['iTunes'],
      },
    ],
    [
      {
        provider: 'deezer',
        providerId: '2',
        title: 'Space Song',
        artist: 'Beach House',
        album: '',
        artworkUrl: '',
        releaseDate: null,
        durationMs: 321500,
        genre: '',
        sources: ['Deezer'],
      },
      {
        provider: 'deezer',
        providerId: '3',
        title: 'Space Song',
        artist: 'Beach House',
        album: 'Live Session',
        artworkUrl: '',
        releaseDate: null,
        durationMs: 360000,
        genre: '',
        sources: ['Deezer'],
      },
    ],
  ]);

  assert.equal(merged.length, 2);
  assert.deepEqual(merged[0].sources, ['iTunes', 'Deezer']);
  assert.equal(merged[1].providerId, '3');
});

test('discovery ranking counts only recent engagement and orders underrated picks first', () => {
  const now = Date.now();
  const recent = new Date(now - 60 * 60 * 1000).toISOString();
  const old = new Date(now - 9 * 24 * 60 * 60 * 1000).toISOString();
  const rows = [
    { id: 'popular', created_at: recent, likes: [{ created_at: recent }, { created_at: recent }], comments: [] },
    { id: 'quiet', created_at: recent, likes: [], comments: [] },
    { id: 'old-engagement', created_at: recent, likes: [{ created_at: old }], comments: [{ created_at: old }] },
  ];

  assert.deepEqual(rankDiscoveryRecommendations(rows, { sort: 'trending', now }).map((row) => row.id), [
    'popular',
    'quiet',
    'old-engagement',
  ]);
  assert.deepEqual(rankDiscoveryRecommendations(rows, { sort: 'underrated', now }).map((row) => row.id), [
    'quiet',
    'old-engagement',
    'popular',
  ]);
});

test('music search merges providers and returns partial warnings', async () => {
  const server = await startTestServer(async (url) => {
    if (url.startsWith('https://itunes.apple.com/search')) {
      return jsonResponse({
        results: [
          {
            wrapperType: 'track',
            kind: 'song',
            trackId: 101,
            trackName: 'Space Song',
            artistName: 'Beach House',
            collectionName: 'Depression Cherry',
            artworkUrl100: 'https://img/100x100bb.jpg',
            releaseDate: '2015-08-28T07:00:00Z',
            trackTimeMillis: 320000,
            primaryGenreName: 'Alternative',
          },
        ],
      });
    }
    if (url.startsWith('https://api.deezer.com/search/track')) {
      return jsonResponse({ error: { message: 'rate limit' } }, { status: 503 });
    }
    if (url.startsWith('https://musicbrainz.org/ws/2/recording/')) {
      return jsonResponse({
        recordings: [
          {
            id: '123e4567-e89b-12d3-a456-426614174000',
            title: 'Space Song',
            length: 320500,
            'artist-credit': [{ name: 'Beach House' }],
            releases: [{ title: 'Depression Cherry', date: '2015-08-28' }],
          },
        ],
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  });

  try {
    const res = await fetch(`${server.baseUrl}/api/music/search?q=Space%20Song`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.songs.length, 1);
    assert.deepEqual(data.songs[0].sources, ['iTunes', 'MusicBrainz']);
    assert.deepEqual(data.warnings, ['Deezer']);
  } finally {
    await server.close();
  }
});

test('Discover filters by genre, paginates ranked results, and random picks honor the genre', async () => {
  const recent = new Date().toISOString();
  const recommendations = [
    {
      id: 'pop-popular',
      user_id: 'user-1',
      explanation: 'A pop pick',
      created_at: recent,
      profiles: { username: 'listener' },
      songs: { title: 'Pop Song', artist: 'Pop Artist', genre: 'Pop' },
      likes: [{ user_id: 'user-2', created_at: recent }],
      comments: [],
    },
    {
      id: 'pop-quiet',
      user_id: 'user-2',
      explanation: 'Another pop pick',
      created_at: recent,
      profiles: { username: 'listener2' },
      songs: { title: 'Quiet Pop Song', artist: 'Pop Artist', genre: 'Pop' },
      likes: [],
      comments: [],
    },
    {
      id: 'jazz-pick',
      user_id: 'user-3',
      explanation: 'A jazz pick',
      created_at: recent,
      profiles: { username: 'listener3' },
      songs: { title: 'Jazz Song', artist: 'Jazz Artist', genre: 'Jazz' },
      likes: [],
      comments: [],
    },
  ];
  const server = await startTestServer(async (url) => {
    if (url.startsWith('https://test.supabase.co/rest/v1/recommendations?')) return jsonResponse(recommendations);
    return jsonResponse([]);
  });

  try {
    const response = await fetch(`${server.baseUrl}/api/discover?sort=trending&genre=Pop&limit=1&offset=0`);
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.deepEqual(data.recommendations.map((row) => row.id), ['pop-popular']);
    assert.equal(data.hasMore, true);
    assert.equal(data.nextOffset, 1);

    const randomResponse = await fetch(`${server.baseUrl}/api/discover/random?genre=Jazz`);
    assert.equal(randomResponse.status, 200);
    const randomData = await randomResponse.json();
    assert.equal(randomData.recommendation.id, 'jazz-pick');

    const invalidGenre = await fetch(`${server.baseUrl}/api/discover?genre=not-a-genre`);
    assert.equal(invalidGenre.status, 400);
  } finally {
    await server.close();
  }
});

test('public feed paginates and ignores stale bearer tokens instead of failing with 401', async () => {
  const server = await startTestServer(async (url, init = {}) => {
    if (url === 'https://test.supabase.co/auth/v1/user') {
      return jsonResponse({ message: 'invalid JWT' }, { status: 401 });
    }
    if (url.startsWith('https://test.supabase.co/rest/v1/recommendations?')) {
      assert.equal(init.headers.authorization, 'Bearer test-anon-key');
      return jsonResponse([
        {
          id: '11111111-1111-1111-1111-111111111111',
          user_id: 'user-1',
          song_id: 'song-1',
          explanation: 'First great track',
          created_at: '2026-12-03T10:00:00Z',
          profiles: { username: 'alice', avatar_url: null },
          songs: { id: 'song-1', title: 'Song A', artist: 'Artist A' },
          likes: [{ user_id: 'user-2' }],
          comments: [{ id: 'c-1' }],
        },
        {
          id: '22222222-2222-2222-2222-222222222222',
          user_id: 'user-2',
          song_id: 'song-2',
          explanation: 'Second great track',
          created_at: '2026-12-03T09:00:00Z',
          profiles: { username: 'bob', avatar_url: null },
          songs: { id: 'song-2', title: 'Song B', artist: 'Artist B' },
          likes: [],
          comments: [],
        },
      ]);
    }
    throw new Error(`Unexpected URL: ${url}`);
  });

  try {
    const res = await fetch(`${server.baseUrl}/api/recommendations?limit=1&offset=0`, {
      headers: { authorization: 'Bearer expired.jwt.token' },
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.recommendations.length, 1);
    assert.equal(data.hasMore, true);
    assert.equal(data.nextOffset, 1);
    assert.equal(data.recommendations[0].liked, false);
  } finally {
    await server.close();
  }
});

test('For You feed ranks liked artists and followed listeners with pagination and artist diversity', async () => {
  const likedSeedId = '00000000-0000-4000-8000-000000000001';
  const savedSeedId = '00000000-0000-4000-8000-000000000002';
  const likedRecId = '00000000-0000-4000-8000-000000000011';
  const likedDuplicateId = '00000000-0000-4000-8000-000000000012';
  const followedRecId = '00000000-0000-4000-8000-000000000013';
  const savedRecId = '00000000-0000-4000-8000-000000000014';
  const otherRecId = '00000000-0000-4000-8000-000000000015';
  const ownRecId = '00000000-0000-4000-8000-000000000016';
  const server = await startTestServer(async (url) => {
    const requestUrl = new URL(url);
    if (url === 'https://test.supabase.co/auth/v1/user') {
      return jsonResponse({ id: 'viewer' });
    }
    if (requestUrl.pathname.endsWith('/rest/v1/profiles')) {
      return jsonResponse([{
        id: 'viewer',
        username: 'viewer',
        avatar_url: null,
        bio: '',
        favorite_genres: ['Jazz'],
      }]);
    }
    if (requestUrl.pathname.endsWith('/rest/v1/likes')) {
      return jsonResponse([{ recommendation_id: likedSeedId }]);
    }
    if (requestUrl.pathname.endsWith('/rest/v1/saved_music')) {
      return jsonResponse([{ song_id: savedSeedId }]);
    }
    if (requestUrl.pathname.endsWith('/rest/v1/follows')) {
      return jsonResponse([{ following_id: 'followed-user' }]);
    }
    if (requestUrl.pathname.endsWith('/rest/v1/recommendations')
      && requestUrl.searchParams.get('select') === 'songs(artist)') {
      return jsonResponse([
        { songs: { artist: 'Liked Artist' } },
      ]);
    }
    if (requestUrl.pathname.endsWith('/rest/v1/songs')
      && requestUrl.searchParams.get('select') === 'artist') {
      return jsonResponse([{ artist: 'Saved Artist' }]);
    }
    if (requestUrl.pathname.endsWith('/rest/v1/recommendations')) {
      return jsonResponse([
        {
          id: likedRecId,
          user_id: 'other-user',
          created_at: '2026-12-03T12:00:00Z',
          songs: { id: 'song-1', title: 'Liked Match', artist: 'Liked Artist' },
          profiles: { username: 'one', avatar_url: null },
          likes: [],
          comments: [],
        },
        {
          id: likedDuplicateId,
          user_id: 'other-user',
          created_at: '2026-12-03T11:00:00Z',
          songs: { id: 'song-2', title: 'Another Match', artist: 'Liked Artist' },
          profiles: { username: 'two', avatar_url: null },
          likes: [],
          comments: [],
        },
        {
          id: followedRecId,
          user_id: 'followed-user',
          created_at: '2026-12-03T10:00:00Z',
          songs: { id: 'song-3', title: 'Followed', artist: 'Different Artist' },
          profiles: { username: 'three', avatar_url: null },
          likes: [{ user_id: 'a' }, { user_id: 'b' }, { user_id: 'c' }],
          comments: [{ id: 'comment-1' }, { id: 'comment-2' }],
        },
        {
          id: savedRecId,
          user_id: 'other-user',
          created_at: '2026-12-03T09:00:00Z',
          songs: { id: 'song-4', title: 'Saved Match', artist: 'Saved Artist' },
          profiles: { username: 'four', avatar_url: null },
          likes: [],
          comments: [],
        },
        {
          id: '00000000-0000-4000-8000-000000000017',
          user_id: 'other-user',
          created_at: '2026-12-03T09:30:00Z',
          songs: { id: 'song-7', title: 'Genre Match', artist: 'Jazz Artist', genre: 'Jazz' },
          profiles: { username: 'jazz', avatar_url: null },
          likes: [],
          comments: [],
        },
        {
          id: otherRecId,
          user_id: 'other-user',
          created_at: '2026-12-03T08:00:00Z',
          songs: { id: 'song-5', title: 'Other', artist: 'Other Artist' },
          profiles: { username: 'five', avatar_url: null },
          likes: [],
          comments: [],
        },
        {
          id: ownRecId,
          user_id: 'viewer',
          created_at: '2026-12-03T13:00:00Z',
          songs: { id: 'song-6', title: 'Own', artist: 'Own Artist' },
          profiles: { username: 'viewer', avatar_url: null },
          likes: [],
          comments: [],
        },
      ]);
    }
    throw new Error(`Unexpected URL: ${url}`);
  });

  try {
    const unauthenticated = await fetch(`${server.baseUrl}/api/recommendations/for-you`);
    assert.equal(unauthenticated.status, 401);

    const response = await fetch(`${server.baseUrl}/api/recommendations/for-you?limit=3&offset=1`, {
      headers: { authorization: 'Bearer valid-token' },
    });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.deepEqual(data.recommendations.map((item) => item.id), [
      '00000000-0000-4000-8000-000000000017',
      likedDuplicateId,
      followedRecId,
    ]);
    assert.equal(data.hasMore, true);
    assert.equal(data.nextOffset, 4);
  } finally {
    await server.close();
  }
});

test('music library separates saved songs from favorites and saves recommendations by song', async () => {
  const songId = '00000000-0000-4000-8000-000000000101';
  const recommendationId = '00000000-0000-4000-8000-000000000102';
  const libraryRow = {
    id: '00000000-0000-4000-8000-000000000103',
    song_id: songId,
    status: 'saved',
    created_at: '2026-12-03T12:00:00Z',
    songs: { id: songId, title: 'Library Song', artist: 'Library Artist' },
  };
  const savedStatuses = [];
  const server = await startTestServer(async (url, init = {}) => {
    const requestUrl = new URL(url);
    if (url === 'https://test.supabase.co/auth/v1/user') return jsonResponse({ id: 'viewer' });
    if (requestUrl.pathname.endsWith('/rest/v1/recommendations')) return jsonResponse([{ song_id: songId }]);
    if (requestUrl.pathname.endsWith('/rest/v1/songs')) return jsonResponse([{ id: songId, title: 'Library Song', artist: 'Library Artist' }]);
    if (requestUrl.pathname.endsWith('/rest/v1/saved_music')) {
      if (init.method === 'POST') {
        const body = JSON.parse(init.body);
        savedStatuses.push(body.status);
        assert.equal(body.user_id, 'viewer');
        assert.equal(body.song_id, songId);
        return jsonResponse([{
          id: libraryRow.id,
          song_id: songId,
          status: body.status,
          created_at: libraryRow.created_at,
        }]);
      }
      if (init.method === 'DELETE') return jsonResponse([{ id: libraryRow.id }]);
      return jsonResponse([libraryRow, { ...libraryRow, id: 'another-entry', status: 'favorite' }]);
    }
    return jsonResponse([]);
  });

  try {
    const headers = { authorization: 'Bearer valid-token' };
    const listResponse = await fetch(`${server.baseUrl}/api/library?status=saved&limit=1`, { headers });
    assert.equal(listResponse.status, 200);
    const list = await listResponse.json();
    assert.equal(list.items.length, 1);
    assert.equal(list.items[0].song.title, 'Library Song');
    assert.equal(list.hasMore, true);

    const removedStatus = await fetch(`${server.baseUrl}/api/library?status=want_to_listen`, { headers });
    assert.equal(removedStatus.status, 400);

    const addResponse = await fetch(`${server.baseUrl}/api/library`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ recommendationId, status: 'favorite' }),
    });
    assert.equal(addResponse.status, 201);
    assert.equal((await addResponse.json()).item.status, 'favorite');

    const saveResponse = await fetch(`${server.baseUrl}/api/recommendations/${recommendationId}/save`, {
      method: 'POST',
      headers,
    });
    assert.equal(saveResponse.status, 204);
    assert.deepEqual(savedStatuses, ['favorite', 'saved']);

    const invalidStatus = await fetch(`${server.baseUrl}/api/library`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ songId, status: 'liked' }),
    });
    assert.equal(invalidStatus.status, 400);

    const deleteResponse = await fetch(`${server.baseUrl}/api/library/${libraryRow.id}`, {
      method: 'DELETE',
      headers,
    });
    assert.equal(deleteResponse.status, 204);
  } finally {
    await server.close();
  }
});

test('collections enforce owner-scoped management and expose public collections and favorites', async () => {
  const collectionId = '00000000-0000-4000-8000-000000000201';
  const songId = '00000000-0000-4000-8000-000000000202';
  const itemId = '00000000-0000-4000-8000-000000000203';
  const collection = {
    id: collectionId,
    user_id: 'viewer',
    name: 'Late night',
    description: 'Songs for late nights',
    visibility: 'private',
    profiles: { username: 'viewer' },
  };
  const server = await startTestServer(async (url, init = {}) => {
    const requestUrl = new URL(url);
    if (url === 'https://test.supabase.co/auth/v1/user') return jsonResponse({ id: 'viewer' });
    if (requestUrl.pathname.endsWith('/rest/v1/profiles')) {
      return jsonResponse([{ id: 'viewer', username: 'viewer' }]);
    }
    if (requestUrl.pathname.endsWith('/rest/v1/collections')) {
      if (init.method === 'POST') {
        const body = JSON.parse(init.body);
        assert.equal(body.user_id, 'viewer');
        assert.equal(body.visibility, 'private');
        return jsonResponse([{ ...collection, ...body }]);
      }
      if (init.method === 'PATCH') {
        assert.equal(requestUrl.searchParams.get('user_id'), 'eq.viewer');
        return jsonResponse([{ ...collection, ...JSON.parse(init.body) }]);
      }
      if (init.method === 'DELETE') {
        assert.equal(requestUrl.searchParams.get('user_id'), 'eq.viewer');
        return jsonResponse([collection]);
      }
      if (requestUrl.searchParams.has('visibility')) {
        assert.equal(requestUrl.searchParams.get('visibility'), 'eq.public');
        return jsonResponse([{ ...collection, visibility: 'public' }]);
      }
      if (requestUrl.searchParams.get('select') === 'id') return jsonResponse([{ id: collectionId }]);
      return jsonResponse([collection]);
    }
    if (requestUrl.pathname.endsWith('/rest/v1/collection_items')) {
      if (init.method === 'POST') {
        const body = JSON.parse(init.body);
        assert.deepEqual(body, { collection_id: collectionId, song_id: songId });
        return jsonResponse([{ id: itemId, ...body }]);
      }
      if (init.method === 'DELETE') return jsonResponse([{ id: itemId }]);
      return jsonResponse([{ id: itemId, song_id: songId, added_at: '2026-12-03T12:00:00Z', songs: { id: songId, title: 'Night Song' } }]);
    }
    if (requestUrl.pathname.endsWith('/rest/v1/songs')) return jsonResponse([{ id: songId }]);
    if (requestUrl.pathname.endsWith('/rest/v1/saved_music')) {
      assert.equal(requestUrl.searchParams.get('status'), 'eq.favorite');
      return jsonResponse([{ id: 'favorite-id', song_id: songId, status: 'favorite', songs: { id: songId, title: 'Night Song' } }]);
    }
    return jsonResponse([]);
  });

  try {
    const auth = { authorization: 'Bearer valid-token', 'content-type': 'application/json' };
    const createResponse = await fetch(`${server.baseUrl}/api/collections`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ name: 'Late night', description: 'Songs for late nights' }),
    });
    assert.equal(createResponse.status, 201);

    const updateResponse = await fetch(`${server.baseUrl}/api/collections/${collectionId}`, {
      method: 'PUT',
      headers: auth,
      body: JSON.stringify({ visibility: 'public' }),
    });
    assert.equal(updateResponse.status, 200);

    const detailResponse = await fetch(`${server.baseUrl}/api/collections/${collectionId}?limit=10`, {
      headers: { authorization: 'Bearer valid-token' },
    });
    assert.equal(detailResponse.status, 200);
    assert.equal((await detailResponse.json()).items[0].song.title, 'Night Song');

    const addResponse = await fetch(`${server.baseUrl}/api/collections/${collectionId}/items`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ songId }),
    });
    assert.equal(addResponse.status, 201);

    const removeResponse = await fetch(`${server.baseUrl}/api/collections/${collectionId}/items/${itemId}`, {
      method: 'DELETE',
      headers: { authorization: 'Bearer valid-token' },
    });
    assert.equal(removeResponse.status, 204);

    const publicResponse = await fetch(`${server.baseUrl}/api/profiles/viewer/collections`);
    assert.equal(publicResponse.status, 200);
    assert.equal((await publicResponse.json()).collections[0].visibility, 'public');

    const favoritesResponse = await fetch(`${server.baseUrl}/api/profiles/viewer/library?status=favorite`);
    assert.equal(favoritesResponse.status, 200);
    assert.equal((await favoritesResponse.json()).items[0].status, 'favorite');

    const invalidStatus = await fetch(`${server.baseUrl}/api/profiles/viewer/library?status=saved`);
    assert.equal(invalidStatus.status, 403);

    const deleteResponse = await fetch(`${server.baseUrl}/api/collections/${collectionId}`, {
      method: 'DELETE',
      headers: { authorization: 'Bearer valid-token' },
    });
    assert.equal(deleteResponse.status, 204);

    const invalidCollection = await fetch(`${server.baseUrl}/api/collections`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ name: '  ' }),
    });
    assert.equal(invalidCollection.status, 400);
  } finally {
    await server.close();
  }
});

test('recommendation publishing persists genre verified by iTunes', async () => {
  let insertedSong;
  const server = await startTestServer(async (url, init = {}) => {
    if (url === 'https://test.supabase.co/auth/v1/user') {
      return jsonResponse({ id: 'user-1' });
    }
    if (url.startsWith('https://itunes.apple.com/lookup?')) {
      return jsonResponse({
        results: [{
          wrapperType: 'track',
          kind: 'song',
          trackId: 42,
          trackName: 'Blue in Green',
          artistName: 'Miles Davis',
          primaryGenreName: 'Jazz',
        }],
      });
    }
    if (url.startsWith('https://test.supabase.co/rest/v1/songs?')) {
      return jsonResponse([]);
    }
    if (url === 'https://test.supabase.co/rest/v1/songs' && init.method === 'POST') {
      insertedSong = JSON.parse(init.body);
      return jsonResponse([{ id: 'song-1' }]);
    }
    if (url === 'https://test.supabase.co/rest/v1/recommendations' && init.method === 'POST') {
      return jsonResponse([{ id: 'recommendation-1' }]);
    }
    throw new Error(`Unexpected URL: ${init.method || 'GET'} ${url}`);
  });

  try {
    const response = await fetch(`${server.baseUrl}/api/recommendations`, {
      method: 'POST',
      headers: { authorization: 'Bearer valid-token', 'content-type': 'application/json' },
      body: JSON.stringify({
        song: { provider: 'itunes', providerId: '42', genre: 'Metal' },
        explanation: 'A thoughtful jazz standard.',
      }),
    });
    assert.equal(response.status, 201);
    assert.equal(insertedSong.genre, 'Jazz');
  } finally {
    await server.close();
  }
});

test('profile updates validate and persist favorite genres', async () => {
  let profilePatch;
  const server = await startTestServer(async (url, init = {}) => {
    if (url === 'https://test.supabase.co/auth/v1/user') {
      return jsonResponse({ id: 'user-1' });
    }
    if (url.startsWith('https://test.supabase.co/rest/v1/profiles?') && init.method === 'PATCH') {
      profilePatch = JSON.parse(init.body);
      return jsonResponse([{ id: 'user-1', username: 'alice', favorite_genres: profilePatch.favorite_genres }]);
    }
    throw new Error(`Unexpected URL: ${init.method || 'GET'} ${url}`);
  });

  try {
    const headers = { authorization: 'Bearer valid-token', 'content-type': 'application/json' };
    const profileBody = { username: 'Alice', bio: '', avatarUrl: '' };
    const invalidGenre = await fetch(`${server.baseUrl}/api/profile`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ ...profileBody, favoriteGenres: ['Not a genre'] }),
    });
    assert.equal(invalidGenre.status, 400);

    const tooManyGenres = await fetch(`${server.baseUrl}/api/profile`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        ...profileBody,
        favoriteGenres: ['Pop', 'Rock', 'Hip-Hop', 'R&B', 'Jazz', 'Classical', 'Electronic', 'Indie', 'Metal'],
      }),
    });
    assert.equal(tooManyGenres.status, 400);

    const updated = await fetch(`${server.baseUrl}/api/profile`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ ...profileBody, favoriteGenres: ['Jazz', 'K-Pop'] }),
    });
    assert.equal(updated.status, 200);
    assert.deepEqual(profilePatch.favorite_genres, ['Jazz', 'K-Pop']);
    assert.deepEqual((await updated.json()).profile.favorite_genres, ['Jazz', 'K-Pop']);
  } finally {
    await server.close();
  }
});

test('recommendation and comment edit/delete enforce ownership and validation', async () => {
  const recId = '11111111-1111-1111-1111-111111111111';
  const commentId = '22222222-2222-2222-2222-222222222222';
  const server = await startTestServer(async (url, init = {}) => {
    if (url === 'https://test.supabase.co/auth/v1/user') {
      return jsonResponse({ id: 'user-1', email: 'alice@example.com' });
    }
    if (url.startsWith('https://test.supabase.co/rest/v1/recommendations?') && init.method === 'PATCH') {
      return jsonResponse([{ id: recId, user_id: 'user-1', explanation: 'Updated personal reason' }]);
    }
    if (url.startsWith('https://test.supabase.co/rest/v1/recommendations?') && (!init.method || init.method === 'GET')) {
      return jsonResponse([
        {
          id: recId,
          user_id: 'user-1',
          song_id: 'song-1',
          explanation: 'Updated personal reason',
          created_at: '2026-12-03T10:00:00Z',
          profiles: { username: 'alice', avatar_url: null },
          songs: { id: 'song-1', title: 'Song A', artist: 'Artist A' },
          likes: [],
          comments: [],
        },
      ]);
    }
    if (url.startsWith('https://test.supabase.co/rest/v1/saved_music?')) {
      return jsonResponse([]);
    }
    if (url.startsWith('https://test.supabase.co/rest/v1/recommendations?') && init.method === 'DELETE') {
      return jsonResponse([]);
    }
    if (url.startsWith('https://test.supabase.co/rest/v1/comments?') && init.method === 'PATCH') {
      return jsonResponse([{ id: commentId, user_id: 'user-1', content: 'Edited comment' }]);
    }
    if (url.startsWith('https://test.supabase.co/rest/v1/comments?') && init.method === 'DELETE') {
      return jsonResponse([{ id: commentId }]);
    }
    throw new Error(`Unexpected URL: ${init.method || 'GET'} ${url}`);
  });

  try {
    const authHeaders = { authorization: 'Bearer valid-token', 'content-type': 'application/json' };

    const shortEdit = await fetch(`${server.baseUrl}/api/recommendations/${recId}`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({ explanation: 'short' }),
    });
    assert.equal(shortEdit.status, 400);

    const updatedRec = await fetch(`${server.baseUrl}/api/recommendations/${recId}`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({ explanation: 'Updated personal reason' }),
    });
    assert.equal(updatedRec.status, 200);
    const updatedRecBody = await updatedRec.json();
    assert.equal(updatedRecBody.recommendation.explanation, 'Updated personal reason');
    assert.equal(updatedRecBody.recommendation.userId, 'user-1');

    const missingDelete = await fetch(`${server.baseUrl}/api/recommendations/${recId}`, {
      method: 'DELETE',
      headers: authHeaders,
    });
    assert.equal(missingDelete.status, 404);

    const updatedComment = await fetch(`${server.baseUrl}/api/comments/${commentId}`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({ content: 'Edited comment' }),
    });
    assert.equal(updatedComment.status, 200);
    assert.equal((await updatedComment.json()).comment.content, 'Edited comment');

    const deletedComment = await fetch(`${server.baseUrl}/api/comments/${commentId}`, {
      method: 'DELETE',
      headers: authHeaders,
    });
    assert.equal(deletedComment.status, 204);
  } finally {
    await server.close();
  }
});

test('signup rejects duplicate usernames case-insensitively and profile lookup escapes underscores', async () => {
  let profileLookupUrl = '';
  const server = await startTestServer(async (url) => {
    if (url.startsWith('https://test.supabase.co/rest/v1/profiles?')) {
      profileLookupUrl = url;
      return jsonResponse([{ id: 'u-1', username: 'alice_fm', avatar_url: null, bio: '', created_at: '2026-12-01T00:00:00Z' }]);
    }
    throw new Error(`Unexpected URL: ${url}`);
  });

  try {
    const signup = await fetch(`${server.baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'new@example.com', password: 'password123', username: 'Alice_FM' }),
    });
    assert.equal(signup.status, 409);
    const decodedQuery = new URL(profileLookupUrl).searchParams.get('username');
    assert.equal(decodedQuery, 'ilike.Alice\\_FM');
  } finally {
    await server.close();
  }
});

test('following recommendations batches more than 100 followed users', async () => {
  const followedIds = Array.from({ length: 120 }, (_, i) => `user-${i}`);
  let recBatchCalls = 0;
  const server = await startTestServer(async (url) => {
    if (url === 'https://test.supabase.co/auth/v1/user') {
      return jsonResponse({ id: 'viewer-1' });
    }
    if (url.startsWith('https://test.supabase.co/rest/v1/follows?')) {
      return jsonResponse(followedIds.map((id) => ({ following_id: id })));
    }
    if (url.startsWith('https://test.supabase.co/rest/v1/recommendations?')) {
      recBatchCalls += 1;
      return jsonResponse([
        {
          id: `rec-${recBatchCalls}`,
          user_id: `user-${recBatchCalls}`,
          song_id: 'song-1',
          explanation: `Batch ${recBatchCalls} track`,
          created_at: recBatchCalls === 1 ? '2026-12-03T10:00:00Z' : '2026-12-03T11:00:00Z',
          profiles: { username: `user${recBatchCalls}`, avatar_url: null },
          songs: { id: 'song-1', title: 'Track', artist: 'Artist' },
          likes: [],
          comments: [],
        },
      ]);
    }
    if (url.startsWith('https://test.supabase.co/rest/v1/saved_music?')) {
      return jsonResponse([]);
    }
    throw new Error(`Unexpected URL: ${url}`);
  });

  try {
    const res = await fetch(`${server.baseUrl}/api/following/recommendations?limit=20&offset=0`, {
      headers: { authorization: 'Bearer valid-token' },
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(recBatchCalls, 2);
    assert.equal(data.recommendations.length, 2);
    assert.equal(data.recommendations[0].id, 'rec-2');
  } finally {
    await server.close();
  }
});

test('notification endpoints paginate, count unread records, and mark only the signed-in user read', async () => {
  const userId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  const notificationId = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  const requests = [];
  const server = await startTestServer(async (url, init = {}) => {
    if (url === 'https://test.supabase.co/auth/v1/user') {
      return jsonResponse({ id: userId });
    }
    if (url.startsWith('https://test.supabase.co/rest/v1/notifications?')) {
      const requestUrl = new URL(url);
      requests.push({ requestUrl, init });
      if (init.headers?.prefer === 'count=exact') {
        return new Response(null, { headers: { 'content-range': '0-0/3' } });
      }
      if (init.method === 'PATCH') return new Response(null, { status: 204 });
      return jsonResponse([
        { id: notificationId, type: 'reply', read_at: null, actor: { username: 'june' } },
        { id: 'cccccccc-cccc-cccc-cccc-cccccccccccc', type: 'follow', read_at: null, actor: { username: 'kai' } },
        { id: 'dddddddd-dddd-dddd-dddd-dddddddddddd', type: 'like', read_at: null, actor: { username: 'lee' } },
      ]);
    }
    throw new Error(`Unexpected URL: ${init.method || 'GET'} ${url}`);
  });

  try {
    const headers = { authorization: 'Bearer valid-token', 'content-type': 'application/json' };
    const response = await fetch(`${server.baseUrl}/api/notifications?limit=2&offset=0`, { headers });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.notifications.length, 2);
    assert.equal(data.unreadCount, 3);
    assert.equal(data.hasMore, true);
    assert.equal(data.nextOffset, 2);
    assert.equal(requests[0].requestUrl.searchParams.get('recipient_id'), `eq.${userId}`);
    assert.equal(requests[0].requestUrl.searchParams.get('limit'), '3');
    assert.equal(requests[1].requestUrl.searchParams.get('read_at'), 'is.null');
    assert.equal(requests[1].init.headers.authorization, 'Bearer valid-token');

    const marked = await fetch(`${server.baseUrl}/api/notifications/${notificationId}/read`, {
      method: 'PATCH',
      headers,
    });
    assert.equal(marked.status, 204);
    assert.equal(requests[2].requestUrl.searchParams.get('recipient_id'), `eq.${userId}`);
    assert.equal(requests[2].requestUrl.searchParams.get('id'), `eq.${notificationId}`);
    assert.equal(requests[2].init.method, 'PATCH');
    assert.equal(JSON.parse(requests[2].init.body).read_at.includes('T'), true);

    const markAll = await fetch(`${server.baseUrl}/api/notifications/read-all`, {
      method: 'PATCH',
      headers,
    });
    assert.equal(markAll.status, 204);
    assert.equal(requests[3].requestUrl.searchParams.get('recipient_id'), `eq.${userId}`);
  } finally {
    await server.close();
  }
});

test('comment replies must target a top-level comment on the same recommendation', async () => {
  const recommendationId = '11111111-1111-1111-1111-111111111111';
  const parentId = '22222222-2222-2222-2222-222222222222';
  const replyId = '33333333-3333-3333-3333-333333333333';
  let insertedComment;
  const server = await startTestServer(async (url, init = {}) => {
    if (url === 'https://test.supabase.co/auth/v1/user') {
      return jsonResponse({ id: 'user-1' });
    }
    if (url.startsWith('https://test.supabase.co/rest/v1/comments')) {
      const query = new URL(url);
      if (init.method === 'POST') {
        insertedComment = JSON.parse(init.body);
        return jsonResponse([{ id: replyId, ...insertedComment }]);
      }
      const parent = query.searchParams.get('id');
      if (parent === `eq.${parentId}`) return jsonResponse([{ id: parentId, parent_comment_id: null }]);
      if (parent === `eq.${replyId}`) return jsonResponse([{ id: replyId, parent_comment_id: parentId }]);
      return jsonResponse([]);
    }
    throw new Error(`Unexpected URL: ${init.method || 'GET'} ${url}`);
  });

  try {
    const headers = { authorization: 'Bearer valid-token', 'content-type': 'application/json' };
    const validReply = await fetch(`${server.baseUrl}/api/recommendations/${recommendationId}/comments`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ content: 'I agree with you.', parentCommentId: parentId }),
    });
    assert.equal(validReply.status, 201);
    assert.equal(insertedComment.parent_comment_id, parentId);
    assert.equal((await validReply.json()).comment.id, replyId);

    const nestedReply = await fetch(`${server.baseUrl}/api/recommendations/${recommendationId}/comments`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ content: 'A reply to a reply.', parentCommentId: replyId }),
    });
    assert.equal(nestedReply.status, 400);

    const crossRecommendation = await fetch(`${server.baseUrl}/api/recommendations/${recommendationId}/comments`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ content: 'A reply to another song.', parentCommentId: '44444444-4444-4444-4444-444444444444' }),
    });
    assert.equal(crossRecommendation.status, 404);
  } finally {
    await server.close();
  }
});
