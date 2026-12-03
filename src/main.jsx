import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { MAX_FAVORITE_GENRES, MUSIC_GENRES } from '../music-genres.js';
import './styles.css';

const SESSION_KEY = 'soundcircle.session';
const SUPABASE_AUTH_STORAGE_KEY = 'soundcircle.supabase.auth';
const SESSION_SYNC_EVENT = 'soundcircle:session';
const NOTIFICATION_CHANGE_EVENT = 'soundcircle:notifications-changed';

const previewPosts = [
  {
    id: 'preview-space-song',
    createdAt: new Date(Date.now() - 18 * 60 * 1000).toISOString(),
    author: { username: 'marisounds', avatar_url: '' },
    song: {
      title: 'Space Song',
      artist: 'Beach House',
      album: 'Depression Cherry',
      release_date: '2015-08-28',
      artwork_url: 'https://is1-ssl.mzstatic.com/image/thumb/Music125/v4/09/e0/d5/09e0d559-0682-f0f0-5e0c-3cd11e3114fd/beachhouse_depressioncherry_2400_300.jpg/300x300bb.jpg',
    },
    explanation: 'I love the dreamy atmosphere of this song. The instrumentals and vocals make it perfect for late-night listening.',
    likesCount: 284,
    commentsCount: 32,
  },
  {
    id: 'preview-japanese-denim',
    createdAt: new Date(Date.now() - 42 * 60 * 1000).toISOString(),
    author: { username: 'juniperfm', avatar_url: '' },
    song: {
      title: 'Japanese Denim',
      artist: 'Daniel Caesar',
      album: "Pilgrim's Paradise",
      release_date: '2016-04-04',
      artwork_url: 'https://is1-ssl.mzstatic.com/image/thumb/Music221/v4/5b/30/8b/5b308b9e-2697-9b38-2586-f3be37cacf80/artwork.jpg/300x300bb.jpg',
    },
    explanation: 'A song that feels like the first warm day of spring. Soft, intimate, and incredibly honest.',
    likesCount: 156,
    commentsCount: 18,
  },
  {
    id: 'preview-from-the-start',
    createdAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    author: { username: 'noahlistens', avatar_url: '' },
    song: {
      title: 'From the Start',
      artist: 'Laufey',
      album: 'Bewitched',
      release_date: '2023-05-11',
      artwork_url: 'https://is1-ssl.mzstatic.com/image/thumb/Music126/v4/8b/8b/20/8b8b2083-c8a3-a1a6-1f9e-a4da5bf45d5d/197188679637.jpg/300x300bb.jpg',
    },
    explanation: 'Bossa nova rhythm, timeless lyrics, and Laufey at her most charming. It brightens any ordinary morning.',
    likesCount: 199,
    commentsCount: 24,
  },
  {
    id: 'preview-pass-the-dutchie',
    createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
    author: { username: 'goldenhour', avatar_url: '' },
    song: {
      title: 'Pass the Dutchie',
      artist: 'Musical Youth',
      album: 'The Youth of Today',
      release_date: '1982-01-01',
      artwork_url: 'https://is1-ssl.mzstatic.com/image/thumb/Music122/v4/99/be/51/99be51d9-08c1-2a51-b298-813cb644e8c8/16UMGIM70815.rgb.jpg/300x300bb.jpg',
    },
    explanation: 'Pure joy in a track. Put this on and every room gets a little more fun.',
    likesCount: 92,
    commentsCount: 11,
  },
];

function readSession() {
  try {
    return JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
  } catch {
    return null;
  }
}

let refreshSessionPromise = null;

async function refreshStoredSession(session) {
  if (!session?.refresh_token) return null;
  if (!refreshSessionPromise) {
    refreshSessionPromise = fetch('/api/auth/refresh', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ refreshToken: session.refresh_token }),
    })
      .then(async (response) => {
        if (!response.ok) return null;
        const nextSession = await response.json().catch(() => null);
        if (!nextSession?.access_token) return null;
        localStorage.setItem(SESSION_KEY, JSON.stringify(nextSession));
        window.dispatchEvent(new CustomEvent(SESSION_SYNC_EVENT, { detail: nextSession }));
        return nextSession;
      })
      .catch(() => null)
      .finally(() => {
        refreshSessionPromise = null;
      });
  }
  return refreshSessionPromise;
}

