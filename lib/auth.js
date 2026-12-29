import crypto from 'node:crypto';

export const ACCESS_COOKIE = 'ev_access_token';
export const REFRESH_COOKIE = 'ev_refresh_token';

const REFRESH_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export function parseCookies(header = '') {
  const cookies = {};
  if (!header) return cookies;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const raw = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(raw);
    } catch {
      cookies[key] = raw;
    }
  }
  return cookies;
}

export function baseCookieOptions(req) {
  const proto = (req.get('x-forwarded-proto') || '').split(',')[0].trim().toLowerCase();
  return {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: Boolean(req.secure || proto === 'https'),
  };
}

export function setSessionCookies(req, res, session) {
  if (!session?.access_token || !session?.refresh_token) return;
  const opts = baseCookieOptions(req);
  const accessMaxAge = Math.max(60, Number(session.expires_in) || 3600) * 1000;
  res.cookie(ACCESS_COOKIE, session.access_token, { ...opts, maxAge: accessMaxAge });
  res.cookie(REFRESH_COOKIE, session.refresh_token, { ...opts, maxAge: REFRESH_MAX_AGE_MS });
}

export function clearSessionCookies(req, res) {
  const opts = baseCookieOptions(req);
  res.clearCookie(ACCESS_COOKIE, opts);
  res.clearCookie(REFRESH_COOKIE, opts);
}

export function verifyAdminKey(expectedKey, providedKey) {
  if (!expectedKey || typeof providedKey !== 'string' || !providedKey) return false;
  const a = crypto.createHash('sha256').update(expectedKey).digest();
  const b = crypto.createHash('sha256').update(providedKey).digest();
  return crypto.timingSafeEqual(a, b);
}

export function parseAdminEmails(raw = '') {
  return new Set(
    String(raw)
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
}

export function isAdminUser(user, adminEmails = new Set()) {
  if (!user) return false;
  if (user.app_metadata?.role === 'admin') return true;
  const email = (user.email || '').toLowerCase();
  return Boolean(email && adminEmails.has(email));
}

export function serializeUser(user, adminEmails = new Set()) {
  if (!user) return null;
  return {
    id: user.id,
    email: user.email,
    name: user.user_metadata?.name || user.email?.split('@')[0] || 'User',
    rollNo: user.user_metadata?.roll_no || '',
    role: isAdminUser(user, adminEmails) ? 'admin' : 'attendee',
  };
}

export function createRateLimiter({ windowMs = 15 * 60 * 1000, max = 25 } = {}) {
  const hits = new Map();

  return function rateLimit(bucket) {
    return (req, res, next) => {
      const now = Date.now();
      if (hits.size > 500) {
        for (const [k, entry] of hits) {
          if (entry.resetAt <= now) hits.delete(k);
        }
      }

      const key = `${req.ip || 'unknown'}:${bucket}`;
      let entry = hits.get(key);
      if (!entry || entry.resetAt <= now) {
        entry = { count: 0, resetAt: now + windowMs };
        hits.set(key, entry);
      }

      entry.count += 1;
      if (entry.count > max) {
        const retryAfter = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
        res.set('Retry-After', String(retryAfter));
        return res.status(429).json({
          error: 'Too many attempts. Please wait a few minutes and try again.',
        });
      }
      next();
    };
  };
}

export function createSessionResolver({ db, createAuthClient, refreshCacheMs = 5000 } = {}) {
  // Single-flight + brief grace cache prevents concurrent or back-to-back page-load
  // requests with an expired access token from racing on Supabase refresh-token rotation.
  const refreshInFlight = new Map();
  const recentRefreshes = new Map();

  function pruneRecent(now) {
    if (recentRefreshes.size <= 200) return;
    for (const [k, entry] of recentRefreshes) {
      if (entry.expiresAt <= now) recentRefreshes.delete(k);
    }
  }

  async function resolveSession(req, res) {
    if (req._sessionResolved) return req.user || null;
    req._sessionResolved = true;

    const cookies = parseCookies(req.headers.cookie);
    const accessToken = cookies[ACCESS_COOKIE];
    const refreshToken = cookies[REFRESH_COOKIE];

    if (accessToken) {
      try {
        const { data, error } = await db.auth.getUser(accessToken);
        if (!error && data?.user) {
          req.user = data.user;
          req.accessToken = accessToken;
          return data.user;
        }
      } catch {
        // Fall through to refresh token check on transient verification error.
      }
    }

    if (refreshToken) {
      const now = Date.now();
      const cached = recentRefreshes.get(refreshToken);
      if (cached) {
        if (cached.expiresAt > now) {
          setSessionCookies(req, res, cached.session);
          req.user = cached.user;
          req.accessToken = cached.session.access_token;
          return cached.user;
        }
        recentRefreshes.delete(refreshToken);
      }

      try {
        let pending = refreshInFlight.get(refreshToken);
        if (!pending) {
          pending = createAuthClient()
            .auth.refreshSession({ refresh_token: refreshToken })
            .finally(() => refreshInFlight.delete(refreshToken));
          refreshInFlight.set(refreshToken, pending);
        }
        const { data, error } = await pending;
        if (!error && data?.session && data?.user) {
          pruneRecent(Date.now());
          recentRefreshes.set(refreshToken, {
            session: data.session,
            user: data.user,
            expiresAt: Date.now() + refreshCacheMs,
          });
          setSessionCookies(req, res, data.session);
          req.user = data.user;
          req.accessToken = data.session.access_token;
          return data.user;
        }
      } catch {
        // Fall through and clear invalid cookies below.
      }
      clearSessionCookies(req, res);
    } else if (accessToken) {
      clearSessionCookies(req, res);
    }

    req.user = null;
    return null;
  }

  resolveSession.invalidateRefresh = (refreshToken) => {
    if (refreshToken) recentRefreshes.delete(refreshToken);
  };

  return resolveSession;
}
