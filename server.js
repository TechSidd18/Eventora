import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import nodemailer from 'nodemailer';
import { createClient } from '@supabase/supabase-js';
import {
  ACCESS_COOKIE,
  REFRESH_COOKIE,
  clearSessionCookies,
  createRateLimiter,
  createSessionResolver,
  isAdminUser,
  parseAdminEmails,
  parseCookies,
  serializeUser,
  setSessionCookies,
} from './lib/auth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SUPABASE_CLIENT_OPTIONS = {
  auth: {
    persistSession: false,
    autoRefreshToken: false,
    detectSessionInUrl: false,
  },
};

const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export function normalizeSupabaseUrl(raw = '') {
  const trimmed = String(raw).trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    const cleanedPath = parsed.pathname
      .replace(/\/(rest|auth|storage|functions|realtime)\/v1\/?.*$/i, '')
      .replace(/\/+$/, '');
    return `${parsed.origin}${cleanedPath}`;
  } catch {
    return trimmed;
  }
}

function getOriginUrl(req, fallbackPort = 3000) {
  const protoHeader = (req.get('x-forwarded-proto') || '').split(',')[0].trim().toLowerCase();
  const proto = protoHeader === 'https' || req.secure ? 'https' : 'http';
  const host = req.get('host') || `localhost:${fallbackPort}`;
  const safeHost = /^[a-zA-Z0-9.-]+(:\d+)?$/.test(host) ? host : `localhost:${fallbackPort}`;
  return `${proto}://${safeHost}`;
}

function describeDbError(error, fallback) {
  console.error(fallback, error);
  const msg = String(error?.message || '');
  const code = String(error?.code || '');
  if (
    code === 'PGRST125'
    || /invalid path specified in request url/i.test(msg)
  ) {
    return {
      status: 502,
      code: 'INVALID_SUPABASE_URL',
      error: 'SUPABASE_URL looks malformed (remove trailing /rest/v1 from .env and restart the server).',
    };
  }
  if (
    code === '42501'
    || /permission denied/i.test(msg)
  ) {
    return {
      status: 503,
      code: 'DB_PERMISSION_DENIED',
      error: 'Database permission denied for service_role. Run the GRANT statements from schema.sql in Supabase SQL Editor.',
    };
  }
  if (
    code === 'PGRST205'
    || code === '42P01'
    || /relation .* does not exist|could not find the (table|view)|schema cache/i.test(msg)
  ) {
    return {
      status: 503,
      code: 'SCHEMA_MISSING',
      error: 'Supabase tables are missing. Paste schema.sql into your Supabase SQL Editor and run it.',
    };
  }
  if (/invalid api key|unauthorized|jwt|forbidden/i.test(msg)) {
    return {
      status: 502,
      code: 'INVALID_CREDENTIALS',
      error: 'Supabase rejected the server key. Check SUPABASE_URL and SUPABASE_SERVICE_KEY in .env.',
    };
  }
  if (/fetch failed|enotfound|econnrefused|etimedout/i.test(msg)) {
    return {
      status: 502,
      code: 'NETWORK_ERROR',
      error: 'Cannot reach Supabase from this server. Check SUPABASE_URL and network access.',
    };
  }
  return { status: 500, code: 'DB_ERROR', error: fallback };
}