async function api(path, { session, method = 'GET', body, _retried = false } = {}) {
  const headers = { accept: 'application/json' };
  if (session?.access_token) headers.authorization = `Bearer ${session.access_token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const canAffectNotifications = (
    (method === 'POST' && /^\/api\/(?:recommendations\/[^/]+\/(?:like|comments)|follows\/)/.test(path))
    || (method === 'PATCH' && path.startsWith('/api/notifications/'))
  );
  if (response.status === 204) {
    if (canAffectNotifications) window.dispatchEvent(new Event(NOTIFICATION_CHANGE_EVENT));
    return null;
  }
  const data = await response.json().catch(() => ({}));
  if (response.status === 401 && !_retried && session?.refresh_token && path !== '/api/auth/refresh' && !path.startsWith('/api/auth/login')) {
    const refreshed = await refreshStoredSession(session);
    if (refreshed?.access_token) {
      return api(path, { session: refreshed, method, body, _retried: true });
    }
    localStorage.removeItem(SESSION_KEY);
    window.dispatchEvent(new CustomEvent(SESSION_SYNC_EVENT, { detail: null }));
  }
  if (!response.ok) {
    const error = new Error(data.error || 'Something went wrong. Please try again.');
    error.status = response.status;
    throw error;
  }
  if (canAffectNotifications) window.dispatchEvent(new Event(NOTIFICATION_CHANGE_EVENT));
  return data;
}

function navigate(path) {
  window.history.pushState({}, '', path);
  window.dispatchEvent(new PopStateEvent('popstate'));
  window.scrollTo({ top: 0, behavior: 'auto' });
}

function Link({ to, children, className = '', ...props }) {
  return (
    <a
      href={to}
      className={className}
      onClick={(event) => {
        if (event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && !to.includes('#')) {
          event.preventDefault();
          navigate(to);
        }
      }}
      {...props}
    >
      {children}
    </a>
  );
}

function Icon({ name, size = 20 }) {
  const paths = {
    home: <><path d="m3 10 9-7 9 7" /><path d="M5 9v11h14V9M9 20v-6h6v6" /></>,
    search: <><circle cx="10.8" cy="10.8" r="6.8" /><path d="m16 16 5 5" /></>,
    plus: <><path d="M12 5v14M5 12h14" /></>,
    user: <><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></>,
    users: <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20a6.5 6.5 0 0 1 13 0" /><path d="M16 4.8a3.5 3.5 0 0 1 0 6.7M18 14a6 6 0 0 1 3.5 5.5" /></>,
    heart: <path d="M20.8 8.7c0 4.1-8.8 10.3-8.8 10.3S3.2 12.8 3.2 8.7A4.4 4.4 0 0 1 12 6.3a4.4 4.4 0 0 1 8.8 2.4Z" />,
    bookmark: <><path d="M6 4.5A1.5 1.5 0 0 1 7.5 3h9A1.5 1.5 0 0 1 18 4.5V21l-6-4-6 4Z" /></>,
    message: <><path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5H6l-3 2v-6.5A7.5 7.5 0 1 1 20 11.5Z" /></>,
    share: <><circle cx="18" cy="5" r="3" /><circle cx="6" cy="12" r="3" /><circle cx="18" cy="19" r="3" /><path d="m8.7 10.7 6.6-4.4m-6.6 7 6.6 4.4" /></>,
    bell: <><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9" /><path d="M10 21h4" /></>,
    arrow: <><path d="M5 12h14M13 6l6 6-6 6" /></>,
    music: <><path d="M9 18V5l12-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="16" r="3" /></>,
    close: <><path d="m6 6 12 12M18 6 6 18" /></>,
    check: <path d="m5 12 4 4L19 6" />,
    logout: <><path d="M10 17l5-5-5-5M15 12H3" /><path d="M12 3h7a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-7" /></>,
    eye: <><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z" /><circle cx="12" cy="12" r="3" /></>,
    eyeOff: <><path d="m3 3 18 18" /><path d="M10.6 10.6a2 2 0 0 0 2.8 2.8" /><path d="M9.9 5.2A10.4 10.4 0 0 1 12 5c6.4 0 10 7 10 7a15.7 15.7 0 0 1-3.1 3.9" /><path d="M6.2 6.2C3.5 8 2 12 2 12s3.6 7 10 7a10.7 10.7 0 0 0 4.1-.8" /></>,
  };
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      {paths[name] || paths.music}
    </svg>
  );
}

function GoogleOAuthLogo() {
  return (
    <svg className="oauth-logo" aria-hidden="true" viewBox="0 0 24 24">
      <path fill="#4285F4" d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.51h6.47a5.53 5.53 0 0 1-2.4 3.63v3.01h3.88c2.27-2.09 3.54-5.17 3.54-8.88Z" />
      <path fill="#34A853" d="M12 24c3.24 0 5.96-1.08 7.95-2.93l-3.88-3.01c-1.08.72-2.46 1.15-4.07 1.15-3.13 0-5.79-2.11-6.74-4.95H1.25v3.1A12 12 0 0 0 12 24Z" />
      <path fill="#FBBC05" d="M5.26 14.26a7.21 7.21 0 0 1 0-4.52v-3.1H1.25a12 12 0 0 0 0 10.72l4.01-3.1Z" />
      <path fill="#EA4335" d="M12 4.77c1.77 0 3.35.61 4.6 1.8l3.45-3.45C17.95 1.13 15.23 0 12 0A12 12 0 0 0 1.25 6.64l4.01 3.1C6.21 6.88 8.87 4.77 12 4.77Z" />
    </svg>
  );
}

function Avatar({ profile, size = 'normal' }) {
  const [failed, setFailed] = useState(false);
  const username = profile?.username || 'listener';
  useEffect(() => setFailed(false), [profile?.avatar_url]);
  if (profile?.avatar_url && !failed) {
    return <img className={`avatar avatar-${size}`} src={profile.avatar_url} alt="" onError={() => setFailed(true)} />;
  }
  return <span className={`avatar avatar-${size} avatar-fallback`} aria-hidden="true">{username.slice(0, 1).toUpperCase()}</span>;
}

function Artwork({ src, alt, className = '' }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  if (src && !failed) {
    return <img className={className} src={src} alt={alt} loading="lazy" onError={() => setFailed(true)} />;
  }
  return <div className={`${className} artwork-placeholder`} role="img" aria-label={alt || 'Song artwork unavailable'}><Icon name="music" size={28} /></div>;
}

function relativeTime(value) {
  const minutes = Math.max(1, Math.floor((Date.now() - new Date(value).getTime()) / 60000));
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function NotificationBell({ session, route }) {
  const [unreadCount, setUnreadCount] = useState(0);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!session) {
      setUnreadCount(0);
      setError('');
      return undefined;
    }

    let active = true;
    const refresh = () => {
      api('/api/notifications?limit=1', { session })
        .then((data) => {
          if (!active) return;
          setUnreadCount(data.unreadCount);
          setError('');
        })
        .catch((requestError) => {
          if (!active) return;
          setError(requestError.message);
        });
    };
    refresh();
    window.addEventListener(NOTIFICATION_CHANGE_EVENT, refresh);
    const timer = window.setInterval(refresh, 60_000);
    return () => {
      active = false;
      window.removeEventListener(NOTIFICATION_CHANGE_EVENT, refresh);
      window.clearInterval(timer);
    };
  }, [session, route]);

  if (!session) return null;
  const label = error
    ? 'Notifications unavailable'
    : unreadCount > 0
      ? `Notifications, ${unreadCount} unread`
      : 'Notifications';
  return (
    <Link to="/notifications" className={`notification-bell${error ? ' has-error' : ''}`} aria-label={label} title={error || label}>
      <Icon name="bell" size={19} />
      {error ? <span className="notification-count notification-error-count">!</span>
        : unreadCount > 0 && <span className="notification-count">{unreadCount > 99 ? '99+' : unreadCount}</span>}
    </Link>
  );
}

async function sharePageLink(url, title) {
  if (navigator.share) {
    await navigator.share({ title, url });
    return 'Share dialog opened.';
  }
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(url);
    return 'Link copied to clipboard.';
  }
  throw new Error('Sharing is unavailable in this browser. Copy the page URL to share it.');
}

function previewFor(id) {
  return previewPosts.find((post) => post.id === id);
}

function App() {
  const [route, setRoute] = useState(`${window.location.pathname}${window.location.search}`);
  const [config, setConfig] = useState(null);
  const [session, setSession] = useState(readSession);
  const [profile, setProfile] = useState(null);
  const [globalNotice, setGlobalNotice] = useState('');
  const [supabaseClient, setSupabaseClient] = useState(null);

  useEffect(() => {
    const updateRoute = () => setRoute(`${window.location.pathname}${window.location.search}`);
    window.addEventListener('popstate', updateRoute);
    return () => window.removeEventListener('popstate', updateRoute);
  }, []);

  useEffect(() => {
    const syncSession = (event) => setSession(event.detail?.access_token ? event.detail : null);
    window.addEventListener(SESSION_SYNC_EVENT, syncSession);
    return () => window.removeEventListener(SESSION_SYNC_EVENT, syncSession);
  }, []);

  useEffect(() => {
    api('/api/config')
      .then(setConfig)
      .catch((error) => setConfig({ supabaseConfigured: false, configError: error.message }));
  }, []);

  useEffect(() => {
    if (!session?.access_token) {
      setProfile(null);
      return;
    }
    api('/api/auth/me', { session })
      .then((data) => setProfile(data.profile))
      .catch((error) => {
        if (error.status === 401) {
          localStorage.removeItem(SESSION_KEY);
          setSession(null);
          setProfile(null);
        }
        setGlobalNotice(error.message);
      });
  }, [session]);

  const notify = useCallback((message) => {
    setGlobalNotice(message);
    window.clearTimeout(notify.timeout);
    notify.timeout = window.setTimeout(() => setGlobalNotice(''), 4500);
  }, []);

  useEffect(() => {
    if (!config?.supabaseUrl || !config?.supabaseAnonKey) return undefined;
    let active = true;
    import('@supabase/supabase-js')
      .then(({ createClient }) => {
        if (active) {
          setSupabaseClient(createClient(config.supabaseUrl, config.supabaseAnonKey, {
            auth: { storageKey: SUPABASE_AUTH_STORAGE_KEY },
          }));
        }
      })
      .catch((error) => { if (active) notify(`Could not load social sign-in: ${error.message}`); });
    return () => { active = false; };
  }, [config?.supabaseUrl, config?.supabaseAnonKey, notify]);

  const signedIn = useCallback((nextSession, nextProfile) => {
    if (nextSession?.access_token) localStorage.setItem(SESSION_KEY, JSON.stringify(nextSession));
    setSession(nextSession?.access_token ? nextSession : null);
    if (nextProfile) setProfile(nextProfile);
    setGlobalNotice('');
  }, []);

  useEffect(() => {
    if (!supabaseClient) return undefined;
    const { data: { subscription } } = supabaseClient.auth.onAuthStateChange((event, nextSession) => {
      if (event === 'SIGNED_OUT') {
        localStorage.removeItem(SESSION_KEY);
        setSession(null);
        setProfile(null);
      } else if (nextSession?.access_token) {
        localStorage.setItem(SESSION_KEY, JSON.stringify(nextSession));
        setSession(nextSession);
      }
    });
    return () => subscription.unsubscribe();
  }, [supabaseClient]);

  useEffect(() => {
    if (route.split('?')[0] !== '/auth/callback' || !config) return;
    if (!config.supabaseUrl || !config.supabaseAnonKey) {
      notify('Social sign-in is unavailable because Supabase is not configured.');
      navigate('/login');
      return;
    }
    if (!supabaseClient) return;

    let active = true;
    supabaseClient.auth.getSession()
      .then(async ({ data, error }) => {
        if (error) throw error;
        if (!data.session?.access_token) throw new Error('The identity provider did not return a signed-in session.');
        const current = await api('/api/auth/me', { session: data.session });
        if (!active) return;
        signedIn(data.session, current.profile);
        navigate('/home');
      })
      .catch((error) => {
        if (!active) return;
        notify(error.message);
        navigate('/login');
      });

    return () => { active = false; };
  }, [route, config, supabaseClient, signedIn, notify]);

  const signedOut = useCallback(async () => {
    try {
      const { data: { session: providerSession }, error: sessionError } = supabaseClient
        ? await supabaseClient.auth.getSession()
        : { data: { session: null }, error: null };
      if (sessionError) throw sessionError;
      if (providerSession?.access_token && providerSession.access_token === session?.access_token) {
        const { error } = await supabaseClient.auth.signOut();
        if (error) throw error;
      } else if (session?.access_token) {
        await api('/api/auth/logout', { method: 'POST', session });
      }
    } catch (error) {
      notify(error.message);
    } finally {
      localStorage.removeItem(SESSION_KEY);
      setSession(null);
      setProfile(null);
      navigate('/home');
    }
  }, [session, supabaseClient, notify]);

  const [pathname, search] = route.split('?');
  const params = new URLSearchParams(search || '');
  const pageProps = { config, session, profile, notify, onSignedIn: signedIn, onProfileChange: setProfile, onLogout: signedOut, supabaseClient };
  let page;

  if (pathname === '/login' || pathname === '/signup') {
    page = <AuthPage mode={pathname.slice(1)} {...pageProps} />;
  } else if (pathname === '/auth/callback') {
    page = <main className="auth-page oauth-callback"><p role="status">Completing sign in…</p></main>;
  } else if (pathname === '/') {
    page = <LandingPage config={config} />;
  } else if (pathname === '/search' || pathname === '/people') {
    page = <SearchPage key={route} initialQuery={params.get('q') || ''} initialMode={pathname === '/people' ? 'people' : params.get('type')} {...pageProps} />;
  } else if (pathname === '/create') {
    page = <CreatePage {...pageProps} />;
  } else if (pathname === '/discover') {
    page = <DiscoverPage {...pageProps} />;
  } else if (pathname === '/notifications') {
    page = <NotificationsPage {...pageProps} />;
  } else if (pathname === '/following') {
    page = <FollowingPage {...pageProps} />;
  } else if (pathname === '/saved') {
    page = <SavedPage {...pageProps} />;
  } else if (pathname === '/profile') {
    page = <ProfilePage {...pageProps} />;
  } else if (pathname.startsWith('/collections/')) {
    page = <CollectionPage id={decodeURIComponent(pathname.slice('/collections/'.length))} {...pageProps} />;
  } else if (pathname.startsWith('/users/')) {
    page = <PublicProfilePage username={decodeURIComponent(pathname.slice('/users/'.length))} {...pageProps} />;
  } else if (pathname.startsWith('/song/')) {
    page = <SongDetailPage id={decodeURIComponent(pathname.slice('/song/'.length))} {...pageProps} />;
  } else {
    page = <CommunityPage {...pageProps} />;
  }

  const standalone = pathname === '/' || pathname === '/login' || pathname === '/signup' || pathname === '/auth/callback';
  return (
    <>
      {standalone ? page : (
        <AppShell profile={profile} session={session} onLogout={signedOut} onNotify={notify}>
          {page}
        </AppShell>
      )}
      {globalNotice && <div className="toast" role="status">{globalNotice}</div>}
    </>
  );
}

function AppShell({ children, profile, session, onLogout }) {
  const [searchText, setSearchText] = useState('');
  const searchInputRef = useRef(null);

  useEffect(() => {
    function handleShortcut(event) {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return;
      const active = document.activeElement;
      const tag = active?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || active?.isContentEditable) return;
      event.preventDefault();
      searchInputRef.current?.focus();
    }
    window.addEventListener('keydown', handleShortcut);
    return () => window.removeEventListener('keydown', handleShortcut);
  }, []);

  function search(event) {
    event.preventDefault();
    const value = searchText.trim();
    if (value) navigate(`/search?q=${encodeURIComponent(value)}`);
  }

  return (
    <div className="app-shell">
      <aside className="desktop-sidebar">
        <Link to="/home" className="brand">
          <span className="brand-mark"><Icon name="music" size={21} /></span>
          <span>Sound<span className="brand-accent">Circle</span></span>
        </Link>
        <div className="sidebar-label">YOUR SPACE</div>
        <nav className="side-nav" aria-label="Main navigation">
          <Link to="/home" className={window.location.pathname === '/home' ? 'nav-item active' : 'nav-item'}><Icon name="home" />Home</Link>
          <Link to="/discover" className={window.location.pathname === '/discover' ? 'nav-item active' : 'nav-item'}><Icon name="music" />Discover</Link>
          <Link to="/search" className={window.location.pathname === '/search' || window.location.pathname === '/people' ? 'nav-item active' : 'nav-item'}><Icon name="search" />Search</Link>
          <Link to="/following" className={window.location.pathname === '/following' ? 'nav-item active' : 'nav-item'}><Icon name="users" />Following</Link>
          <Link to="/saved" className={window.location.pathname === '/saved' ? 'nav-item active' : 'nav-item'}><Icon name="bookmark" />Music library</Link>
          <Link to="/profile" className={window.location.pathname === '/profile' ? 'nav-item active' : 'nav-item'}><Icon name="user" />Profile</Link>
        </nav>
        <div className="sidebar-create">
          <p>Have a song in mind?</p>
          <Link to="/create" className="button button-primary button-wide"><Icon name="plus" size={18} /> Share a song</Link>
        </div>
        <div className="sidebar-bottom">
          {session ? (
            <>
              <Link to="/profile" className="account-mini">
                <Avatar profile={profile} />
                <span className="account-mini-text"><strong>{profile?.username || 'Your profile'}</strong><small>View profile</small></span>
              </Link>
              <button className="icon-button logout-button" type="button" onClick={onLogout} aria-label="Log out" title="Log out"><Icon name="logout" size={18} /></button>
            </>
          ) : (
            <div className="sidebar-auth">
              <span className="muted small">Find your music people.</span>
              <Link to="/login" className="text-link">Log in or join <Icon name="arrow" size={15} /></Link>
            </div>
          )}
        </div>
      </aside>

      <div className="workspace">
        <header className="topbar">
          <Link to="/home" className="mobile-brand"><span className="brand-mark"><Icon name="music" size={19} /></span>SoundCircle</Link>
          <form className="global-search" onSubmit={search} role="search">
            <Icon name="search" size={19} />
            <input ref={searchInputRef} aria-label="Search songs" placeholder="Search songs by title, artist, or album" value={searchText} onChange={(event) => setSearchText(event.target.value)} />
            <kbd>/</kbd>
          </form>
          {session && <NotificationBell session={session} route={window.location.pathname} />}
          {session ? <Link to="/profile" className="topbar-profile" aria-label="Your profile"><Avatar profile={profile} size="small" /></Link> : <Link to="/login" className="topbar-login">Log in</Link>}
        </header>
        <div className="main-grid">
          <main className="main-content">{children}</main>
          <aside className="right-rail">
            <div className="rail-card rail-feature">
              <span className="eyebrow">A LITTLE ABOUT US</span>
              <h3>Good songs travel further when shared.</h3>
              <p>SoundCircle is about the people and stories behind the music you discover.</p>
            </div>
            <div className="rail-card">
              <span className="eyebrow">THE MVP PROMISE</span>
              <ul className="promise-list">
                <li><Icon name="check" size={16} />One song per recommendation</li>
                <li><Icon name="check" size={16} />A real person, a real reason</li>
                <li><Icon name="check" size={16} />No audio hosted or streamed here</li>
              </ul>
            </div>
            <p className="rail-footer">Discover music. Share your favorites. Find your people.</p>
          </aside>
        </div>
      </div>

      <nav className="mobile-nav" aria-label="Mobile navigation">
        <Link to="/home" className={window.location.pathname === '/home' ? 'mobile-nav-item active' : 'mobile-nav-item'}><Icon name="home" size={21} /><span>Home</span></Link>
        <Link to="/discover" className={window.location.pathname === '/discover' ? 'mobile-nav-item active' : 'mobile-nav-item'}><Icon name="music" size={21} /><span>Discover</span></Link>
        <Link to="/search" className={window.location.pathname === '/search' || window.location.pathname === '/people' ? 'mobile-nav-item active' : 'mobile-nav-item'}><Icon name="search" size={21} /><span>Search</span></Link>
        <Link to="/create" className="mobile-create" aria-label="Share a song"><Icon name="plus" size={23} /></Link>
        <Link to="/following" className={window.location.pathname === '/following' ? 'mobile-nav-item active' : 'mobile-nav-item'}><Icon name="users" size={21} /><span>Following</span></Link>
        <Link to={session ? '/profile' : '/login'} className={window.location.pathname === '/profile' ? 'mobile-nav-item active' : 'mobile-nav-item'}><Icon name="user" size={21} /><span>Profile</span></Link>
      </nav>
    </div>
  );
}

function SectionHeading({ eyebrow, title, description, action }) {
  return (
    <div className="section-heading">
      <div>
        {eyebrow && <div className="eyebrow">{eyebrow}</div>}
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {action}
    </div>
  );
}

function ConfigNotice({ config }) {
  if (config?.supabaseConfigured) return null;
  return (
    <div className="setup-notice">
      <span className="setup-dot" />
      <div><strong>Preview mode</strong><span>Connect Supabase to enable accounts, posting, likes, and comments.</span></div>
      <Link to="/#setup" className="setup-link">Setup</Link>
    </div>
  );
}

function useRecommendationSave(setPosts, session, notify) {
  return useCallback(async (post) => {
    if (!session) {
      notify('Sign in to save a recommendation.');
      navigate('/login');
      return;
    }
    const saved = !post.saved;
    setPosts((current) => current.map((item) => item.id === post.id ? { ...item, saved } : item));
    try {
      await api(`/api/recommendations/${post.id}/save`, { method: saved ? 'POST' : 'DELETE', session });
    } catch (requestError) {
      setPosts((current) => current.map((item) => item.id === post.id ? { ...item, saved: !saved } : item));
      notify(requestError.message);
    }
  }, [setPosts, session, notify]);
}

function NotificationsPage({ config, session }) {
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [state, setState] = useState('loading');
  const [error, setError] = useState('');
  const [hasMore, setHasMore] = useState(false);
  const [nextOffset, setNextOffset] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [busy, setBusy] = useState('');

  useEffect(() => {
    if (!session || !config?.supabaseConfigured) {
      setState('ready');
      setNotifications([]);
      return undefined;
    }

    let active = true;
    setState('loading');
    api('/api/notifications?limit=20&offset=0', { session })
      .then((data) => {
        if (!active) return;
        setNotifications(data.notifications);
        setUnreadCount(data.unreadCount);
        setHasMore(data.hasMore);
        setNextOffset(data.nextOffset);
        setState('ready');
        setError('');
      })
      .catch((requestError) => {
        if (!active) return;
        setError(requestError.message);
        setState('error');
      });
    return () => { active = false; };
  }, [config?.supabaseConfigured, session]);

  async function markAsRead(id) {
    const notification = notifications.find((item) => item.id === id);
    if (!notification || notification.read_at) return true;
    setBusy(id);
    try {
      await api(`/api/notifications/${id}/read`, { method: 'PATCH', session });
      setNotifications((current) => current.map((item) => (
        item.id === id ? { ...item, read_at: new Date().toISOString() } : item
      )));
      setUnreadCount((current) => Math.max(0, current - 1));
      setError('');
      return true;
    } catch (requestError) {
      setError(requestError.message);
      return false;
    } finally {
      setBusy('');
    }
  }

  async function markAllAsRead() {
    setBusy('all');
    try {
      await api('/api/notifications/read-all', { method: 'PATCH', session });
      const readAt = new Date().toISOString();
      setNotifications((current) => current.map((item) => ({ ...item, read_at: item.read_at || readAt })));
      setUnreadCount(0);
      setError('');
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy('');
    }
  }

  async function loadMore() {
    setLoadingMore(true);
    try {
      const data = await api(`/api/notifications?limit=20&offset=${nextOffset}`, { session });
      setNotifications((current) => [...current, ...data.notifications]);
      setUnreadCount(data.unreadCount);
      setHasMore(data.hasMore);
      setNextOffset(data.nextOffset);
      setError('');
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setLoadingMore(false);
    }
  }

  function openNotification(notification) {
    const destination = notification.type === 'follow' && notification.actor?.username
      ? `/users/${encodeURIComponent(notification.actor.username)}`
      : notification.recommendation?.id
        ? `/song/${notification.recommendation.id}`
        : '/notifications';
    void (async () => {
      if (await markAsRead(notification.id)) navigate(destination);
    })();
  }

  function notificationMessage(notification) {
    const username = notification.actor?.username || 'A listener';
    if (notification.type === 'like') return `${username} liked your song recommendation`;
    if (notification.type === 'comment') return `${username} commented on your recommendation`;
    if (notification.type === 'reply') return `${username} replied to your comment`;
    return `${username} followed you`;
  }

  if (!session) {
    return (
      <>
        <SectionHeading eyebrow="YOUR CIRCLE" title="Notifications" description="Keep up with the listeners and songs in your circle." />
        <div className="empty-state"><h3>Sign in to see notifications</h3><p>Likes, comments, replies, and new followers will show up here.</p><Link to="/login" className="button button-primary">Log in</Link></div>
      </>
    );
  }

  if (state === 'loading') return <div className="loading-stack"><div className="skeleton-card" /></div>;

  return (
    <>
      <SectionHeading
        eyebrow="YOUR CIRCLE"
        title="Notifications"
        description={unreadCount ? `${unreadCount} unread update${unreadCount === 1 ? '' : 's'} from your community.` : 'You’re all caught up.'}
        action={unreadCount > 0 && <button type="button" className="button button-secondary button-small" onClick={markAllAsRead} disabled={busy !== ''}>{busy === 'all' ? 'Updating…' : 'Mark all as read'}</button>}
      />
      {error && state !== 'error' && <div className="inline-error" role="alert">{error}</div>}
      {!config?.supabaseConfigured && <ConfigNotice config={config} />}
      {state === 'error' && <div className="empty-state"><h3>Couldn’t load notifications</h3><p>{error}</p></div>}
      {state === 'ready' && config?.supabaseConfigured && !notifications.length && <div className="empty-state"><h3>No notifications yet</h3><p>Likes, comments, replies, and new followers will show up here.</p></div>}
      {notifications.length > 0 && (
        <div className="notification-list" aria-label="Recent notifications">
          {notifications.map((notification) => {
            const song = notification.recommendation?.songs;
            return (
              <article className={`notification-item${notification.read_at ? ' is-read' : ' is-unread'}`} key={notification.id}>
                <Avatar profile={notification.actor} size="small" />
                <button type="button" className="notification-open" onClick={() => openNotification(notification)}>
                  <strong>{notificationMessage(notification)}</strong>
                  {song?.title && <span>{song.title}{song.artist ? ` · ${song.artist}` : ''}</span>}
                  <time dateTime={notification.created_at}>{relativeTime(notification.created_at)}</time>
                </button>
                {!notification.read_at && <button type="button" className="notification-mark-read" onClick={() => markAsRead(notification.id)} disabled={busy !== ''}>{busy === notification.id ? 'Saving…' : 'Mark read'}</button>}
              </article>
            );
          })}
        </div>
      )}
      {hasMore && <div className="load-more-wrap"><button type="button" className="button button-secondary" onClick={loadMore} disabled={loadingMore}>{loadingMore ? 'Loading…' : 'Load more'}</button></div>}
    </>
  );
}

function CommunityPage({ config, session, notify }) {
  const [feed, setFeed] = useState('latest');
  const feedRef = useRef(feed);
  feedRef.current = feed;
  const [posts, setPosts] = useState([]);
  const [state, setState] = useState('loading');
  const [error, setError] = useState('');
  const [hasMore, setHasMore] = useState(false);
  const [nextOffset, setNextOffset] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    if (!config) return;
    let active = true;
    setError('');
    setLoadingMore(false);
    if (!config.supabaseConfigured) {
      setPosts(feed === 'latest' ? previewPosts.map((post) => ({ ...post, preview: true })) : []);
      setHasMore(false);
      setNextOffset(0);
      setState(feed === 'latest' ? 'preview' : 'ready');
      return () => { active = false; };
    }
    if (feed === 'for-you' && !session) {
      setPosts([]);
      setHasMore(false);
      setNextOffset(0);
      setState('ready');
      return () => { active = false; };
    }
    setState('loading');
    setPosts([]);
    setHasMore(false);
    setNextOffset(0);
    const endpoint = feed === 'for-you' ? '/api/recommendations/for-you' : '/api/recommendations';
    api(`${endpoint}?limit=20&offset=0`, { session })
      .then((data) => {
        if (!active) return;
        setPosts(data.recommendations);
        setHasMore(Boolean(data.hasMore));
        setNextOffset(data.nextOffset ?? data.recommendations.length);
        setState('ready');
      })
      .catch((requestError) => { if (active) { setError(requestError.message); setState('error'); } });
    return () => { active = false; };
  }, [config, session, feed]);

  const toggleSave = useRecommendationSave(setPosts, session, notify);

  async function loadMore() {
    const requestedFeed = feed;
    setLoadingMore(true);
    try {
      const endpoint = requestedFeed === 'for-you' ? '/api/recommendations/for-you' : '/api/recommendations';
      const data = await api(`${endpoint}?limit=20&offset=${nextOffset}`, { session });
      if (feedRef.current === requestedFeed) {
        setPosts((current) => [...current, ...data.recommendations]);
        setHasMore(Boolean(data.hasMore));
        setNextOffset(data.nextOffset ?? (nextOffset + data.recommendations.length));
      }
    } catch (requestError) {
      if (feedRef.current === requestedFeed) notify(requestError.message);
    } finally {
      if (feedRef.current === requestedFeed) setLoadingMore(false);
    }
  }

  async function toggleLike(post) {
    if (!session) {
      notify('Sign in to like a recommendation.');
      navigate('/login');
      return;
    }
    const liked = !post.liked;
    setPosts((current) => current.map((item) => item.id === post.id
      ? { ...item, liked, likesCount: Math.max(0, item.likesCount + (liked ? 1 : -1)) }
      : item));
    try {
      await api(`/api/recommendations/${post.id}/like`, { method: liked ? 'POST' : 'DELETE', session });
    } catch (requestError) {
      setPosts((current) => current.map((item) => item.id === post.id
        ? { ...item, liked: !liked, likesCount: Math.max(0, item.likesCount + (liked ? -1 : 1)) }
        : item));
      notify(requestError.message);
    }
  }

  return (
    <>
      <ConfigNotice config={config} />
      <div className="feed-intro">
        <div>
          <span className="eyebrow">YOUR COMMUNITY, ON REPEAT</span>
          <h1>Discover a song.<br /><span>Find a story.</span></h1>
          <p>Good music finds its way around. Start with someone else’s favorite.</p>
        </div>
        <Link to="/create" className="button button-primary"><Icon name="plus" size={18} /> Share a song</Link>
      </div>

      <div className="feed-section-title">
        <div>
          <h2>{feed === 'for-you' ? 'For you' : 'Latest'}</h2>
          <p>{feed === 'for-you'
            ? 'Songs shaped by the people and artists you enjoy.'
            : 'One song, one reason, shared by a person.'}</p>
        </div>
        {state === 'ready' && <span className="live-label"><span /> {feed === 'for-you' ? 'Personalized' : 'Latest'}</span>}
      </div>

      <div className="search-tabs" role="group" aria-label="Recommendation feed">
        <button type="button" className={`search-tab${feed === 'for-you' ? ' active' : ''}`} aria-pressed={feed === 'for-you'} onClick={() => setFeed('for-you')}>For You</button>
        <button type="button" className={`search-tab${feed === 'latest' ? ' active' : ''}`} aria-pressed={feed === 'latest'} onClick={() => setFeed('latest')}>Latest</button>
      </div>

      {state === 'loading' && <div className="loading-stack" aria-label="Loading recommendations"><div className="skeleton-card" /><div className="skeleton-card" /></div>}
      {state === 'error' && <div className="inline-error" role="alert"><strong>Couldn’t load {feed === 'for-you' ? 'your recommendations' : 'the community feed'}.</strong><span>{error}</span><button className="button button-secondary" onClick={() => window.location.reload()}>Try again</button></div>}
      {state === 'ready' && feed === 'for-you' && !session && <div className="empty-state"><div className="empty-icon"><Icon name="music" size={28} /></div><h3>Sign in for your picks.</h3><p>Like and save recommendations or follow listeners to shape a feed around your music community.</p><Link to="/login" className="button button-primary">Sign in</Link></div>}
      {(state === 'preview' || state === 'ready') && posts.length === 0 && !(feed === 'for-you' && !session) && (
        <div className="empty-state">
          <div className="empty-icon"><Icon name="music" size={28} /></div>
          <h3>{feed === 'for-you' ? 'Your picks are warming up.' : 'Your community starts here.'}</h3>
          <p>{feed === 'for-you'
            ? 'Like or save songs and follow listeners to help us find recommendations that fit you.'
            : 'Be the first to share a song and tell everyone why it matters to you.'}</p>
          <Link to={feed === 'for-you' ? '/people' : '/create'} className="button button-primary">{feed === 'for-you' ? 'Find listeners' : 'Recommend a song'}</Link>
        </div>
      )}
      {(state === 'preview' || state === 'ready') && posts.map((post) => <RecommendationCard key={post.id} post={post} onLike={() => toggleLike(post)} onSave={() => toggleSave(post)} />)}
      {state === 'ready' && hasMore && <div className="load-more-wrap"><button type="button" className="button button-secondary" onClick={loadMore} disabled={loadingMore}>{loadingMore ? 'Loading…' : 'Load more recommendations'}</button></div>}
      {state === 'preview' && <p className="preview-caption">Sample recommendations · Preview content</p>}
    </>
  );
}

function DiscoverPage({ config, session, notify }) {
  const queryKeyRef = useRef('');
  const [sort, setSort] = useState('trending');
  const [genre, setGenre] = useState('');
  const [posts, setPosts] = useState([]);
  const [state, setState] = useState('loading');
  const [error, setError] = useState('');
  const [hasMore, setHasMore] = useState(false);
  const [nextOffset, setNextOffset] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const [surprisePosts, setSurprisePosts] = useState([]);
  const [surpriseBusy, setSurpriseBusy] = useState(false);
  const [surpriseError, setSurpriseError] = useState('');
  queryKeyRef.current = JSON.stringify([sort, genre, session?.access_token || '', retryCount]);

  useEffect(() => {
    if (!config) return undefined;
    let active = true;
    setError('');
    setLoadingMore(false);
    setPosts([]);
    setHasMore(false);
    setNextOffset(0);
    setSurprisePosts([]);
    setSurpriseBusy(false);
    setSurpriseError('');
    if (!config.supabaseConfigured) {
      setPosts(previewPosts.map((post) => ({ ...post, preview: true })));
      setState('preview');
      return () => { active = false; };
    }

    setState('loading');
    const params = new URLSearchParams({ sort, limit: '20', offset: '0' });
    if (genre) params.set('genre', genre);
    api(`/api/discover?${params}`, { session })
      .then((data) => {
        if (!active) return;
        setPosts(data.recommendations);
        setHasMore(Boolean(data.hasMore));
        setNextOffset(data.nextOffset ?? data.recommendations.length);
        setState('ready');
      })
      .catch((requestError) => {
        if (active) {
          setError(requestError.message);
          setState('error');
        }
      });
    return () => { active = false; };
  }, [config, session, sort, genre, retryCount]);

  const setAllPosts = useCallback((updater) => {
    setPosts(updater);
    setSurprisePosts(updater);
  }, []);
  const toggleSave = useRecommendationSave(setAllPosts, session, notify);

  async function loadMore() {
    const requestKey = queryKeyRef.current;
    setLoadingMore(true);
    try {
      const params = new URLSearchParams({ sort, limit: '20', offset: String(nextOffset) });
      if (genre) params.set('genre', genre);
      const data = await api(`/api/discover?${params}`, { session });
      if (queryKeyRef.current === requestKey) {
        setPosts((current) => [...current, ...data.recommendations]);
        setHasMore(Boolean(data.hasMore));
        setNextOffset(data.nextOffset ?? (nextOffset + data.recommendations.length));
      }
    } catch (requestError) {
      if (queryKeyRef.current === requestKey) notify(requestError.message);
    } finally {
      if (queryKeyRef.current === requestKey) setLoadingMore(false);
    }
  }

  async function toggleLike(post) {
    if (!session) {
      notify('Sign in to like a recommendation.');
      navigate('/login');
      return;
    }
    const liked = !post.liked;
    const updateLists = (updater) => {
      setPosts((current) => current.map((item) => item.id === post.id ? updater(item) : item));
      setSurprisePosts((current) => current.map((item) => item.id === post.id ? updater(item) : item));
    };
    const updateLike = (item, value) => ({
      ...item,
      liked: value,
      likesCount: Math.max(0, (item.likesCount || 0) + (value ? 1 : -1)),
    });
    updateLists((item) => updateLike(item, liked));
    try {
      await api(`/api/recommendations/${post.id}/like`, { method: liked ? 'POST' : 'DELETE', session });
    } catch (requestError) {
      updateLists((item) => updateLike(item, !liked));
      notify(requestError.message);
    }
  }

  async function surpriseMe() {
    const requestKey = queryKeyRef.current;
    setSurpriseBusy(true);
    setSurpriseError('');
    setSurprisePosts([]);
    try {
      const params = new URLSearchParams();
      if (genre) params.set('genre', genre);
      const query = params.toString();
      const data = await api(`/api/discover/random${query ? `?${query}` : ''}`, { session });
      if (queryKeyRef.current === requestKey) {
        setSurprisePosts(data.recommendation ? [data.recommendation] : []);
        if (!data.recommendation) setSurpriseError('No recommendations match this genre yet.');
      }
    } catch (requestError) {
      if (queryKeyRef.current === requestKey) setSurpriseError(requestError.message);
    } finally {
      if (queryKeyRef.current === requestKey) setSurpriseBusy(false);
    }
  }

  const sortLabels = { trending: 'Trending', latest: 'Latest', underrated: 'Underrated' };

  return (
    <>
      <ConfigNotice config={config} />
      <SectionHeading
        eyebrow="DISCOVER"
        title="Find your next favorite"
        description="Explore songs shared by the community, or let us pick one for you."
        action={<button type="button" className="button button-primary discover-surprise-button" onClick={surpriseMe} disabled={state !== 'ready' || surpriseBusy}><Icon name="music" size={17} />{surpriseBusy ? 'Finding…' : 'Surprise me'}</button>}
      />
      <div className="discover-controls">
        <div className="search-tabs" role="group" aria-label="Discover feed">
          {Object.entries(sortLabels).map(([value, label]) => (
            <button key={value} type="button" className={`search-tab${sort === value ? ' active' : ''}`} aria-pressed={sort === value} onClick={() => setSort(value)} disabled={state === 'preview'}>{label}</button>
          ))}
        </div>
        <label className="discover-genre">
          <span>Genre</span>
          <select className="discover-genre-select" value={genre} onChange={(event) => setGenre(event.target.value)} disabled={state === 'preview'}>
            <option value="">All genres</option>
            {MUSIC_GENRES.map((option) => <option key={option} value={option}>{option}</option>)}
          </select>
        </label>
      </div>

      {surpriseBusy && <p className="discover-status" role="status">Finding a song for you…</p>}
      {surpriseError && <p className="discover-error" role="alert">{surpriseError}</p>}
      {surprisePosts.map((post) => <RecommendationCard key={`surprise-${post.id}`} post={post} onLike={() => toggleLike(post)} onSave={() => toggleSave(post)} />)}

      <div className="feed-section-title">
        <div><h2>{genre ? `${sortLabels[sort]} in ${genre}` : sortLabels[sort]}</h2><p>{sort === 'trending' ? 'Most liked and discussed in the last seven days.' : sort === 'underrated' ? 'Recommendations with less recent engagement, surfaced first.' : 'The newest recommendations from the community.'}</p></div>
        {state === 'ready' && <span className="live-label"><span /> Community picks</span>}
      </div>
      {state === 'loading' && <div className="loading-stack" aria-label="Loading discovery recommendations"><div className="skeleton-card" /><div className="skeleton-card" /></div>}
      {state === 'error' && <div className="inline-error" role="alert"><strong>Couldn’t load Discover.</strong><span>{error}</span><button className="button button-secondary" onClick={() => setRetryCount((count) => count + 1)}>Try again</button></div>}
      {state === 'ready' && posts.length === 0 && <div className="empty-state"><div className="empty-icon"><Icon name="music" size={28} /></div><h3>No recommendations found.</h3><p>Try another genre, or be the first to share a song with the community.</p><Link to="/create" className="button button-primary">Recommend a song</Link></div>}
      {(state === 'ready' || state === 'preview') && posts.map((post) => <RecommendationCard key={post.id} post={post} onLike={post.preview ? undefined : () => toggleLike(post)} onSave={post.preview ? undefined : () => toggleSave(post)} />)}
      {state === 'ready' && hasMore && <div className="load-more-wrap"><button type="button" className="button button-secondary" onClick={loadMore} disabled={loadingMore}>{loadingMore ? 'Loading…' : 'Load more recommendations'}</button></div>}
      {state === 'preview' && <p className="preview-caption">Sample recommendations · Connect Supabase to use discovery filters</p>}
    </>
  );
}

function songListeningLinks(song) {
  const query = [song.title, song.artist].filter(Boolean).join(' ').trim();
  if (!query) return [];
  return [
    { label: 'Search Apple Music', href: `https://music.apple.com/search?${new URLSearchParams({ term: query })}` },
    { label: 'Search Spotify', href: `https://open.spotify.com/search/${encodeURIComponent(query)}` },
    { label: 'Search YouTube Music', href: `https://music.youtube.com/search?${new URLSearchParams({ q: query })}` },
  ];
}

function RecommendationCard({ post, onLike, onSave }) {
  const [saving, setSaving] = useState(false);
  const [shareStatus, setShareStatus] = useState('');
  const song = post.song || {};
  const author = post.author || {};
  const artwork = song.artwork_url || song.artworkUrl;
  const year = song.release_date ? new Date(song.release_date).getFullYear() : '';

  async function saveRecommendation() {
    setSaving(true);
    try {
      await onSave();
    } finally {
      setSaving(false);
    }
  }

  async function shareRecommendation() {
    try {
      const url = new URL(`/song/${post.id}`, window.location.origin).toString();
      setShareStatus(await sharePageLink(url, song.title || 'SoundCircle song recommendation'));
    } catch (error) {
      if (error.name !== 'AbortError') setShareStatus(error.message);
    }
  }

  return (
    <article className="recommendation-card">
      <div className="recommendation-top">
        <Link to={`/users/${encodeURIComponent(author.username || 'listener')}`} className="author-link">
          <Avatar profile={author} size="small" />
          <span className="author-name">@{author.username || 'listener'}</span>
        </Link>
        <time>{post.preview ? relativeTime(post.createdAt) : relativeTime(post.createdAt)}</time>
      </div>
      <Link to={`/song/${post.id}`} className="song-card-main">
        <div className="artwork-wrap">
          <Artwork className="song-artwork" src={artwork} alt={`${song.title || 'Song'} cover artwork`} />
          <span className="recommendation-tag">SONG PICK</span>
        </div>
        <div className="song-card-info">
          <div className="song-label">RECOMMENDED SONG</div>
          <h3>{song.title || 'Untitled song'}</h3>
          {song.artist && <p className="song-artist">{song.artist}</p>}
          {(song.album || year) && <p className="song-album">{[song.album, year].filter(Boolean).join(' · ')}</p>}
          {song.genre && <p className="song-genre">{song.genre}</p>}
          <blockquote>{post.explanation}</blockquote>
        </div>
      </Link>
      <div className="recommendation-actions">
        {onLike && <>
          <button type="button" className={`action-button ${post.liked ? 'liked' : ''}`} onClick={onLike} disabled={post.preview} aria-label={`${post.liked ? 'Unlike' : 'Like'} ${song.title || 'song recommendation'}`} aria-pressed={Boolean(post.liked)}>
            <Icon name="heart" size={18} /><span>{post.likesCount ?? 0}</span>
          </button>
          <Link to={`/song/${post.id}#comments`} className="action-button" aria-label={`${post.commentsCount ?? 0} comments on ${song.title || 'song recommendation'}`}>
            <Icon name="message" size={18} /><span>{post.commentsCount ?? 0}</span>
          </Link>
        </>}
        {onSave && <button type="button" className={`action-button ${post.saved ? 'saved' : ''}`} onClick={saveRecommendation} disabled={saving || post.preview} aria-label={`${post.saved ? 'Remove' : 'Save'} ${song.title || 'song recommendation'} ${post.saved ? 'from' : 'to'} saved songs`} aria-pressed={Boolean(post.saved)}>
          <Icon name="bookmark" size={18} /><span>{saving ? post.saved ? 'Removing…' : 'Saving…' : post.saved ? 'Saved' : 'Save'}</span>
        </button>}
        {!post.preview && <button type="button" className="action-button" onClick={shareRecommendation}><Icon name="share" size={17} /><span>Share</span></button>}
        <span className="action-spacer" />
        <Link to={`/song/${post.id}`} className="view-details">Read the story <Icon name="arrow" size={16} /></Link>
      </div>
      {shareStatus && <p className="share-status" role="status">{shareStatus}</p>}
    </article>
  );
}