export function createApp({
  db,
  createAuthClient,
  adminEmails = new Set(),
  port = 3000,
  rateLimitOptions,
  sendEmail = null,
} = {}) {
  if (!db) throw new Error('Supabase db client is required');
  if (!createAuthClient) throw new Error('createAuthClient factory is required');

  const app = express();
  const resolveSession = createSessionResolver({ db, createAuthClient });
  const rateLimit = createRateLimiter(rateLimitOptions);

  app.disable('x-powered-by');
  app.use(express.json({ limit: '16kb' }));

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      const origin = req.get('origin');
      if (origin) {
        try {
          const host = req.get('host');
          if (!host || new URL(origin).host !== host) {
            return res.status(403).json({ error: 'Cross-origin request blocked' });
          }
        } catch {
          return res.status(403).json({ error: 'Invalid origin header' });
        }
      }
    }
    next();
  });

  app.get(['/', '/index.html'], asyncHandler(async (req, res) => {
    const user = await resolveSession(req, res);
    if (!user) return res.redirect('/login.html');
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
  }));

  app.use(express.static(path.join(__dirname, 'public')));

  const requireAuth = asyncHandler(async (req, res, next) => {
    const user = await resolveSession(req, res);
    if (!user) return res.status(401).json({ error: 'Please sign in to continue' });
    next();
  });

  const requireAdmin = asyncHandler(async (req, res, next) => {
    const user = await resolveSession(req, res);
    if (!user) return res.status(401).json({ error: 'Please sign in to continue' });
    if (!isAdminUser(user, adminEmails)) {
      return res.status(403).json({ error: 'Organiser access required' });
    }
    next();
  });

  app.get('/api/auth/session', asyncHandler(async (req, res) => {
    const user = await resolveSession(req, res);
    res.json({ user: serializeUser(user, adminEmails) });
  }));

  app.post('/api/auth/login', rateLimit('login'), asyncHandler(async (req, res) => {
    const email = String(req.body?.email ?? '').trim().toLowerCase();
    const password = String(req.body?.password ?? '');
    const requestedRole = req.body?.role === 'admin' ? 'admin' : 'attendee';

    if (!EMAIL_RE.test(email) || email.length > 160 || !password) {
      return res.status(400).json({ error: 'Enter a valid email and password' });
    }

    const { data, error } = await createAuthClient().auth.signInWithPassword({ email, password });
    if (error) {
      if (error.code === 'email_not_confirmed' || /not confirmed/i.test(error.message || '')) {
        return res.status(403).json({
          error: 'Please verify your email with the OTP code sent to your inbox.',
          code: 'email_not_confirmed',
        });
      }
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    if (!data?.session || !data?.user) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    const verifiedUser = await finalizeAdminIntent(data.user);
    const userIsAdmin = isAdminUser(verifiedUser, adminEmails);
    if (requestedRole === 'admin' && !userIsAdmin) {
      return res.status(403).json({
        error: 'This account is a Participant account. Switch to Participant or ask an organiser to add you in Admin Panel.',
      });
    }

    setSessionCookies(req, res, data.session);
    res.json({
      ok: true,
      user: serializeUser(verifiedUser, adminEmails),
      redirectTo: requestedRole === 'admin' || userIsAdmin ? '/admin.html' : '/',
    });
  }));

  async function canGrantAdminOnSignup(email) {
    if (adminEmails.has(email)) return true;
    if (adminEmails.size > 0) return false;
    const { data, error } = await db.auth.admin.listUsers({ perPage: 200 });
    if (error) return false;
    return !(data?.users || []).some((u) => isAdminUser(u, adminEmails));
  }

  async function finalizeAdminIntent(user) {
    if (!user || isAdminUser(user, adminEmails)) return user;
    if (user.user_metadata?.signup_intent !== 'admin') return user;
    const email = (user.email || '').toLowerCase();
    if (!(await canGrantAdminOnSignup(email))) return user;
    const { data: updated } = await db.auth.admin.updateUserById(user.id, {
      app_metadata: { ...(user.app_metadata || {}), role: 'admin' },
      user_metadata: { ...(user.user_metadata || {}), signup_intent: null },
    });
    return updated?.user || user;
  }

  async function findAuthUserByEmail(email) {
    for (let page = 1; page <= 5; page += 1) {
      const { data, error } = await db.auth.admin.listUsers({ page, perPage: 200 });
      if (error) return { user: null, error };
      const users = data?.users || [];
      const match = users.find((u) => (u.email || '').toLowerCase() === email);
      if (match) return { user: match, error: null };
      if (users.length < 200) break;
    }
    return { user: null, error: null };
  }

  async function sendOtpEmail(to, otp, purpose = 'verify your Eventora account') {
    await sendEmail({
      to,
      subject: `${otp} is your Eventora verification code`,
      text: `Your Eventora OTP to ${purpose} is: ${otp}\n\nThis code expires soon. If you did not request this, ignore this email.`,
      html: `
        <div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:460px;margin:0 auto;padding:24px;border:1px solid #e5e7eb;border-radius:14px;">
          <h2 style="margin:0 0 8px;color:#12102b;">Eventora Verification Code</h2>
          <p style="margin:0 0 18px;color:#4b5563;font-size:15px;">Use this numeric OTP to ${purpose}:</p>
          <div style="background:#f5f6fb;border:1px solid #daddef;border-radius:10px;padding:16px;text-align:center;font-family:ui-monospace,Menlo,monospace;font-size:30px;font-weight:800;letter-spacing:8px;color:#12102b;">${otp}</div>
          <p style="margin:18px 0 0;color:#6b7280;font-size:13px;">If you did not request this code, you can safely ignore this email.</p>
        </div>
      `,
    });
  }

  app.post('/api/auth/signup', rateLimit('signup'), asyncHandler(async (req, res) => {
    const name = String(req.body?.name ?? '').trim();
    const rollNo = String(req.body?.rollNo ?? '').trim();
    const email = String(req.body?.email ?? '').trim().toLowerCase();
    const password = String(req.body?.password ?? '');
    const role = req.body?.role === 'admin' ? 'admin' : 'attendee';

    if (!name || name.length > 80) {
      return res.status(400).json({ error: 'Enter your full name (up to 80 characters)' });
    }
    if (role === 'attendee' && (!rollNo || rollNo.length > 40)) {
      return res.status(400).json({ error: 'Enter your College ID / Roll No (up to 40 characters)' });
    }
    if (!EMAIL_RE.test(email) || email.length > 160) {
      return res.status(400).json({ error: 'Enter a valid email address' });
    }
    if (password.length < 8 || password.length > 128) {
      return res.status(400).json({ error: 'Password must be between 8 and 128 characters' });
    }

    if (role === 'admin') {
      const allowed = await canGrantAdminOnSignup(email);
      if (!allowed) {
        return res.status(403).json({
          error: 'An organiser already exists. Ask an existing organiser to add your email from the Organiser Team panel, or add it to ADMIN_EMAILS in .env.',
        });
      }
    }

    const emailRedirectTo = `${getOriginUrl(req, port)}/login.html?confirmed=1`;
    const metadata = role === 'admin'
      ? { name, signup_intent: 'admin' }
      : { name, roll_no: rollNo };

    if (sendEmail) {
      const { user: existing, error: lookupErr } = await findAuthUserByEmail(email);
      if (lookupErr) {
        return res.status(500).json({ error: 'Could not check account status' });
      }
      if (existing) {
        const isConfirmed = Boolean(existing.email_confirmed_at || existing.confirmed_at || existing.confirmed);
        if (isConfirmed) {
          return res.status(409).json({ error: 'An account with this email already exists. Please sign in.' });
        }

        await db.auth.admin.updateUserById(existing.id, { password, user_metadata: metadata });
        const { data: linkData, error: linkErr } = await db.auth.admin.generateLink({
          type: 'magiclink',
          email,
        });
        const otp = linkData?.properties?.email_otp;
        if (linkErr || !otp) {
          return res.status(500).json({ error: linkErr?.message || 'Could not generate OTP code' });
        }
        try {
          await sendOtpEmail(email, otp);
        } catch (mailErr) {
          console.error('SMTP send failed:', mailErr);
          return res.status(502).json({ error: 'Could not send OTP email. Check SMTP_USER and SMTP_PASS in .env.' });
        }
        return res.status(202).json({
          ok: true,
          requiresOtp: true,
          otpType: 'email',
          email,
          message: 'Verification OTP sent to your email. Enter the numeric code below.',
        });
      }

      const { data: linkData, error: linkErr } = await db.auth.admin.generateLink({
        type: 'signup',
        email,
        password,
        options: { data: metadata },
      });
      const otp = linkData?.properties?.email_otp;
      if (linkErr || !otp) {
        return res.status(400).json({ error: linkErr?.message || 'Sign up failed' });
      }
      try {
        await sendOtpEmail(email, otp);
      } catch (mailErr) {
        console.error('SMTP send failed:', mailErr);
        return res.status(502).json({ error: 'Could not send OTP email. Check SMTP_USER and SMTP_PASS in .env.' });
      }
      return res.status(202).json({
        ok: true,
        requiresOtp: true,
        otpType: 'signup',
        email,
        message: 'Verification OTP sent to your email. Enter the numeric code below.',
      });
    }

    const { data, error } = await createAuthClient().auth.signUp({
      email,
      password,
      options: { data: metadata, emailRedirectTo },
    });

    if (error) {
      if (error.code === 'user_already_exists' || /already.*(registered|exists)/i.test(error.message || '')) {
        return res.status(409).json({ error: 'An account with this email already exists. Please sign in.' });
      }
      return res.status(400).json({ error: error.message || 'Sign up failed' });
    }

    if (data?.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
      return res.status(202).json({
        ok: true,
        requiresOtp: true,
        otpType: 'signup',
        email,
        message: 'If this email is not registered yet, check your inbox for the verification OTP.',
      });
    }

    if (data?.session && data?.user) {
      let signedUser = data.user;
      if (role === 'admin' && await canGrantAdminOnSignup(email)) {
        const { data: updated } = await db.auth.admin.updateUserById(signedUser.id, {
          app_metadata: { ...(signedUser.app_metadata || {}), role: 'admin' },
        });
        if (updated?.user) signedUser = updated.user;
      }
      setSessionCookies(req, res, data.session);
      const userIsAdmin = isAdminUser(signedUser, adminEmails);
      return res.status(201).json({
        ok: true,
        user: serializeUser(signedUser, adminEmails),
        redirectTo: role === 'admin' || userIsAdmin ? '/admin.html' : '/',
      });
    }

    res.status(202).json({
      ok: true,
      requiresOtp: true,
      otpType: 'signup',
      email,
      message: 'Verification OTP sent to your email. Enter the code below to confirm your account.',
    });
  }));

  app.post('/api/auth/send-otp', rateLimit('send-otp'), asyncHandler(async (req, res) => {
    const email = String(req.body?.email ?? '').trim().toLowerCase();
    if (!EMAIL_RE.test(email) || email.length > 160) {
      return res.status(400).json({ error: 'Enter a valid email address' });
    }

    if (sendEmail) {
      const { user: existing } = await findAuthUserByEmail(email);
      if (existing) {
        const { data: linkData, error: linkErr } = await db.auth.admin.generateLink({
          type: 'magiclink',
          email,
        });
        const otp = linkData?.properties?.email_otp;
        if (!linkErr && otp) {
          try {
            await sendOtpEmail(email, otp, 'sign in to Eventora');
          } catch (mailErr) {
            console.error('SMTP send failed:', mailErr);
            return res.status(502).json({ error: 'Could not send OTP email. Check SMTP_USER and SMTP_PASS in .env.' });
          }
        }
      }
    } else {
      await createAuthClient().auth.signInWithOtp({
        email,
        options: {
          shouldCreateUser: false,
          emailRedirectTo: `${getOriginUrl(req, port)}/login.html`,
        },
      }).catch(() => {});
    }

    res.json({
      ok: true,
      otpType: 'email',
      email,
      message: 'If an account exists for this email, a sign-in OTP has been sent to your inbox.',
    });
  }));

  app.post('/api/auth/verify-otp', rateLimit('verify-otp'), asyncHandler(async (req, res) => {
    const email = String(req.body?.email ?? '').trim().toLowerCase();
    const token = String(req.body?.token ?? '').trim();
    const requestedType = req.body?.type === 'signup' ? 'signup' : 'email';
    const requestedRole = req.body?.role === 'admin' ? 'admin' : 'attendee';

    if (!EMAIL_RE.test(email) || email.length > 160) {
      return res.status(400).json({ error: 'Enter a valid email address' });
    }
    if (!/^\d{4,10}$/.test(token)) {
      return res.status(400).json({ error: 'Enter the numeric OTP code sent to your email' });
    }

    let result = await createAuthClient().auth.verifyOtp({
      email,
      token,
      type: requestedType,
    });

    if ((result.error || !result.data?.session) && requestedType === 'signup') {
      result = await createAuthClient().auth.verifyOtp({
        email,
        token,
        type: 'email',
      });
    }

    if (result.error || !result.data?.session || !result.data?.user) {
      return res.status(400).json({ error: 'Invalid or expired OTP code. Please try again.' });
    }

    const verifiedUser = await finalizeAdminIntent(result.data.user);

    const userIsAdmin = isAdminUser(verifiedUser, adminEmails);
    if (requestedRole === 'admin' && !userIsAdmin) {
      return res.status(403).json({
        error: 'This account does not have organiser access. Switch to Participant or ask an organiser to add you in Admin Panel.',
      });
    }

    setSessionCookies(req, res, result.data.session);
    res.json({
      ok: true,
      user: serializeUser(verifiedUser, adminEmails),
      redirectTo: requestedRole === 'admin' || userIsAdmin ? '/admin.html' : '/',
    });
  }));

  app.post('/api/auth/resend-confirmation', rateLimit('resend'), asyncHandler(async (req, res) => {
    const email = String(req.body?.email ?? '').trim().toLowerCase();
    if (!EMAIL_RE.test(email) || email.length > 160) {
      return res.status(400).json({ error: 'Enter a valid email address' });
    }

    if (sendEmail) {
      const { user: existing } = await findAuthUserByEmail(email);
      if (existing && !existing.email_confirmed_at && !existing.confirmed_at) {
        const { data: linkData, error: linkErr } = await db.auth.admin.generateLink({
          type: 'magiclink',
          email,
        });
        const otp = linkData?.properties?.email_otp;
        if (!linkErr && otp) {
          try {
            await sendOtpEmail(email, otp);
          } catch (mailErr) {
            console.error('SMTP resend failed:', mailErr);
            return res.status(502).json({ error: 'Could not send OTP email. Check SMTP_USER and SMTP_PASS in .env.' });
          }
        }
      }
    } else {
      await createAuthClient().auth.resend({
        type: 'signup',
        email,
        options: { emailRedirectTo: `${getOriginUrl(req, port)}/login.html?confirmed=1` },
      }).catch(() => {});
    }

    res.json({
      ok: true,
      message: 'If an unconfirmed account exists for this email, a new verification OTP has been sent.',
    });
  }));

  app.post('/api/auth/forgot-password', rateLimit('forgot'), asyncHandler(async (req, res) => {
    const email = String(req.body?.email ?? '').trim().toLowerCase();
    if (!EMAIL_RE.test(email) || email.length > 160) {
      return res.status(400).json({ error: 'Enter a valid email address' });
    }

    const redirectTo = `${getOriginUrl(req, port)}/login.html`;
    if (sendEmail) {
      const { user: existing } = await findAuthUserByEmail(email);
      if (existing) {
        const { data: linkData, error: linkErr } = await db.auth.admin.generateLink({
          type: 'recovery',
          email,
          options: { redirectTo },
        });
        const resetLink = linkData?.properties?.action_link;
        if (!linkErr && resetLink) {
          await sendEmail({
            to: email,
            subject: 'Reset your Eventora password',
            text: `Reset your Eventora password by opening this link:\n${resetLink}`,
            html: `<p>Click the button below to reset your Eventora password:</p><p><a href="${resetLink}" style="display:inline-block;padding:10px 18px;background:#ffc83d;color:#12102b;font-weight:700;border-radius:8px;text-decoration:none;">Reset Password</a></p>`,
          }).catch((err) => console.error('Reset email error:', err));
        }
      }
    } else {
      await createAuthClient().auth.resetPasswordForEmail(email, { redirectTo }).catch(() => {});
    }

    res.json({
      ok: true,
      message: 'If an account exists for this email, a password reset link has been sent.',
    });
  }));

  app.post('/api/auth/reset-password', rateLimit('reset'), asyncHandler(async (req, res) => {
    const accessToken = String(req.body?.accessToken ?? '').trim();
    const password = String(req.body?.password ?? '');
    if (!accessToken || password.length < 8 || password.length > 128) {
      return res.status(400).json({ error: 'Valid reset token and a password of 8–128 characters are required' });
    }

    const { data, error } = await db.auth.getUser(accessToken);
    if (error || !data?.user) {
      return res.status(401).json({ error: 'Password reset link is invalid or expired. Please request a new one.' });
    }

    const { error: updateErr } = await db.auth.admin.updateUserById(data.user.id, { password });
    if (updateErr) {
      return res.status(400).json({ error: updateErr.message || 'Could not update password' });
    }

    const { data: signInData } = await createAuthClient().auth.signInWithPassword({
      email: data.user.email,
      password,
    });
    if (signInData?.session && signInData?.user) {
      setSessionCookies(req, res, signInData.session);
      return res.json({
        ok: true,
        user: serializeUser(signInData.user, adminEmails),
        redirectTo: isAdminUser(signInData.user, adminEmails) ? '/admin.html' : '/',
      });
    }

    res.json({ ok: true, redirectTo: '/login.html' });
  }));

  app.post('/api/auth/logout', asyncHandler(async (req, res) => {
    const cookies = parseCookies(req.headers.cookie);
    const accessToken = cookies[ACCESS_COOKIE];
    resolveSession.invalidateRefresh(cookies[REFRESH_COOKIE]);
    if (accessToken) {
      await db.auth.admin.signOut(accessToken, 'local').catch(() => {});
    }
    clearSessionCookies(req, res);
    res.json({ ok: true });
  }));

  app.get('/api/events', asyncHandler(async (req, res) => {
    const { data, error } = await db.from('event_list').select('*').order('starts_at');
    if (error) {
      const info = describeDbError(error, 'Could not load events');
      return res.status(info.status).json({ error: info.error, code: info.code });
    }
    res.json(data);
  }));

  app.get('/api/my-registrations', requireAuth, asyncHandler(async (req, res) => {
    const email = String(req.user.email || '').trim().toLowerCase();
    const { data, error } = await db
      .from('registrations')
      .select('*')
      .eq('email', email)
      .order('created_at', { ascending: false });

    if (error) {
      const info = describeDbError(error, 'Could not load your registrations');
      return res.status(info.status).json({ error: info.error, code: info.code });
    }
    res.json(data);
  }));

  app.post('/api/register', requireAuth, asyncHandler(async (req, res) => {
    const event_id = Number(req.body?.event_id);
    const name = String(req.body?.name ?? req.user.user_metadata?.name ?? '').trim();
    const roll_no = String(req.body?.roll_no ?? req.body?.rollNo ?? req.user.user_metadata?.roll_no ?? '').trim();
    const email = String(req.user.email ?? '').trim().toLowerCase();

    if (
      !Number.isInteger(event_id) || event_id <= 0
      || !name || name.length > 80
      || !roll_no || roll_no.length > 40
      || !EMAIL_RE.test(email)
    ) {
      return res.status(400).json({ error: 'Valid event, full name, and College ID / Roll No are required' });
    }

    const { error } = await db.from('registrations').insert({ event_id, name, roll_no, email });
    if (!error) {
      await db.auth.admin.updateUserById(req.user.id, {
        user_metadata: { ...(req.user.user_metadata || {}), name, roll_no },
      }).catch(() => {});
      return res.status(201).json({ ok: true });
    }
    if (error.code === '23505') return res.status(409).json({ error: 'You are already registered for this event' });
    if (error.code === '23503') return res.status(404).json({ error: 'Event not found' });
    if (error.code === 'PGRST204' || error.code === '42703' || /roll_no/i.test(error.message || '')) {
      return res.status(503).json({
        code: 'SCHEMA_UPDATE_REQUIRED',
        error: "Run: alter table registrations add column if not exists roll_no text not null default ''; in Supabase SQL Editor.",
      });
    }
    if ((error.message || '').includes('EVENT_FULL')) return res.status(409).json({ error: 'All seats for this event are booked' });
    res.status(500).json({ error: 'Registration failed, please try again' });
  }));

  app.delete('/api/registrations/:eventId', requireAuth, asyncHandler(async (req, res) => {
    const eventId = Number(req.params.eventId);
    const email = String(req.user.email ?? '').trim().toLowerCase();
    if (!Number.isInteger(eventId) || eventId <= 0) {
      return res.status(400).json({ error: 'Invalid event ID' });
    }

    const { error } = await db
      .from('registrations')
      .delete()
      .eq('event_id', eventId)
      .eq('email', email);

    if (error) return res.status(500).json({ error: 'Could not cancel registration' });
    res.json({ ok: true });
  }));

  app.post('/api/events', requireAdmin, asyncHandler(async (req, res) => {
    const title = String(req.body?.title ?? '').trim();
    const venue = String(req.body?.venue ?? '').trim();
    const startsAtRaw = String(req.body?.starts_at ?? '').trim();
    const seats = Number(req.body?.seats);

    if (
      !title || title.length > 120
      || !venue || venue.length > 120
      || !startsAtRaw || Number.isNaN(Date.parse(startsAtRaw))
      || !Number.isInteger(seats) || seats <= 0 || seats > 100000
    ) {
      return res.status(400).json({ error: 'Enter valid title, venue, date/time, and seat count' });
    }

    const { data, error } = await db
      .from('events')
      .insert({ title, venue, starts_at: new Date(startsAtRaw).toISOString(), seats })
      .select()
      .single();

    if (error) return res.status(500).json({ error: 'Could not create event' });
    res.status(201).json(data);
  }));

  app.get('/api/events/:id/registrations', requireAdmin, asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'Invalid event ID' });
    }

    const { data, error } = await db
      .from('registrations')
      .select('*')
      .eq('event_id', id)
      .order('created_at', { ascending: true });

    if (error) return res.status(500).json({ error: 'Could not load event attendees' });
    res.json(data);
  }));

  app.patch('/api/events/:id', requireAdmin, asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const title = String(req.body?.title ?? '').trim();
    const venue = String(req.body?.venue ?? '').trim();
    const startsAtRaw = String(req.body?.starts_at ?? '').trim();
    const seats = Number(req.body?.seats);

    if (
      !Number.isInteger(id) || id <= 0
      || !title || title.length > 120
      || !venue || venue.length > 120
      || !startsAtRaw || Number.isNaN(Date.parse(startsAtRaw))
      || !Number.isInteger(seats) || seats <= 0 || seats > 100000
    ) {
      return res.status(400).json({ error: 'Enter valid title, venue, date/time, and seat count' });
    }

    const { data, error } = await db
      .from('events')
      .update({ title, venue, starts_at: new Date(startsAtRaw).toISOString(), seats })
      .eq('id', id)
      .select()
      .single();

    if (error) return res.status(500).json({ error: 'Could not update event' });
    res.json(data);
  }));

  app.delete('/api/events/:id', requireAdmin, asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'Invalid event ID' });
    }

    const { error } = await db.from('events').delete().eq('id', id);
    if (error) return res.status(500).json({ error: 'Could not delete event' });
    res.json({ ok: true });
  }));

  app.get('/api/admin/organisers', requireAdmin, asyncHandler(async (req, res) => {
    const { data, error } = await db.auth.admin.listUsers({ perPage: 200 });
    if (error) return res.status(500).json({ error: 'Could not load organisers' });
    const organisers = (data?.users || [])
      .filter((u) => isAdminUser(u, adminEmails))
      .map((u) => ({
        id: u.id,
        email: u.email,
        name: u.user_metadata?.name || u.email?.split('@')[0] || 'Organiser',
        source: adminEmails.has((u.email || '').toLowerCase()) ? 'env' : 'panel',
      }));
    res.json(organisers);
  }));

  app.post('/api/admin/organisers', requireAdmin, asyncHandler(async (req, res) => {
    const email = String(req.body?.email ?? '').trim().toLowerCase();
    if (!EMAIL_RE.test(email) || email.length > 160) {
      return res.status(400).json({ error: 'Enter a valid email address' });
    }

    const { data, error } = await db.auth.admin.listUsers({ perPage: 200 });
    if (error) return res.status(500).json({ error: 'Could not look up users' });

    const target = (data?.users || []).find((u) => (u.email || '').toLowerCase() === email);
    if (!target) {
      return res.status(404).json({ error: 'No registered user found with this email. Ask them to sign up first.' });
    }

    const { error: updateErr } = await db.auth.admin.updateUserById(target.id, {
      app_metadata: { ...(target.app_metadata || {}), role: 'admin' },
    });
    if (updateErr) return res.status(500).json({ error: 'Could not grant organiser access' });

    res.json({
      ok: true,
      organiser: {
        id: target.id,
        email: target.email,
        name: target.user_metadata?.name || target.email?.split('@')[0] || 'Organiser',
        source: adminEmails.has(email) ? 'env' : 'panel',
      },
    });
  }));

  app.delete('/api/admin/organisers/:id', requireAdmin, asyncHandler(async (req, res) => {
    const id = String(req.params.id || '').trim();
    if (!id) return res.status(400).json({ error: 'Invalid user ID' });
    if (id === req.user.id) {
      return res.status(400).json({ error: 'You cannot remove your own organiser access' });
    }

    const { data, error } = await db.auth.admin.getUserById(id);
    if (error || !data?.user) return res.status(404).json({ error: 'User not found' });
    if (adminEmails.has((data.user.email || '').toLowerCase())) {
      return res.status(400).json({ error: 'This email is configured via ADMIN_EMAILS in .env' });
    }

    const { error: updateErr } = await db.auth.admin.updateUserById(id, {
      app_metadata: { ...(data.user.app_metadata || {}), role: 'attendee' },
    });
    if (updateErr) return res.status(500).json({ error: 'Could not revoke organiser access' });
    res.json({ ok: true });
  }));

  app.use((err, req, res, next) => {
    if (err?.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'Invalid JSON request body' });
    }
    console.error(err);
    if (res.headersSent) return next(err);
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}