function AuthPage({ mode, config, onSignedIn, supabaseClient }) {
  const isSignup = mode === 'signup';
  const [form, setForm] = useState({ username: '', email: '', password: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [providerBusy, setProviderBusy] = useState('');

  function update(key, value) { setForm((current) => ({ ...current, [key]: value })); }

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const result = await api(`/api/auth/${isSignup ? 'signup' : 'login'}`, {
        method: 'POST',
        body: form,
      });
      if (isSignup && result.confirmationRequired) {
        setMessage('Your account was created. Check your email to verify it, then sign in.');
        return;
      }
      const nextSession = isSignup ? result.session : result;
      if (!nextSession?.access_token) {
        setMessage('Check your email to verify your account, then sign in.');
        return;
      }
      const current = await api('/api/auth/me', { session: nextSession });
      if (supabaseClient) {
        const { error: signOutError } = await supabaseClient.auth.signOut();
        if (signOutError) throw signOutError;
      }
      onSignedIn(nextSession, current.profile);
      navigate('/home');
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function signInWithGoogle() {
    setProviderBusy('google');
    setError('');
    setMessage('');
    try {
      if (!supabaseClient) throw new Error('Social sign-in is unavailable. Check your Supabase configuration.');
      const { error: oauthError } = await supabaseClient.auth.signInWithOAuth({
        provider: 'google',
        options: { redirectTo: `${window.location.origin}/auth/callback` },
      });
      if (oauthError) throw oauthError;
    } catch (requestError) {
      setError(requestError.message);
      setProviderBusy('');
    }
  }

  return (
    <main className="auth-page">
      <div className="auth-brand-row"><Link to="/" className="brand"><span className="brand-mark"><Icon name="music" size={21} /></span><span>Sound<span className="brand-accent">Circle</span></span></Link><Link to="/home" className="auth-explore">Explore the community <Icon name="arrow" size={15} /></Link></div>
      <div className="auth-layout">
        <div className="auth-copy">
          <span className="eyebrow">{isSignup ? 'YOUR NEXT FAVORITE IS OUT THERE' : 'WELCOME BACK'}</span>
          <h1>{isSignup ? <>A good song<br />is better <span>shared.</span></> : <>Back to the<br /><span>good stuff.</span></>}</h1>
          <p>{isSignup ? 'Join a community that discovers music one personal recommendation at a time.' : 'Pick up where your music circle left off.'}</p>
          <div className="auth-artwork-stack" aria-hidden="true"><div className="artwork-tile tile-one">♫</div><div className="artwork-tile tile-two">♪</div><div className="artwork-tile tile-three"><Icon name="music" size={30} /></div></div>
        </div>
        <form className="auth-card" onSubmit={submit}>
          <span className="eyebrow">{isSignup ? 'CREATE YOUR ACCOUNT' : 'SIGN IN TO SOUNDCIRCLE'}</span>
          <h2>{isSignup ? 'Join the circle' : 'Welcome back'}</h2>
          <p className="muted">{isSignup ? 'It starts with the songs you love.' : 'Your people and their songs are waiting.'}</p>
          {isSignup && <label>Username<input value={form.username} onChange={(e) => update('username', e.target.value)} autoComplete="username" minLength={3} maxLength={24} pattern="[A-Za-z0-9_]+" placeholder="yourmusicname" required /></label>}
          <label>Email address<input type="email" value={form.email} onChange={(e) => update('email', e.target.value)} autoComplete="email" placeholder="you@example.com" required /></label>
          <label>Password<div className="password-input-wrap"><input id="auth-password" type={showPassword ? 'text' : 'password'} value={form.password} onChange={(e) => update('password', e.target.value)} autoComplete={isSignup ? 'new-password' : 'current-password'} minLength={8} placeholder="At least 8 characters" required /><button type="button" className="password-toggle" onClick={() => setShowPassword((visible) => !visible)} aria-label={showPassword ? 'Hide password' : 'Show password'} aria-pressed={showPassword} aria-controls="auth-password"><Icon name={showPassword ? 'eyeOff' : 'eye'} size={18} /></button></div></label>
          {error && <div className="form-error" role="alert">{error}</div>}
          {message && <div className="form-success" role="status">{message}</div>}
          {!config?.supabaseConfigured && <div className="form-hint">Authentication needs Supabase configuration. Add <code>SUPABASE_ANON_KEY</code> to <code>.env</code>, then restart the app.</div>}
          <button type="submit" className="button button-primary button-wide" disabled={busy}>{busy ? 'Please wait…' : isSignup ? 'Create account' : 'Log in'} <Icon name="arrow" size={17} /></button>
          <div className="auth-divider"><span>or continue with</span></div>
          <div className="oauth-options" aria-label="Sign in with a provider">
            <button type="button" className="oauth-button" aria-label="Continue with Google" onClick={signInWithGoogle} disabled={!supabaseClient || busy || Boolean(providerBusy)}>
              <GoogleOAuthLogo />
              <span>{providerBusy === 'google' ? 'Connecting…' : 'Continue with Google'}</span>
            </button>
          </div>
          <p className="auth-switch">{isSignup ? 'Already have an account?' : 'New to SoundCircle?'} <Link to={isSignup ? '/login' : '/signup'}>{isSignup ? 'Log in' : 'Create an account'}</Link></p>
          <p className="auth-terms">By continuing, you agree to keep recommendations kind, personal, and about music—not audio uploads.</p>
        </form>
      </div>
    </main>
  );
}

function LandingPage({ config }) {
  return (
    <main className="landing-page">
      <header className="landing-header">
        <Link to="/" className="brand"><span className="brand-mark"><Icon name="music" size={21} /></span><span>Sound<span className="brand-accent">Circle</span></span></Link>
        <nav><Link to="/home" className="landing-nav-link">Explore the feed</Link><Link to="/login" className="landing-nav-link">Log in</Link><Link to="/signup" className="button button-primary">Join SoundCircle <Icon name="arrow" size={16} /></Link></nav>
      </header>
      {!config?.supabaseConfigured && <div className="landing-preview-note"><span className="setup-dot" /> Preview mode · connect Supabase to enable accounts and posting.</div>}
      <section className="landing-hero">
        <div className="hero-copy">
          <span className="eyebrow"><span className="eyebrow-dot" /> MUSIC SOUNDS BETTER SHARED</span>
          <h1>Discover your<br/>next favorite <span>song.</span></h1>
          <p>Find music through real people, share the songs you love, and discover something new every day.</p>
          <div className="hero-actions"><Link to="/signup" className="button button-primary button-large">Join SoundCircle <Icon name="arrow" /></Link><Link to="/home" className="button button-secondary button-large">Explore songs</Link></div>
          <div className="hero-social-proof"><div className="avatar-stack"><Avatar profile={{ username: 'M' }} size="tiny" /><Avatar profile={{ username: 'J' }} size="tiny" /><Avatar profile={{ username: 'A' }} size="tiny" /></div><span>Good music travels through people.</span></div>
        </div>
        <div className="hero-collage" aria-label="A preview of song recommendations">
          <div className="collage-glow" />
          <div className="collage-card collage-back"><div className="collage-cover cover-blue">♫</div><div className="collage-caption"><span>juniperfm</span><strong>Japanese Denim</strong></div></div>
          <div className="collage-card collage-front"><Artwork className="collage-front-artwork" src={previewPosts[0].song.artwork_url} alt="Sample Space Song artwork" /><div className="collage-caption"><span>marisounds · RECOMMENDS</span><strong>Space Song</strong><small>“Perfect for late-night listening.”</small></div></div>
          <div className="collage-floating"><span className="floating-heart">♥</span><span>284 music lovers</span></div>
          <div className="collage-card collage-lower"><div className="collage-cover cover-pink">♪</div><div className="collage-caption"><span>noahlistens</span><strong>From the Start</strong></div></div>
        </div>
      </section>
      <section className="landing-how" id="setup">
        <div><span className="eyebrow">A SMALL IDEA, A BIG PLAYLIST</span><h2>Music discovery,<br/><span>made personal.</span></h2></div>
        <div className="how-cards">
          <div className="how-card"><span className="how-number">01</span><div className="how-icon"><Icon name="search" /></div><h3>Find a song</h3><p>Search a music catalog by song, artist, or album. Get songs back, every time.</p></div>
          <div className="how-card"><span className="how-number">02</span><div className="how-icon"><Icon name="message" /></div><h3>Tell us why</h3><p>One song per post. Add the personal story that makes someone press “listen elsewhere.”</p></div>
          <div className="how-card"><span className="how-number">03</span><div className="how-icon"><Icon name="heart" /></div><h3>Pass it on</h3><p>Discover community picks, leave a comment, and help a song find its next person.</p></div>
        </div>
      </section>
      <footer className="landing-footer"><Link to="/" className="brand"><span className="brand-mark"><Icon name="music" size={18} /></span><span>Sound<span className="brand-accent">Circle</span></span></Link><span>Discover music. Share your favorites. Find your people.</span><span className="muted">No audio hosting or playback.</span></footer>
    </main>
  );
}

function SearchPage({ initialQuery, initialMode, config, session, profile, notify }) {
  const searchType = initialMode === 'people' ? 'people' : 'songs';
  const [query, setQuery] = useState(initialQuery);
  const [results, setResults] = useState([]);
  const [providerWarnings, setProviderWarnings] = useState([]);
  const [people, setPeople] = useState([]);
  const [state, setState] = useState(initialQuery ? 'loading' : 'idle');
  const [error, setError] = useState('');
  const [searched, setSearched] = useState(initialQuery);

  const runSearch = useCallback(async (term) => {
    const value = term.trim();
    const valid = searchType === 'people'
      ? /^[a-zA-Z0-9_]{2,24}$/.test(value)
      : value.length >= 2 && value.length <= 100;
    if (!valid) {
      setProviderWarnings([]);
      setError(searchType === 'people'
        ? 'Use 2–24 letters, numbers, or underscores to search.'
        : 'Enter 2–100 characters to search.');
      setState('error');
      return;
    }
    setState('loading');
    setError('');
    setProviderWarnings([]);
    setSearched(value);
    try {
      if (searchType === 'people') {
        const data = await api(`/api/users/search?q=${encodeURIComponent(value)}`);
        setPeople(data.profiles);
      } else {
        const data = await api(`/api/music/search?q=${encodeURIComponent(value)}`);
        setResults(data.songs);
        setProviderWarnings(data.warnings || []);
      }
      setState('ready');
    } catch (requestError) {
      setError(requestError.message);
      setState('error');
    }
  }, [searchType]);

  useEffect(() => {
    if (initialQuery) runSearch(initialQuery);
  }, [initialQuery, runSearch]);

  function submit(event) { event.preventDefault(); runSearch(query); }
  function changeSearchType(type) { navigate(type === 'songs' ? '/search?type=songs' : '/search?type=people'); }
  function recommend(song) {
    if (!session) {
      notify('Sign in to recommend a song.');
      navigate('/login');
      return;
    }
    sessionStorage.setItem('soundcircle.preselectedSong', JSON.stringify(song));
    navigate('/create');
  }

  return (
    <>
      <SectionHeading eyebrow="DISCOVER" title="Search" description="Find songs to recommend or listeners to follow." />
      <div className="search-tabs" role="tablist" aria-label="Search category">
        <button type="button" role="tab" aria-selected={searchType === 'songs'} className={searchType === 'songs' ? 'search-tab active' : 'search-tab'} onClick={() => changeSearchType('songs')}><Icon name="music" size={17} /> Songs</button>
        <button type="button" role="tab" aria-selected={searchType === 'people'} className={searchType === 'people' ? 'search-tab active' : 'search-tab'} onClick={() => changeSearchType('people')}><Icon name="users" size={17} /> People</button>
      </div>
      <form className="search-page-form" onSubmit={submit}>
        <Icon name="search" />
        <input autoFocus aria-label={searchType === 'people' ? 'Search listeners by username' : 'Search the music catalog'} placeholder={searchType === 'people' ? 'Search usernames…' : 'Try a song, artist, or album…'} value={query} onChange={(event) => setQuery(event.target.value)} />
        <button className="button button-primary" type="submit" disabled={state === 'loading'}>{state === 'loading' ? 'Searching…' : 'Search'}</button>
      </form>
      {searched && state === 'ready' && <div className="results-caption">{searchType === 'people' ? 'LISTENERS' : 'SONGS'} MATCHING <strong>“{searched}”</strong><span>{searchType === 'people' ? people.length : results.length} results</span></div>}
      {searchType === 'songs' && providerWarnings.length > 0 && <p className="helper-note" role="status">Temporarily unavailable: {providerWarnings.join(', ')}. Showing results from other catalogs.</p>}
      {state === 'idle' && searchType === 'songs' && <div className="search-welcome"><div className="search-welcome-icon"><Icon name="music" size={28} /></div><h3>What song is on your mind?</h3><p>Artist and album searches find songs for you to recommend.</p><div className="search-suggestions"><span>Try</span>{['Space Song', 'Laufey', 'Dream Pop'].map((term) => <button key={term} type="button" onClick={() => { setQuery(term); runSearch(term); }}>{term}</button>)}</div></div>}
      {state === 'idle' && searchType === 'people' && <div className="search-welcome"><div className="search-welcome-icon"><Icon name="users" size={28} /></div><h3>Find your music people</h3><p>Search for a username to view a listener’s profile and follow them.</p></div>}
      {state === 'loading' && <div className="search-results-list"><div className="skeleton-result" /><div className="skeleton-result" /><div className="skeleton-result" /></div>}
      {state === 'error' && <div className="inline-error" role="alert"><strong>Search didn’t work.</strong><span>{error}</span></div>}
      {state === 'ready' && searchType === 'songs' && results.length === 0 && <div className="empty-state compact"><div className="empty-icon"><Icon name="search" /></div><h3>No songs found</h3><p>Try a different title, artist, or album name.</p></div>}
      {state === 'ready' && searchType === 'songs' && results.length > 0 && <div className="search-results-list">{results.map((song) => <SongResult key={`${song.provider}:${song.providerId}`} song={song} onRecommend={() => recommend(song)} />)}</div>}
      {state === 'ready' && searchType === 'people' && people.length === 0 && <div className="empty-state compact"><div className="empty-icon"><Icon name="users" /></div><h3>No listeners found</h3><p>Try another username.</p></div>}
      {state === 'ready' && searchType === 'people' && people.length > 0 && <div className="people-results">{people.map((person) => <article className="person-result" key={person.id}><Link to={`/users/${encodeURIComponent(person.username)}`} className="person-result-link"><Avatar profile={person} /><span><strong>@{person.username}{person.id === profile?.id ? ' (you)' : ''}</strong><small>{person.bio || 'Music lover'}</small></span></Link>{person.id !== profile?.id && <FollowButton username={person.username} session={session} notify={notify} />}</article>)}</div>}
      {searchType === 'songs' && !config?.supabaseConfigured && <p className="helper-note">Song search combines the public iTunes, Deezer, and MusicBrainz catalogs. Recommendations need Supabase setup.</p>}
      {searchType === 'people' && !session && state === 'ready' && <p className="helper-note">Browse listeners while signed out; log in to follow them.</p>}
    </>
  );
}

function SongResult({ song, onRecommend }) {
  return (
    <article className="song-result">
      <Artwork className="song-result-artwork" src={song.artworkUrl} alt={`${song.title} artwork`} />
      <div className="song-result-info"><h3>{song.title}</h3><p>{song.artist || 'Artist unavailable'}{song.album ? ` · ${song.album}` : ''}</p>{song.genre && <span>{song.genre}</span>}{song.releaseDate && <span>{new Date(song.releaseDate).getFullYear()}</span>}{song.sources?.length > 1 && <span>Matched by {song.sources.join(', ')}</span>}</div>
      <button type="button" className="button button-secondary button-small" onClick={onRecommend}><Icon name="plus" size={16} /> Recommend</button>
    </article>
  );
}

function CreatePage({ config, session, notify }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [providerWarnings, setProviderWarnings] = useState([]);
  const [selected, setSelected] = useState(null);
  const [explanation, setExplanation] = useState('');
  const [searchState, setSearchState] = useState('idle');
  const [searchError, setSearchError] = useState('');
  const [submitError, setSubmitError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    try {
      const song = JSON.parse(sessionStorage.getItem('soundcircle.preselectedSong') || 'null');
      if (song) { setSelected(song); sessionStorage.removeItem('soundcircle.preselectedSong'); }
    } catch {
      sessionStorage.removeItem('soundcircle.preselectedSong');
    }
  }, []);

  async function search(event) {
    event?.preventDefault();
    const term = query.trim();
    setProviderWarnings([]);
    if (term.length < 2) { setSearchError('Enter at least 2 characters to search.'); return; }
    setSearchState('loading');
    setSearchError('');
    setProviderWarnings([]);
    try {
      const data = await api(`/api/music/search?q=${encodeURIComponent(term)}`);
      setResults(data.songs);
      setProviderWarnings(data.warnings || []);
      setSearchState('ready');
    } catch (error) {
      setSearchError(error.message);
      setSearchState('error');
    }
  }

  async function publish(event) {
    event.preventDefault();
    setSubmitError('');
    if (!selected) { setSubmitError('Search for and select one song before publishing.'); return; }
    if (!session) { notify('Sign in to publish your recommendation.'); navigate('/login'); return; }
    setBusy(true);
    try {
      const result = await api('/api/recommendations', {
        method: 'POST',
        session,
        body: { song: selected, explanation },
      });
      navigate(`/song/${result.id}`);
    } catch (error) {
      setSubmitError(error.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <SectionHeading eyebrow="YOUR NEXT FAVORITE STARTS HERE" title="Share a song" description="Have a song you think others should hear? Tell the community why it matters to you." />
      <form className="create-form" onSubmit={publish}>
        <section className="form-section">
          <div className="step-heading"><span>01</span><div><h2>Choose one song</h2><p>Search by song title, artist, or album. You’ll recommend a song—not an artist or album.</p></div></div>
          {!selected && <div className="catalog-search">
            <Icon name="search" />
            <input aria-label="Search songs" placeholder="Search for a song, artist, or album…" value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') search(event); }} />
            <button type="button" className="button button-secondary" disabled={searchState === 'loading'} onClick={search}>{searchState === 'loading' ? 'Searching…' : 'Find songs'}</button>
          </div>}
          {searchError && <p className="form-error">{searchError}</p>}
          {!selected && searchState === 'ready' && results.length === 0 && <p className="empty-inline">No songs found. Try another search.</p>}
          {!selected && providerWarnings.length > 0 && <p className="helper-note" role="status">Temporarily unavailable: {providerWarnings.join(', ')}. Showing results from other catalogs.</p>}
          {!selected && results.length > 0 && <div className="choose-song-list">{results.slice(0, 6).map((song) => <button type="button" className="choose-song-row" key={`${song.provider}:${song.providerId}`} onClick={() => setSelected(song)}>{song.artworkUrl ? <img src={song.artworkUrl} alt="" /> : <span className="song-result-placeholder"><Icon name="music" /></span>}<span className="choose-song-copy"><strong>{song.title}</strong><small>{song.artist}{song.album ? ` · ${song.album}` : ''}</small></span><span className="choose-add"><Icon name="plus" size={18} /></span></button>)}</div>}
          {selected && <div className="selected-song">
            <Artwork className="selected-cover" src={selected.artworkUrl} alt={`${selected.title} artwork`} />
            <div><span className="eyebrow">YOUR SONG PICK</span><h3>{selected.title}</h3><p>{selected.artist}{selected.album ? ` · ${selected.album}` : ''}</p></div>
            <button type="button" className="text-button" onClick={() => setSelected(null)}>Change</button>
          </div>}
        </section>
        <section className={`form-section ${!selected ? 'form-section-muted' : ''}`}>
          <div className="step-heading"><span>02</span><div><h2>Tell us why</h2><p>What makes this song special? Who do you think would love discovering it?</p></div></div>
          <label className="textarea-label"><span className="sr-only">Why are you recommending this song?</span><textarea value={explanation} onChange={(event) => setExplanation(event.target.value)} minLength={8} maxLength={1000} placeholder="I recommend this song because…" required disabled={!selected} /></label>
          <div className="character-count">{explanation.length}/1,000</div>
        </section>
        {!session && <div className="sign-in-prompt"><span><Icon name="user" /></span><div><strong>Ready to share?</strong><p>Log in or create an account to publish your song pick.</p></div><Link to="/login" className="text-link">Log in <Icon name="arrow" size={15} /></Link></div>}
        {submitError && <div className="form-error" role="alert">{submitError}</div>}
        {!config?.supabaseConfigured && <div className="form-hint">Publishing needs Supabase configured with the MVP migration applied.</div>}
        <div className="publish-actions"><Link to="/home" className="button button-secondary">Cancel</Link><button type="submit" className="button button-primary" disabled={busy || !selected || !session}>{busy ? 'Publishing…' : 'Publish recommendation'} <Icon name="arrow" size={17} /></button></div>
      </form>
    </>
  );
}

function SongDetailPage({ id, config, session, profile, notify }) {
  const previewPost = previewFor(id);
  const [post, setPost] = useState(previewPost ? { ...previewPost, preview: true } : null);
  const [comments, setComments] = useState([]);
  const [state, setState] = useState(previewPost ? 'ready' : 'loading');
  const [error, setError] = useState('');
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [saveBusy, setSaveBusy] = useState(false);
  const [libraryItems, setLibraryItems] = useState([]);
  const [libraryBusy, setLibraryBusy] = useState('');
  const [editingPost, setEditingPost] = useState(false);
  const [editExplanation, setEditExplanation] = useState('');
  const [postBusy, setPostBusy] = useState(false);
  const [confirmDeletePost, setConfirmDeletePost] = useState(false);
  const [editingCommentId, setEditingCommentId] = useState('');
  const [editingCommentText, setEditingCommentText] = useState('');
  const [commentActionBusy, setCommentActionBusy] = useState(false);
  const [confirmDeleteCommentId, setConfirmDeleteCommentId] = useState('');
  const [replyCommentId, setReplyCommentId] = useState('');
  const [replyText, setReplyText] = useState('');
  const [replyBusy, setReplyBusy] = useState(false);
  const [shareStatus, setShareStatus] = useState('');

  useEffect(() => {
    if (previewPost || !config?.supabaseConfigured) return;
    let active = true;
    Promise.all([
      api(`/api/recommendations/${id}`, { session }),
      api(`/api/recommendations/${id}/comments`, { session }),
    ]).then(([recommendationData, commentData]) => {
      if (!active) return;
      setPost(recommendationData.recommendation);
      setComments(commentData.comments);
      setState('ready');
    }).catch((requestError) => {
      if (active) { setError(requestError.message); setState('error'); }
    });
    return () => { active = false; };
  }, [id, config, session, previewPost]);

  useEffect(() => {
    if (previewPost || !session || !config?.supabaseConfigured) {
      setLibraryItems([]);
      return undefined;
    }
    let active = true;
    api(`/api/library?recommendationId=${encodeURIComponent(id)}&limit=5`, { session })
      .then((data) => { if (active) setLibraryItems(data.items); })
      .catch((requestError) => { if (active) notify(requestError.message); });
    return () => { active = false; };
  }, [id, config, session, previewPost, notify]);

  async function toggleLike() {
    if (!session) { notify('Sign in to like a recommendation.'); navigate('/login'); return; }
    const liked = !post.liked;
    setPost((current) => ({ ...current, liked, likesCount: current.likesCount + (liked ? 1 : -1) }));
    try {
      await api(`/api/recommendations/${post.id}/like`, { method: liked ? 'POST' : 'DELETE', session });
    } catch (requestError) {
      setPost((current) => ({ ...current, liked: !liked, likesCount: current.likesCount + (liked ? -1 : 1) }));
      notify(requestError.message);
    }
  }

  async function toggleSave() {
    if (!session) { notify('Sign in to save a recommendation.'); navigate('/login'); return; }
    const saved = !post.saved;
    setPost((current) => ({ ...current, saved }));
    setSaveBusy(true);
    try {
      await api(`/api/recommendations/${post.id}/save`, { method: saved ? 'POST' : 'DELETE', session });
    } catch (requestError) {
      setPost((current) => ({ ...current, saved: !saved }));
      notify(requestError.message);
    } finally {
      setSaveBusy(false);
    }
  }

  async function shareRecommendation() {
    try {
      const url = new URL(`/song/${post.id}`, window.location.origin).toString();
      setShareStatus(await sharePageLink(url, post.song?.title || 'SoundCircle song recommendation'));
    } catch (shareError) {
      if (shareError.name !== 'AbortError') setShareStatus(shareError.message);
    }
  }

  async function toggleLibraryStatus(status) {
    if (!session) { notify('Sign in to organize songs in your library.'); navigate('/login'); return; }
    const existing = libraryItems.find((item) => item.status === status);
    setLibraryBusy(status);
    try {
      if (existing) {
        await api(`/api/library/${existing.id}`, { method: 'DELETE', session });
        setLibraryItems((current) => current.filter((item) => item.id !== existing.id));
      } else {
        const data = await api('/api/library', { method: 'POST', session, body: { recommendationId: id, status } });
        setLibraryItems((current) => [...current.filter((item) => item.status !== status), data.item]);
      }
    } catch (requestError) {
      notify(requestError.message);
    } finally {
      setLibraryBusy('');
    }
  }

  async function saveEditedPost(event) {
    event.preventDefault();
    setPostBusy(true);
    try {
      const data = await api(`/api/recommendations/${post.id}`, {
        method: 'PUT',
        session,
        body: { explanation: editExplanation },
      });
      setPost(data.recommendation);
      setEditingPost(false);
      notify('Recommendation updated.');
    } catch (requestError) {
      notify(requestError.message);
    } finally {
      setPostBusy(false);
    }
  }

  async function deletePost() {
    setPostBusy(true);
    try {
      await api(`/api/recommendations/${post.id}`, { method: 'DELETE', session });
      notify('Recommendation deleted.');
      navigate('/home');
    } catch (requestError) {
      notify(requestError.message);
      setPostBusy(false);
    }
  }

  async function submitComment(event) {
    event.preventDefault();
    if (!session) { notify('Sign in to comment.'); navigate('/login'); return; }
    setBusy(true);
    try {
      await api(`/api/recommendations/${post.id}/comments`, { method: 'POST', session, body: { content: comment } });
      const data = await api(`/api/recommendations/${post.id}/comments`, { session });
      setComments(data.comments);
      setComment('');
      setPost((current) => ({ ...current, commentsCount: data.comments.length }));
    } catch (requestError) {
      notify(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function submitReply(event, parentCommentId) {
    event.preventDefault();
    if (!session) { notify('Sign in to reply.'); navigate('/login'); return; }
    setReplyBusy(true);
    try {
      await api(`/api/recommendations/${post.id}/comments`, {
        method: 'POST',
        session,
        body: { content: replyText, parentCommentId },
      });
      const data = await api(`/api/recommendations/${post.id}/comments`, { session });
      setComments(data.comments);
      setPost((current) => ({ ...current, commentsCount: data.comments.length }));
      setReplyText('');
      setReplyCommentId('');
    } catch (requestError) {
      notify(requestError.message);
    } finally {
      setReplyBusy(false);
    }
  }

  async function saveEditedComment(event, commentId) {
    event.preventDefault();
    setCommentActionBusy(true);
    try {
      await api(`/api/comments/${commentId}`, {
        method: 'PUT',
        session,
        body: { content: editingCommentText },
      });
      setComments((current) => current.map((item) => item.id === commentId ? { ...item, content: editingCommentText.trim() } : item));
      setEditingCommentId('');
      setEditingCommentText('');
      notify('Comment updated.');
    } catch (requestError) {
      notify(requestError.message);
    } finally {
      setCommentActionBusy(false);
    }
  }

  async function deleteComment(commentId) {
    setCommentActionBusy(true);
    try {
      await api(`/api/comments/${commentId}`, { method: 'DELETE', session });
      const data = await api(`/api/recommendations/${post.id}/comments`, { session });
      setComments(data.comments);
      setPost((current) => ({ ...current, commentsCount: data.comments.length }));
      setConfirmDeleteCommentId('');
      notify('Comment deleted.');
    } catch (requestError) {
      notify(requestError.message);
    } finally {
      setCommentActionBusy(false);
    }
  }

  function renderComment(item, isReply = false) {
    const isCommentOwner = Boolean(profile?.id && item.user_id === profile.id);
    const isEditingThis = editingCommentId === item.id;
    return (
      <article className={`comment-item${isReply ? ' comment-reply' : ''}`} key={item.id}>
        <Avatar profile={item.profiles} size="small" />
        <div>
          <div className="comment-meta">
            <strong>@{item.profiles?.username || 'listener'}</strong>
            <time>{relativeTime(item.created_at)}</time>
            <span className="comment-actions">
              {session && !isReply && <button type="button" className="comment-action-link" onClick={() => { setReplyCommentId(item.id); setReplyText(''); }}>Reply</button>}
              {isCommentOwner && !isEditingThis && <>
                <button type="button" className="comment-action-link" onClick={() => { setEditingCommentId(item.id); setEditingCommentText(item.content); setConfirmDeleteCommentId(''); }}>Edit</button>
                <button type="button" className="comment-action-link danger" onClick={() => setConfirmDeleteCommentId(item.id)}>Delete</button>
              </>}
            </span>
          </div>
          {isEditingThis ? (
            <form className="comment-edit-form" onSubmit={(event) => saveEditedComment(event, item.id)}>
              <input value={editingCommentText} onChange={(event) => setEditingCommentText(event.target.value)} maxLength={500} aria-label="Edit your comment" required />
              <div className="inline-edit-actions">
                <button type="button" className="button button-secondary button-small" onClick={() => setEditingCommentId('')} disabled={commentActionBusy}>Cancel</button>
                <button type="submit" className="button button-primary button-small" disabled={commentActionBusy || !editingCommentText.trim()}>{commentActionBusy ? 'Saving…' : 'Save'}</button>
              </div>
            </form>
          ) : <p>{item.content}</p>}
          {replyCommentId === item.id && !isReply && (
            <form className="reply-form" onSubmit={(event) => submitReply(event, item.id)}>
              <input value={replyText} onChange={(event) => setReplyText(event.target.value)} maxLength={500} placeholder={`Reply to @${item.profiles?.username || 'listener'}…`} aria-label={`Reply to ${item.profiles?.username || 'listener'}`} required />
              <button type="button" className="button button-secondary button-small" onClick={() => setReplyCommentId('')} disabled={replyBusy}>Cancel</button>
              <button type="submit" className="button button-primary button-small" disabled={replyBusy || !replyText.trim()}>{replyBusy ? 'Replying…' : 'Reply'}</button>
            </form>
          )}
          {confirmDeleteCommentId === item.id && (
            <div className="inline-confirm" role="alert">
              <span>Delete this comment?</span>
              <button type="button" className="button button-secondary button-small" onClick={() => setConfirmDeleteCommentId('')} disabled={commentActionBusy}>Cancel</button>
              <button type="button" className="button button-danger button-small" onClick={() => deleteComment(item.id)} disabled={commentActionBusy}>{commentActionBusy ? 'Deleting…' : 'Delete'}</button>
            </div>
          )}
        </div>
      </article>
    );
  }

  if (state === 'loading') return <div className="loading-stack"><div className="skeleton-card" /></div>;
  if (state === 'error') return <div className="inline-error" role="alert"><strong>Couldn’t load this recommendation.</strong><span>{error}</span><Link to="/home" className="text-link">Back to the community feed</Link></div>;
  if (!post) return <div className="empty-state"><h3>Recommendation not found</h3><Link to="/home" className="text-link">Back to the feed</Link></div>;

  const song = post.song || {};
  const author = post.author || {};
  const year = song.release_date ? new Date(song.release_date).getFullYear() : '';
  const listeningLinks = songListeningLinks(song);
  const isOwner = Boolean(!post.preview && profile?.id && post.userId === profile.id);
  return (
    <>
      {post.preview && <ConfigNotice config={config} />}
      <Link to="/home" className="back-link">← Back to community</Link>
      <article className="detail-card">
        <div className="detail-hero">
          <Artwork className="detail-cover" src={song.artwork_url} alt={`${song.title} artwork`} />
          <div className="detail-song-copy"><span className="eyebrow">ONE SONG, ONE REASON</span><h1>{song.title}</h1>{song.artist && <p>{song.artist}</p>}{song.album && <span>{song.album}{year ? ` · ${year}` : ''}</span>}</div>
        </div>
        <div className="detail-author"><Avatar profile={author} /><div><span>Recommended by</span><Link to={`/users/${encodeURIComponent(author.username || 'listener')}`}><strong>@{author.username}</strong></Link></div><time>{relativeTime(post.createdAt)}</time></div>
        {editingPost ? (
          <form className="inline-edit-card" onSubmit={saveEditedPost}>
            <label className="textarea-label">
              <span className="sr-only">Edit recommendation explanation</span>
              <textarea value={editExplanation} onChange={(event) => setEditExplanation(event.target.value)} minLength={8} maxLength={1000} required />
            </label>
            <div className="character-count">{editExplanation.length}/1,000</div>
            <div className="inline-edit-actions">
              <button type="button" className="button button-secondary button-small" onClick={() => setEditingPost(false)} disabled={postBusy}>Cancel</button>
              <button type="submit" className="button button-primary button-small" disabled={postBusy || editExplanation.trim().length < 8}>{postBusy ? 'Saving…' : 'Save changes'}</button>
            </div>
          </form>
        ) : (
          <blockquote className="detail-explanation">“{post.explanation}”</blockquote>
        )}
        {listeningLinks.length > 0 && <div className="listening-links"><span>FIND THIS SONG</span><div>{listeningLinks.map((link) => <a key={link.label} href={link.href} target="_blank" rel="noopener noreferrer">{link.label}</a>)}</div></div>}
        <div className="detail-actions">
          <button type="button" className={`action-button ${post.liked ? 'liked' : ''}`} onClick={toggleLike} disabled={post.preview}><Icon name="heart" /><span>{post.likesCount} likes</span></button>
          <Link to="#comments" className="action-button"><Icon name="message" /><span>{post.commentsCount} comments</span></Link>
          <button type="button" className={`action-button ${post.saved ? 'saved' : ''}`} onClick={toggleSave} disabled={post.preview || saveBusy} aria-pressed={Boolean(post.saved)}><Icon name="bookmark" /><span>{saveBusy ? post.saved ? 'Removing…' : 'Saving…' : post.saved ? 'Saved' : 'Save song'}</span></button>
          <button type="button" className="action-button" onClick={shareRecommendation}><Icon name="share" /><span>Share</span></button>
          <button type="button" className={`action-button ${libraryItems.some((item) => item.status === 'want_to_listen') ? 'saved' : ''}`} onClick={() => toggleLibraryStatus('want_to_listen')} disabled={post.preview || libraryBusy !== ''} aria-pressed={libraryItems.some((item) => item.status === 'want_to_listen')}>{libraryBusy === 'want_to_listen' ? 'Updating…' : libraryItems.some((item) => item.status === 'want_to_listen') ? 'Want to Listen ✓' : 'Want to Listen'}</button>
          <button type="button" className={`action-button ${libraryItems.some((item) => item.status === 'favorite') ? 'liked' : ''}`} onClick={() => toggleLibraryStatus('favorite')} disabled={post.preview || libraryBusy !== ''} aria-pressed={libraryItems.some((item) => item.status === 'favorite')}>{libraryBusy === 'favorite' ? 'Updating…' : libraryItems.some((item) => item.status === 'favorite') ? 'Favorite ✓' : 'Add to Favorites'}</button>
          {isOwner && !editingPost && (
            <div className="owner-actions">
              <button type="button" className="button button-secondary button-small" onClick={() => { setEditExplanation(post.explanation || ''); setEditingPost(true); setConfirmDeletePost(false); }}>Edit</button>
              <button type="button" className="button button-danger button-small" onClick={() => setConfirmDeletePost(true)}>Delete</button>
            </div>
          )}
        </div>
        {shareStatus && <p className="share-status" role="status">{shareStatus}</p>}
        {confirmDeletePost && (
          <div className="inline-confirm" role="alert">
            <span>Delete this recommendation? This cannot be undone.</span>
            <button type="button" className="button button-secondary button-small" onClick={() => setConfirmDeletePost(false)} disabled={postBusy}>Cancel</button>
            <button type="button" className="button button-danger button-small" onClick={deletePost} disabled={postBusy}>{postBusy ? 'Deleting…' : 'Confirm delete'}</button>
          </div>
        )}
      </article>
      <section id="comments" className="comments-section">
        <div className="feed-section-title"><div><h2>The conversation</h2><p>What did this song make you feel?</p></div></div>
        {post.preview && <p className="helper-note">Comments are shown when the live community is connected.</p>}
        {comments.length > 0 && <div className="comment-list">{comments.filter((item) => !item.parent_comment_id).map((item) => (
          <div className="comment-thread" key={item.id}>
            {renderComment(item)}
            {comments.filter((reply) => reply.parent_comment_id === item.id).map((reply) => renderComment(reply, true))}
          </div>
        ))}</div>}
        {!comments.length && !post.preview && <div className="empty-comments">No comments yet. Start the conversation.</div>}
        {session && !post.preview ? <form className="comment-form" onSubmit={submitComment}><Avatar profile={profile || { username: 'you' }} size="small" /><input value={comment} onChange={(event) => setComment(event.target.value)} maxLength={500} placeholder="Leave a thoughtful comment…" aria-label="Your comment" required /><button className="button button-primary button-small" type="submit" disabled={busy || !comment.trim()}>{busy ? 'Posting…' : 'Comment'}</button></form> : !post.preview && <div className="sign-in-prompt"><div><strong>Join the conversation</strong><p>Sign in to leave a comment or like this song.</p></div><Link to="/login" className="text-link">Log in <Icon name="arrow" size={15} /></Link></div>}
      </section>
    </>
  );
}

function FollowingPage({ config, session, notify }) {
  const [profiles, setProfiles] = useState([]);
  const [recommendations, setRecommendations] = useState([]);
  const [tab, setTab] = useState('recommendations');
  const [state, setState] = useState('loading');
  const [error, setError] = useState('');
  const [hasMore, setHasMore] = useState(false);
  const [nextOffset, setNextOffset] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    if (!session) { setState('signed-out'); return; }
    if (!config?.supabaseConfigured) { setState('preview'); return; }
    let active = true;
    Promise.all([
      api('/api/following', { session }),
      api('/api/following/recommendations?limit=20&offset=0', { session }),
    ])
      .then(([followingData, recommendationData]) => {
        if (active) {
          setProfiles(followingData.profiles);
          setRecommendations(recommendationData.recommendations);
          setHasMore(Boolean(recommendationData.hasMore));
          setNextOffset(recommendationData.nextOffset ?? recommendationData.recommendations.length);
          setState('ready');
        }
      })
      .catch((requestError) => { if (active) { setError(requestError.message); setState('error'); } });
    return () => { active = false; };
  }, [config, session]);

  const toggleSave = useRecommendationSave(setRecommendations, session, notify);

  async function loadMore() {
    setLoadingMore(true);
    try {
      const data = await api(`/api/following/recommendations?limit=20&offset=${nextOffset}`, { session });
      setRecommendations((current) => [...current, ...data.recommendations]);
      setHasMore(Boolean(data.hasMore));
      setNextOffset(data.nextOffset ?? (nextOffset + data.recommendations.length));
    } catch (requestError) {
      notify(requestError.message);
    } finally {
      setLoadingMore(false);
    }
  }

  if (state === 'loading') return <div className="skeleton-card" aria-label="Loading your following page" />;
  if (state === 'signed-out') return <div className="empty-state"><div className="empty-icon"><Icon name="users" /></div><h3>Build your music circle</h3><p>Log in to see recommendations from the listeners you follow.</p><Link to="/login" className="button button-primary">Log in</Link></div>;
  if (state === 'preview') return <><ConfigNotice config={config} /><div className="empty-state"><h3>Connect to follow listeners</h3><p>Your following list will appear when the community database is connected.</p></div></>;
  if (state === 'error') return <div className="inline-error" role="alert"><strong>Couldn’t load your following activity.</strong><span>{error}</span><button className="button button-secondary" onClick={() => window.location.reload()}>Try again</button></div>;
  return (
    <>
      <SectionHeading eyebrow="YOUR MUSIC CIRCLE" title="Following" description="Recent recommendations from the listeners you follow." />
      <div className="search-tabs" role="tablist" aria-label="Following views">
        <button id="following-recommendations-tab" type="button" role="tab" aria-selected={tab === 'recommendations'} aria-controls="following-recommendations-panel" className={`search-tab ${tab === 'recommendations' ? 'active' : ''}`} onClick={() => setTab('recommendations')}>Recommendations</button>
        <button id="following-people-tab" type="button" role="tab" aria-selected={tab === 'people'} aria-controls="following-people-panel" className={`search-tab ${tab === 'people' ? 'active' : ''}`} onClick={() => setTab('people')}>People you follow</button>
      </div>
      {tab === 'recommendations' && <section id="following-recommendations-panel" role="tabpanel" aria-labelledby="following-recommendations-tab">
        {recommendations.length === 0
          ? <div className="empty-state"><div className="empty-icon"><Icon name="music" /></div><h3>{profiles.length ? 'No recommendations from your circle yet.' : 'Your music circle is still growing.'}</h3><p>{profiles.length ? 'New song picks from people you follow will appear here.' : 'Find listeners to follow and their recommendations will show up here.'}</p><Link to="/search?type=people" className="button button-primary">Find people</Link></div>
          : <>
            {recommendations.map((post) => <RecommendationCard key={post.id} post={post} onSave={() => toggleSave(post)} />)}
            {hasMore && <div className="load-more-wrap"><button type="button" className="button button-secondary" onClick={loadMore} disabled={loadingMore}>{loadingMore ? 'Loading…' : 'Load more'}</button></div>}
          </>}
      </section>}
      {tab === 'people' && <section id="following-people-panel" role="tabpanel" aria-labelledby="following-people-tab">
        {profiles.length === 0
          ? <div className="empty-state"><div className="empty-icon"><Icon name="users" /></div><h3>You’re not following anyone yet.</h3><p>Search for a listener by username to start building your music circle.</p><Link to="/search?type=people" className="button button-primary">Find people</Link></div>
          : <div className="followed-list">{profiles.map((person) => <Link className="followed-person" to={`/users/${encodeURIComponent(person.username)}`} key={person.id}><Avatar profile={person} /><span className="followed-person-info"><strong>@{person.username}</strong><small>{person.bio || 'Music lover'}</small></span><Icon name="arrow" size={17} /></Link>)}</div>}
      </section>}
    </>
  );
}

function SavedPage({ config, session, notify }) {
  const [section, setSection] = useState('saved');
  const [items, setItems] = useState([]);
  const [collections, setCollections] = useState([]);
  const [state, setState] = useState('loading');
  const [error, setError] = useState('');
  const [hasMore, setHasMore] = useState(false);
  const [nextOffset, setNextOffset] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [collectionForm, setCollectionForm] = useState({ name: '', description: '', visibility: 'private' });
  const [collectionBusy, setCollectionBusy] = useState(false);

  useEffect(() => {
    if (!session) { setState('signed-out'); return; }
    if (!config?.supabaseConfigured) { setState('preview'); return; }
    let active = true;
    setState('loading');
    const libraryRequest = section === 'collections'
      ? Promise.resolve({ items: [], hasMore: false, nextOffset: 0 })
      : api(`/api/library?status=${section}&limit=50&offset=0`, { session });
    Promise.all([libraryRequest, api('/api/collections', { session })])
      .then(([libraryData, collectionData]) => {
        if (!active) return;
        setItems(libraryData.items);
        setHasMore(Boolean(libraryData.hasMore));
        setNextOffset(libraryData.nextOffset ?? libraryData.items.length);
        setCollections(collectionData.collections);
        setState('ready');
      })
      .catch((requestError) => { if (active) { setError(requestError.message); setState('error'); } });
    return () => { active = false; };
  }, [config, session, section]);

  async function removeLibraryItem(item) {
    try {
      await api(`/api/library/${item.id}`, { method: 'DELETE', session });
      setItems((current) => current.filter((entry) => entry.id !== item.id));
    } catch (requestError) {
      notify(requestError.message);
    }
  }

  async function addToCollection(item, collectionId) {
    try {
      await api(`/api/collections/${collectionId}/items`, {
        method: 'POST',
        session,
        body: { songId: item.song_id },
      });
      notify('Added to collection.');
    } catch (requestError) {
      notify(requestError.message);
    }
  }

  async function loadMore() {
    setLoadingMore(true);
    try {
      const data = await api(`/api/library?status=${section}&limit=50&offset=${nextOffset}`, { session });
      setItems((current) => [...current, ...data.items]);
      setHasMore(Boolean(data.hasMore));
      setNextOffset(data.nextOffset ?? (nextOffset + data.items.length));
    } catch (requestError) {
      notify(requestError.message);
    } finally {
      setLoadingMore(false);
    }
  }

  async function createCollection(event) {
    event.preventDefault();
    setCollectionBusy(true);
    try {
      const data = await api('/api/collections', { method: 'POST', session, body: collectionForm });
      setCollections((current) => [data.collection, ...current]);
      setCollectionForm({ name: '', description: '', visibility: 'private' });
      notify('Collection created.');
    } catch (requestError) {
      notify(requestError.message);
    } finally {
      setCollectionBusy(false);
    }
  }

  if (state === 'loading') return <div className="loading-stack" aria-label="Loading saved songs"><div className="skeleton-card" /></div>;
  if (state === 'signed-out') return <div className="empty-state"><div className="empty-icon"><Icon name="bookmark" /></div><h3>Your music library, all in one place.</h3><p>Log in to save music, build your listening queue, and create collections.</p><Link to="/login" className="button button-primary">Log in</Link></div>;
  if (state === 'preview') return <><ConfigNotice config={config} /><div className="empty-state"><h3>Connect to build your library</h3><p>Your saved music, listening queue, favorites, and collections appear here when the community database is connected.</p></div></>;
  if (state === 'error') return <div className="inline-error" role="alert"><strong>Couldn’t load your music library.</strong><span>{error}</span><button className="button button-secondary" onClick={() => window.location.reload()}>Try again</button></div>;
  return (
    <>
      <SectionHeading eyebrow="YOUR LISTENING SHELF" title="Music library" description="Keep songs you love, track what you want to hear, and organize discoveries into collections." />
      <div className="search-tabs library-tabs" role="group" aria-label="Music library sections">
        {[['saved', 'Saved Music'], ['want_to_listen', 'Want to Listen'], ['favorite', 'My Favorites'], ['collections', 'Collections']].map(([value, label]) => (
          <button key={value} type="button" className={`search-tab${section === value ? ' active' : ''}`} aria-pressed={section === value} onClick={() => setSection(value)}>{label}</button>
        ))}
      </div>
      {section === 'collections' ? (
        <>
          <form className="collection-form" onSubmit={createCollection}>
            <h2>Create a collection</h2>
            <label>Collection name<input value={collectionForm.name} onChange={(event) => setCollectionForm((current) => ({ ...current, name: event.target.value }))} maxLength={60} required /></label>
            <label>Description <span className="muted">(optional)</span><textarea value={collectionForm.description} onChange={(event) => setCollectionForm((current) => ({ ...current, description: event.target.value }))} maxLength={300} /></label>
            <label>Visibility<select value={collectionForm.visibility} onChange={(event) => setCollectionForm((current) => ({ ...current, visibility: event.target.value }))}><option value="private">Private</option><option value="public">Public</option></select></label>
            <button type="submit" className="button button-primary" disabled={collectionBusy || !collectionForm.name.trim()}>{collectionBusy ? 'Creating…' : 'Create collection'}</button>
          </form>
          {collections.length === 0
            ? <div className="empty-state compact"><h3>No collections yet</h3><p>Create a collection, then add songs from your library.</p></div>
            : <div className="collection-list">{collections.map((collection) => <CollectionCard key={collection.id} collection={collection} />)}</div>}
        </>
      ) : (
        <>
          {items.length === 0
            ? <div className="empty-state"><div className="empty-icon"><Icon name={section === 'favorite' ? 'heart' : 'bookmark'} /></div><h3>{section === 'saved' ? 'Your saved shelf is empty.' : section === 'favorite' ? 'No favorites yet.' : 'Your listening queue is clear.'}</h3><p>{section === 'saved' ? 'Save a recommendation to keep its song here.' : section === 'favorite' ? 'Mark songs as favorites from their story pages.' : 'Add songs you plan to explore later.'}</p><Link to="/discover" className="button button-primary">Explore recommendations</Link></div>
            : <div className="library-song-list">{items.map((item) => <LibrarySongCard key={item.id} item={item} collections={collections} onRemove={removeLibraryItem} onAddToCollection={addToCollection} />)}</div>}
          {hasMore && <div className="load-more-wrap"><button type="button" className="button button-secondary" onClick={loadMore} disabled={loadingMore}>{loadingMore ? 'Loading…' : 'Load more'}</button></div>}
        </>
      )}
    </>
  );
}

function LibrarySongCard({ item, collections, onRemove, onAddToCollection, removable = true, statusLabel: customStatusLabel = '' }) {
  const song = item.song || {};
  const links = songListeningLinks(song);
  const statusLabel = customStatusLabel || { saved: 'Saved Music', want_to_listen: 'Want to Listen', favorite: 'My Favorites' }[item.status];
  return (
    <article className="library-song-card">
      <Artwork className="library-song-artwork" src={song.artwork_url} alt={`${song.title || 'Song'} cover artwork`} />
      <div className="library-song-info">
        <strong>{song.title || 'Untitled song'}</strong>
        <span>{[song.artist, song.album, song.genre].filter(Boolean).join(' · ') || 'Song metadata'}</span>
        <small>{statusLabel} · Added {relativeTime(item.created_at)}</small>
        <div className="library-song-links">{links.map((link) => <a key={link.label} href={link.href} target="_blank" rel="noopener noreferrer">{link.label}</a>)}</div>
      </div>
      <div className="library-song-actions">
        {collections.length > 0 && <label><span className="sr-only">Add {song.title || 'song'} to a collection</span><select defaultValue="" onChange={(event) => { if (event.target.value) onAddToCollection?.(item, event.target.value); event.target.value = ''; }}><option value="">Add to collection…</option>{collections.map((collection) => <option key={collection.id} value={collection.id}>{collection.name}</option>)}</select></label>}
        {removable && onRemove && <button type="button" className="button button-secondary button-small" onClick={() => onRemove(item)}>Remove</button>}
      </div>
    </article>
  );
}

function CollectionCard({ collection }) {
  return (
    <Link to={`/collections/${collection.id}`} className="collection-card">
      <span className="collection-card-icon"><Icon name="bookmark" /></span>
      <span className="collection-card-copy"><strong>{collection.name}</strong><small>{collection.description || 'A personal music collection'}</small></span>
      <span className={`collection-visibility ${collection.visibility}`}>{collection.visibility}</span>
    </Link>
  );
}

function ProfileLibrarySections({ collections, favorites, isOwner = false }) {
  return (
    <section className="profile-library-sections">
      <div>
        <div className="profile-posts-heading"><h2>Favorite Music</h2></div>
        {favorites.length
          ? <div className="library-song-list">{favorites.map((item) => <LibrarySongCard key={item.id} item={item} collections={[]} removable={false} />)}</div>
          : <p className="profile-library-empty">No favorite songs shared yet.</p>}
      </div>
      <div>
        <div className="profile-posts-heading"><h2>Public collections</h2>{isOwner && <Link to="/saved" className="text-link">Manage library</Link>}</div>
        {collections.length
          ? <div className="collection-list">{collections.map((collection) => <CollectionCard key={collection.id} collection={collection} />)}</div>
          : <p className="profile-library-empty">No public collections yet.</p>}
      </div>
    </section>
  );
}

function CollectionPage({ id, config, session, profile, notify }) {
  const [collection, setCollection] = useState(null);
  const [items, setItems] = useState([]);
  const [libraryItems, setLibraryItems] = useState([]);
  const [libraryHasMore, setLibraryHasMore] = useState(false);
  const [libraryNextOffset, setLibraryNextOffset] = useState(0);
  const [state, setState] = useState('loading');
  const [error, setError] = useState('');
  const [hasMore, setHasMore] = useState(false);
  const [nextOffset, setNextOffset] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [selectedSong, setSelectedSong] = useState('');
  const [editing, setEditing] = useState(false);
  const [editForm, setEditForm] = useState({ name: '', description: '', visibility: 'private' });
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (!config?.supabaseConfigured) { setState('preview'); return undefined; }
    let active = true;
    setState('loading');
    setLibraryItems([]);
    setLibraryHasMore(false);
    setLibraryNextOffset(0);
    api(`/api/collections/${encodeURIComponent(id)}?limit=50&offset=0`, { session })
      .then(async (data) => {
        if (!active) return;
        setCollection(data.collection);
        setEditForm({ name: data.collection.name, description: data.collection.description, visibility: data.collection.visibility });
        setItems(data.items);
        setHasMore(Boolean(data.hasMore));
        setNextOffset(data.nextOffset ?? data.items.length);
        setState('ready');
        if (session && data.collection.user_id === profile?.id) {
          try {
            const libraryData = await api('/api/library?limit=50&offset=0', { session });
            if (active) {
              setLibraryItems(libraryData.items);
              setLibraryHasMore(Boolean(libraryData.hasMore));
              setLibraryNextOffset(libraryData.nextOffset ?? libraryData.items.length);
            }
          } catch (requestError) {
            if (active) notify(requestError.message);
          }
        }
      })
      .catch((requestError) => { if (active) { setError(requestError.message); setState('error'); } });
    return () => { active = false; };
  }, [id, config, session, profile?.id, notify]);

  async function loadMore() {
    setLoadingMore(true);
    try {
      const data = await api(`/api/collections/${encodeURIComponent(id)}?limit=50&offset=${nextOffset}`, { session });
      setItems((current) => [...current, ...data.items]);
      setHasMore(Boolean(data.hasMore));
      setNextOffset(data.nextOffset ?? (nextOffset + data.items.length));
    } catch (requestError) {
      notify(requestError.message);
    } finally {
      setLoadingMore(false);
    }
  }

  async function loadMoreLibrary() {
    setBusy(true);
    try {
      const data = await api(`/api/library?limit=50&offset=${libraryNextOffset}`, { session });
      setLibraryItems((current) => [...current, ...data.items]);
      setLibraryHasMore(Boolean(data.hasMore));
      setLibraryNextOffset(data.nextOffset ?? (libraryNextOffset + data.items.length));
    } catch (requestError) {
      notify(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function addSong() {
    if (!selectedSong) return;
    setBusy(true);
    try {
      await api(`/api/collections/${encodeURIComponent(id)}/items`, { method: 'POST', session, body: { songId: selectedSong } });
      const data = await api(`/api/collections/${encodeURIComponent(id)}?limit=50&offset=0`, { session });
      setItems(data.items);
      setHasMore(Boolean(data.hasMore));
      setNextOffset(data.nextOffset ?? data.items.length);
      setSelectedSong('');
      notify('Added to collection.');
    } catch (requestError) {
      notify(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function removeItem(item) {
    try {
      await api(`/api/collections/${encodeURIComponent(id)}/items/${encodeURIComponent(item.id)}`, { method: 'DELETE', session });
      setItems((current) => current.filter((entry) => entry.id !== item.id));
    } catch (requestError) {
      notify(requestError.message);
    }
  }

  async function saveCollection(event) {
    event.preventDefault();
    setBusy(true);
    try {
      const data = await api(`/api/collections/${encodeURIComponent(id)}`, { method: 'PUT', session, body: editForm });
      setCollection(data.collection);
      setEditing(false);
      notify('Collection updated.');
    } catch (requestError) {
      notify(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function deleteCollection() {
    setBusy(true);
    try {
      await api(`/api/collections/${encodeURIComponent(id)}`, { method: 'DELETE', session });
      notify('Collection deleted.');
      navigate('/saved');
    } catch (requestError) {
      notify(requestError.message);
      setBusy(false);
    }
  }

  async function shareCollection() {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/collections/${id}`);
      notify('Collection link copied.');
    } catch {
      notify('Could not copy the collection link. Copy the page URL to share it.');
    }
  }

  if (state === 'loading') return <div className="loading-stack" aria-label="Loading collection"><div className="skeleton-card" /></div>;
  if (state === 'preview') return <><ConfigNotice config={config} /><div className="empty-state"><h3>Connect to view collections</h3></div></>;
  if (state === 'error') return <div className="inline-error" role="alert"><strong>Couldn’t load this collection.</strong><span>{error}</span><Link to="/saved" className="text-link">Back to your library</Link></div>;
  if (!collection) return <div className="empty-state"><h3>Collection not found</h3><Link to="/discover" className="text-link">Discover music</Link></div>;

  const isOwner = Boolean(profile?.id && collection.user_id === profile.id);
  const availableSongs = [...new Map(libraryItems.map((item) => [item.song_id, item])).values()]
    .filter((item) => !items.some((existing) => existing.song_id === item.song_id));

  return (
    <>
      <Link to="/saved" className="back-link">← Back to your library</Link>
      <SectionHeading eyebrow="MUSIC COLLECTION" title={collection.name} description={collection.description || 'A collection of songs shared through SoundCircle.'} action={<div className="section-actions">{collection.visibility === 'public' && <button type="button" className="button button-secondary button-small" onClick={shareCollection}>Copy link</button>}{isOwner && <button type="button" className="button button-secondary button-small" onClick={() => setEditing((current) => !current)}>{editing ? 'Cancel edit' : 'Edit collection'}</button>}</div>} />
      <div className="collection-owner-line"><span>{collection.profiles?.username ? `Created by @${collection.profiles.username}` : 'Community collection'}</span><span className={`collection-visibility ${collection.visibility}`}>{collection.visibility}</span></div>
      {editing && isOwner && <form className="collection-form" onSubmit={saveCollection}>
        <label>Collection name<input value={editForm.name} onChange={(event) => setEditForm((current) => ({ ...current, name: event.target.value }))} maxLength={60} required /></label>
        <label>Description<textarea value={editForm.description} onChange={(event) => setEditForm((current) => ({ ...current, description: event.target.value }))} maxLength={300} /></label>
        <label>Visibility<select value={editForm.visibility} onChange={(event) => setEditForm((current) => ({ ...current, visibility: event.target.value }))}><option value="private">Private</option><option value="public">Public</option></select></label>
        <div className="section-actions"><button type="submit" className="button button-primary button-small" disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</button><button type="button" className="button button-danger button-small" onClick={() => setConfirmDelete(true)}>Delete collection</button></div>
      </form>}
      {confirmDelete && <div className="inline-confirm" role="alert"><span>Delete this collection and its items?</span><button type="button" className="button button-secondary button-small" onClick={() => setConfirmDelete(false)} disabled={busy}>Keep it</button><button type="button" className="button button-danger button-small" onClick={deleteCollection} disabled={busy}>{busy ? 'Deleting…' : 'Delete'}</button></div>}
      {isOwner && availableSongs.length > 0 && <div className="collection-add-row"><label htmlFor="collection-song-select">Add a song from your library</label><select id="collection-song-select" value={selectedSong} onChange={(event) => setSelectedSong(event.target.value)}><option value="">Choose a song…</option>{availableSongs.map((item) => <option key={item.song_id} value={item.song_id}>{item.song?.title || 'Untitled song'} — {item.song?.artist || 'Unknown artist'}</option>)}</select><button type="button" className="button button-primary button-small" onClick={addSong} disabled={busy || !selectedSong}>{busy ? 'Adding…' : 'Add song'}</button>{libraryHasMore && <button type="button" className="button button-secondary button-small" onClick={loadMoreLibrary} disabled={busy}>Load more songs</button>}</div>}
      {items.length === 0 ? <div className="empty-state compact"><h3>This collection is empty.</h3>{isOwner && <p>Save music to your library first, then add songs here.</p>}</div> : <div className="library-song-list">{items.map((item) => <LibrarySongCard key={item.id} item={{ ...item, status: 'saved' }} collections={[]} onRemove={() => removeItem(item)} removable={isOwner} statusLabel="Collection item" />)}</div>}
      {hasMore && <div className="load-more-wrap"><button type="button" className="button button-secondary" onClick={loadMore} disabled={loadingMore}>{loadingMore ? 'Loading…' : 'Load more'}</button></div>}
    </>
  );
}

function FollowButton({ username, session, notify }) {
  const [following, setFollowing] = useState(false);
  const [loading, setLoading] = useState(Boolean(session));

  useEffect(() => {
    if (!session) { setFollowing(false); setLoading(false); return; }
    let active = true;
    setLoading(true);
    api(`/api/follows/${encodeURIComponent(username)}`, { session })
      .then((response) => { if (active) { setFollowing(response.following); setLoading(false); } })
      .catch((error) => { if (active) { setLoading(false); notify(error.message); } });
    return () => { active = false; };
  }, [username, session, notify]);

  async function toggleFollow() {
    const nextFollowing = !following;
    setFollowing(nextFollowing);
    setLoading(true);
    try {
      await api(`/api/follows/${encodeURIComponent(username)}`, { method: nextFollowing ? 'POST' : 'DELETE', session });
    } catch (error) {
      setFollowing(!nextFollowing);
      notify(error.message);
    } finally {
      setLoading(false);
    }
  }

  if (!session) return <Link to="/login" className="button button-secondary button-small">Log in to follow</Link>;
  return <button className={`button ${following ? 'button-secondary' : 'button-primary'} button-small`} type="button" onClick={toggleFollow} disabled={loading}>{loading ? 'Please wait…' : following ? 'Following' : 'Follow'}</button>;
}

function ProfileConnections({ username, stats }) {
  const [direction, setDirection] = useState('');
  const [profiles, setProfiles] = useState([]);
  const [nextOffset, setNextOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!direction) return undefined;
    let active = true;
    setProfiles([]);
    setNextOffset(0);
    setHasMore(false);
    setError('');
    setLoading(true);
    api(`/api/profiles/${encodeURIComponent(username)}/connections?direction=${direction}&limit=30&offset=0`)
      .then((data) => {
        if (!active) return;
        setProfiles(data.profiles);
        setNextOffset(data.nextOffset);
        setHasMore(data.hasMore);
      })
      .catch((requestError) => { if (active) setError(requestError.message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [direction, username]);

  async function loadMore() {
    setLoadingMore(true);
    setError('');
    try {
      const data = await api(`/api/profiles/${encodeURIComponent(username)}/connections?direction=${direction}&limit=30&offset=${nextOffset}`);
      setProfiles((current) => [...current, ...data.profiles]);
      setNextOffset(data.nextOffset);
      setHasMore(data.hasMore);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setLoadingMore(false);
    }
  }

  function selectDirection(nextDirection) {
    setDirection((current) => current === nextDirection ? '' : nextDirection);
  }

  return (
    <>
      <div className="profile-stats" aria-label="Profile connections">
        <button type="button" aria-expanded={direction === 'followers'} aria-controls="profile-connections" onClick={() => selectDirection('followers')}>
          <strong>{stats?.followersCount ?? 0}</strong><span>Followers</span>
        </button>
        <button type="button" aria-expanded={direction === 'following'} aria-controls="profile-connections" onClick={() => selectDirection('following')}>
          <strong>{stats?.followingCount ?? 0}</strong><span>Following</span>
        </button>
      </div>
      {direction && <section id="profile-connections" className="profile-connections" aria-labelledby="profile-connections-title">
        <div className="edit-form-heading">
          <h3 id="profile-connections-title">{direction === 'followers' ? 'Followers' : 'Following'}</h3>
          <button type="button" className="icon-button" onClick={() => setDirection('')} aria-label="Close connections list"><Icon name="close" /></button>
        </div>
        {loading && <p className="helper-note" role="status">Loading {direction}…</p>}
        {error && <p className="form-error" role="alert">{error}</p>}
        {!loading && !error && profiles.length === 0 && <p className="empty-inline">No {direction} yet.</p>}
        {profiles.length > 0 && <div className="followed-list">{profiles.map((person) => <Link className="followed-person" to={`/users/${encodeURIComponent(person.username)}`} key={person.id}><Avatar profile={person} /><span className="followed-person-info"><strong>@{person.username}</strong><small>{person.bio || 'Music lover'}</small></span><Icon name="arrow" size={17} /></Link>)}</div>}
        {hasMore && <button type="button" className="button button-secondary button-small" onClick={loadMore} disabled={loadingMore}>{loadingMore ? 'Loading…' : 'Load more'}</button>}
      </section>}
    </>
  );
}

function FavoriteGenreTags({ genres }) {
  const selectedGenres = Array.isArray(genres) ? genres.filter((genre) => MUSIC_GENRES.includes(genre)) : [];
  if (!selectedGenres.length) return null;
  return (
    <ul className="favorite-genre-tags" aria-label="Favorite genres">
      {selectedGenres.map((genre) => <li key={genre}>{genre}</li>)}
    </ul>
  );
}

function ProfilePage({ config, session, profile, onProfileChange, onLogout, notify }) {
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({
    username: profile?.username || '',
    bio: profile?.bio || '',
    avatarUrl: profile?.avatar_url || '',
    favoriteGenres: profile?.favorite_genres || [],
  });
  const [recommendations, setRecommendations] = useState([]);
  const [profileCollections, setProfileCollections] = useState([]);
  const [favoriteMusic, setFavoriteMusic] = useState([]);
  const [stats, setStats] = useState(null);
  const [state, setState] = useState('loading');
  const [error, setError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [saveBusy, setSaveBusy] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [nextOffset, setNextOffset] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    setForm({
      username: profile?.username || '',
      bio: profile?.bio || '',
      avatarUrl: profile?.avatar_url || '',
      favoriteGenres: profile?.favorite_genres || [],
    });
  }, [profile]);

  useEffect(() => {
    if (!profile?.username || !config?.supabaseConfigured) { setStats(null); setState('empty'); return; }
    let active = true;
    api(`/api/profiles/${encodeURIComponent(profile.username)}?limit=20&offset=0`, { session })
      .then((data) => {
        if (!active) return;
        setRecommendations(data.recommendations);
        setStats(data.stats);
        setHasMore(Boolean(data.hasMore));
        setNextOffset(data.nextOffset ?? data.recommendations.length);
        setState('ready');
      })
      .catch((requestError) => { if (active) { setError(requestError.message); setState('error'); } });
    return () => { active = false; };
  }, [profile?.username, config, session]);

  useEffect(() => {
    if (!session || !profile?.username || !config?.supabaseConfigured) {
      setProfileCollections([]);
      setFavoriteMusic([]);
      return undefined;
    }
    let active = true;
    Promise.all([
      api('/api/collections', { session }),
      api('/api/library?status=favorite&limit=20&offset=0', { session }),
    ]).then(([collectionData, libraryData]) => {
      if (!active) return;
      setProfileCollections(collectionData.collections.filter((item) => item.visibility === 'public'));
      setFavoriteMusic(libraryData.items);
    }).catch((requestError) => { if (active) notify(requestError.message); });
    return () => { active = false; };
  }, [session, profile?.username, config, notify]);

  const toggleSave = useRecommendationSave(setRecommendations, session, notify);

  async function loadMore() {
    setLoadingMore(true);
    try {
      const data = await api(`/api/profiles/${encodeURIComponent(profile.username)}?limit=20&offset=${nextOffset}`, { session });
      setRecommendations((current) => [...current, ...data.recommendations]);
      setHasMore(Boolean(data.hasMore));
      setNextOffset(data.nextOffset ?? (nextOffset + data.recommendations.length));
    } catch (requestError) {
      notify(requestError.message);
    } finally {
      setLoadingMore(false);
    }
  }

  async function saveProfile(event) {
    event.preventDefault();
    setSaveError('');
    setSaveBusy(true);
    try {
      const data = await api('/api/profile', { method: 'PUT', session, body: form });
      onProfileChange(data.profile);
      setEditing(false);
      notify('Profile updated.');
    } catch (requestError) {
      setSaveError(requestError.message);
    } finally {
      setSaveBusy(false);
    }
  }

  function toggleFavoriteGenre(genre) {
    setForm((current) => {
      const currentGenres = Array.isArray(current.favoriteGenres) ? current.favoriteGenres : [];
      if (currentGenres.includes(genre)) {
        return { ...current, favoriteGenres: currentGenres.filter((item) => item !== genre) };
      }
      if (currentGenres.length >= MAX_FAVORITE_GENRES) return current;
      return { ...current, favoriteGenres: [...currentGenres, genre] };
    });
  }

  if (!session) return <div className="empty-state"><div className="empty-icon"><Icon name="user" /></div><h3>Your profile is waiting</h3><p>Sign in to set up your username, picture, and bio.</p><Link to="/login" className="button button-primary">Log in</Link></div>;
  return (
    <>
      <SectionHeading
        eyebrow="YOUR MUSICAL IDENTITY"
        title="Your profile"
        description="A little about you, and the songs you’ve shared."
        action={(
          <div className="section-actions">
            {!editing && <button type="button" className="button button-secondary button-small" onClick={() => { setSaveError(''); setEditing(true); }}>Edit profile</button>}
            <button type="button" className="button button-secondary button-small" onClick={onLogout}><Icon name="logout" size={14} /> Log out</button>
          </div>
        )}
      />
      <section className="profile-header-card">
        <Avatar profile={profile} size="large" />
        <div className="profile-header-copy"><h2>@{profile?.username}</h2><p>{profile?.bio || 'Add a bio to tell your music circle a little about you.'}</p><FavoriteGenreTags genres={profile?.favorite_genres} /><span className="profile-member">Member since {profile?.created_at ? new Date(profile.created_at).toLocaleDateString(undefined, { month: 'long', year: 'numeric' }) : 'recently'}</span></div>
      </section>
      {state === 'ready' && <ProfileConnections username={profile.username} stats={stats} />}
      {state === 'ready' && <ProfileLibrarySections collections={profileCollections} favorites={favoriteMusic} isOwner />}
      {editing && (
        <form className="profile-edit-form" onSubmit={saveProfile}>
          <div className="edit-form-heading">
            <h3>Edit your profile</h3>
            <button type="button" className="icon-button" onClick={() => {
              setForm({
                username: profile?.username || '',
                bio: profile?.bio || '',
                avatarUrl: profile?.avatar_url || '',
                favoriteGenres: profile?.favorite_genres || [],
              });
              setEditing(false);
              setSaveError('');
            }} aria-label="Close profile editor"><Icon name="close" /></button>
          </div>
          <label>Username<input value={form.username} onChange={(event) => setForm({ ...form, username: event.target.value })} minLength={3} maxLength={24} pattern="[A-Za-z0-9_]+" required /></label>
          <label>Profile picture URL <span className="muted">(optional, HTTPS)</span><input type="url" value={form.avatarUrl} onChange={(event) => setForm({ ...form, avatarUrl: event.target.value })} placeholder="https://…" /></label>
          <label>Bio<textarea value={form.bio} onChange={(event) => setForm({ ...form, bio: event.target.value })} maxLength={160} placeholder="What kind of music do you love?" /></label>
          <fieldset className="favorite-genre-picker">
            <legend>Favorite genres <span className="muted">(choose up to {MAX_FAVORITE_GENRES})</span></legend>
            <div className="favorite-genre-options">
              {MUSIC_GENRES.map((genre) => {
                const checked = form.favoriteGenres.includes(genre);
                const limitReached = form.favoriteGenres.length >= MAX_FAVORITE_GENRES;
                return (
                  <label className={`favorite-genre-option${checked ? ' selected' : ''}`} key={genre}>
                    <input type="checkbox" checked={checked} disabled={!checked && limitReached} onChange={() => toggleFavoriteGenre(genre)} />
                    <span>{genre}</span>
                  </label>
                );
              })}
            </div>
            <small>{form.favoriteGenres.length} of {MAX_FAVORITE_GENRES} selected. Preferences help personalize For You.</small>
          </fieldset>
          {saveError && <p className="form-error" role="alert">{saveError}</p>}
          <button className="button button-primary" type="submit" disabled={saveBusy}>{saveBusy ? 'Saving…' : 'Save profile'}</button>
        </form>
      )}
      <div className="profile-posts-heading"><h2>Your recommendations</h2><div className="profile-posts-links"><Link to="/saved" className="text-link"><Icon name="bookmark" size={15} />Music library</Link><Link to="/create" className="text-link">Share a song <Icon name="arrow" size={15} /></Link></div></div>
      {state === 'loading' && <div className="skeleton-card" />}
      {state === 'error' && <div className="inline-error" role="alert">{error}</div>}
      {state === 'empty' && <div className="setup-notice">Connect Supabase to load your recommendations.</div>}
      {state === 'ready' && recommendations.length === 0 && <div className="empty-state compact"><h3>No recommendations yet</h3><p>Share one song and tell your circle why you love it.</p><Link to="/create" className="button button-primary">Recommend a song</Link></div>}
      {state === 'ready' && recommendations.map((post) => <RecommendationCard key={post.id} post={post} onSave={() => toggleSave(post)} />)}
      {state === 'ready' && hasMore && <div className="load-more-wrap"><button type="button" className="button button-secondary" onClick={loadMore} disabled={loadingMore}>{loadingMore ? 'Loading…' : 'Load more'}</button></div>}
    </>
  );
}

function PublicProfilePage({ username, config, session, profile, notify }) {
  const [data, setData] = useState(null);
  const [state, setState] = useState('loading');
  const [error, setError] = useState('');
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    if (!config?.supabaseConfigured) { setState('preview'); return; }
    let active = true;
    Promise.all([
      api(`/api/profiles/${encodeURIComponent(username)}?limit=20&offset=0`, { session }),
      api(`/api/profiles/${encodeURIComponent(username)}/collections`, { session }),
      api(`/api/profiles/${encodeURIComponent(username)}/library?status=favorite&limit=20&offset=0`, { session }),
    ])
      .then(([response, collectionData, libraryData]) => {
        if (active) {
          setData({ ...response, collections: collectionData.collections, favoriteMusic: libraryData.items });
          setState('ready');
        }
      })
      .catch((requestError) => { if (active) { setError(requestError.message); setState('error'); } });
    return () => { active = false; };
  }, [username, config, session]);

  const setRecommendations = useCallback((updater) => {
    setData((current) => current ? { ...current, recommendations: updater(current.recommendations) } : current);
  }, []);
  const toggleSave = useRecommendationSave(setRecommendations, session, notify);

  async function loadMore() {
    if (!data?.hasMore) return;
    setLoadingMore(true);
    try {
      const next = await api(`/api/profiles/${encodeURIComponent(username)}?limit=20&offset=${data.nextOffset}`, { session });
      setData((current) => current ? {
        ...current,
        recommendations: [...current.recommendations, ...next.recommendations],
        hasMore: next.hasMore,
        nextOffset: next.nextOffset,
      } : current);
    } catch (requestError) {
      notify(requestError.message);
    } finally {
      setLoadingMore(false);
    }
  }

  const sample = previewPosts.find((post) => post.author.username.toLowerCase() === username.toLowerCase());
  const isOwnProfile = Boolean(profile?.username && profile.username.toLowerCase() === username.toLowerCase());

  if (state === 'preview' && sample) {
    return <><ConfigNotice config={config} /><SectionHeading eyebrow="COMMUNITY MEMBER" title={`@${sample.author.username}`} description="A music lover sharing songs with the community." /> <RecommendationCard post={{ ...sample, preview: true }} /></>;
  }
  if (state === 'loading') return <div className="skeleton-card" />;
  if (state === 'error' || state === 'preview') return <div className="empty-state"><h3>{state === 'error' ? 'Profile not available' : 'Connect to meet this listener'}</h3><p>{error || 'Public profiles will appear when the community database is connected.'}</p><Link to="/home" className="text-link">Back to community</Link></div>;
  return (
    <>
      <SectionHeading eyebrow="COMMUNITY MEMBER" title={`@${data.profile.username}`} description={data.profile.bio || 'A music lover sharing songs with the community.'} action={!isOwnProfile && <FollowButton username={data.profile.username} session={session} notify={notify} />} />
      <section className="profile-header-card"><Avatar profile={data.profile} size="large" /><div className="profile-header-copy"><h2>@{data.profile.username}</h2><p>{data.profile.bio}</p><FavoriteGenreTags genres={data.profile.favorite_genres} /></div></section>
      <ProfileConnections username={data.profile.username} stats={data.stats} />
      <ProfileLibrarySections collections={data.collections} favorites={data.favoriteMusic} isOwner={isOwnProfile} />
      <h2 className="profile-posts-heading">Song recommendations</h2>
      {data.recommendations.length ? data.recommendations.map((post) => <RecommendationCard key={post.id} post={post} onSave={() => toggleSave(post)} />) : <div className="empty-state compact"><h3>No recommendations yet</h3></div>}
      {data.hasMore && <div className="load-more-wrap"><button type="button" className="button button-secondary" onClick={loadMore} disabled={loadingMore}>{loadingMore ? 'Loading…' : 'Load more'}</button></div>}
    </>
  );
}

createRoot(document.getElementById('root')).render(<App />);