const isMainModule = Boolean(
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
);

if (isMainModule) {
  const {
    SUPABASE_URL,
    SUPABASE_SERVICE_KEY,
    ADMIN_EMAILS = '',
    SMTP_HOST = 'smtp.gmail.com',
    SMTP_PORT = '465',
    SMTP_USER = '',
    SMTP_PASS = '',
    SMTP_FROM = '',
    PORT = 3000,
  } = process.env;

  const supabaseUrl = normalizeSupabaseUrl(SUPABASE_URL);
  const serviceKey = String(SUPABASE_SERVICE_KEY).trim();

  if (!supabaseUrl || !serviceKey) {
    console.error('Missing SUPABASE_URL or SUPABASE_SERVICE_KEY in environment');
    process.exit(1);
  }

  let sendEmail = null;
  const smtpUser = String(SMTP_USER).trim();
  const rawPass = String(SMTP_PASS).trim();
  const smtpHost = String(SMTP_HOST).trim() || 'smtp.gmail.com';
  const smtpPort = Number(SMTP_PORT) || 465;
  const smtpPass = smtpHost.includes('gmail') ? rawPass.replace(/\s+/g, '') : rawPass;

  if (smtpUser && smtpPass) {
    const transporter = nodemailer.createTransport({
      host: smtpHost,
      port: smtpPort,
      secure: smtpPort === 465,
      auth: { user: smtpUser, pass: smtpPass },
    });
    const fromHeader = String(SMTP_FROM).trim() || `Eventora <${smtpUser}>`;
    sendEmail = async ({ to, subject, text, html }) => {
      await transporter.sendMail({ from: fromHeader, to, subject, text, html });
    };
    console.log(`SMTP OTP delivery enabled via ${smtpHost} (${smtpUser})`);
  }

  const db = createClient(supabaseUrl, serviceKey, SUPABASE_CLIENT_OPTIONS);
  const createAuthClient = () =>
    createClient(supabaseUrl, serviceKey, SUPABASE_CLIENT_OPTIONS);

  const app = createApp({
    db,
    createAuthClient,
    adminEmails: parseAdminEmails(ADMIN_EMAILS),
    port: PORT,
    sendEmail,
  });

  app.listen(PORT, () => console.log(`http://localhost:${PORT}`));
}
