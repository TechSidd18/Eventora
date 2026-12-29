import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp, normalizeSupabaseUrl } from '../server.js';
import { parseCookies, serializeUser, verifyAdminKey } from '../lib/auth.js';

function createMockSupabase() {
  const usersByEmail = new Map();
  const usersByToken = new Map();
  const refreshTokens = new Map();
  const events = [
    { id: 1, title: 'Code Sprint Hackathon', venue: 'Lab 3', starts_at: '2027-01-16T04:30:00.000Z', seats: 60 },
  ];
  const registrations = [];
  let nextUserId = 1;
  let nextEventId = 2;
  let nextRegId = 1;
  let tokenSeq = 1;
  let refreshCallCount = 0;
  let requireConfirmationOnSignUp = false;

  function makeSession(user) {
    const access_token = `access-${tokenSeq++}-${user.id}`;
    const refresh_token = `refresh-${tokenSeq++}-${user.id}`;
    usersByToken.set(access_token, user);
    refreshTokens.set(refresh_token, user);
    return { access_token, refresh_token, expires_in: 3600 };
  }

  function queryBuilder(table) {
    const state = { filters: [], op: 'select', payload: null, singleMode: false };
    const builder = {
      select() {
        if (state.op === 'insert' || state.op === 'update') return builder;
        state.op = 'select';
        return builder;
      },
      insert(payload) {
        state.op = 'insert';
        state.payload = payload;
        return builder;
      },
      update(payload) {
        state.op = 'update';
        state.payload = payload;
        return builder;
      },
      delete() {
        state.op = 'delete';
        return builder;
      },
      eq(col, val) {
        state.filters.push([col, val]);
        return builder;
      },
      order() {
        return builder;
      },
      single() {
        state.singleMode = true;
        return builder;
      },
      async then(resolve) {
        if (table === 'event_list' && state.op === 'select') {
          const data = events.map((e) => ({
            ...e,
            seats_left: e.seats - registrations.filter((r) => r.event_id === e.id).length,
          }));
          return resolve({ data, error: null });
        }
        if (table === 'events' && state.op === 'insert') {
          const row = { id: nextEventId++, ...state.payload };
          events.push(row);
          return resolve({ data: state.singleMode ? row : [row], error: null });
        }
        if (table === 'events' && state.op === 'update') {
          const idVal = state.filters.find(([c]) => c === 'id')?.[1];
          const ev = events.find((e) => e.id === idVal);
          if (!ev) return resolve({ data: null, error: { message: 'Not found' } });
          Object.assign(ev, state.payload);
          return resolve({ data: state.singleMode ? ev : [ev], error: null });
        }
        if (table === 'events' && state.op === 'delete') {
          const idVal = state.filters.find(([c]) => c === 'id')?.[1];
          const idx = events.findIndex((e) => e.id === idVal);
          if (idx >= 0) events.splice(idx, 1);
          return resolve({ data: null, error: null });
        }
        if (table === 'registrations' && state.op === 'select') {
          const rows = registrations.filter((r) =>
            state.filters.every(([col, val]) => r[col] === val)
          );
          return resolve({ data: rows, error: null });
        }
        if (table === 'registrations' && state.op === 'insert') {
          const { event_id, name, roll_no = '', email } = state.payload;
          const ev = events.find((e) => e.id === event_id);
          if (!ev) return resolve({ error: { code: '23503', message: 'fk' } });
          if (registrations.some((r) => r.event_id === event_id && r.email === email)) {
            return resolve({ error: { code: '23505', message: 'duplicate' } });
          }
          const taken = registrations.filter((r) => r.event_id === event_id).length;
          if (taken >= ev.seats) return resolve({ error: { message: 'EVENT_FULL' } });
          registrations.push({ id: nextRegId++, event_id, name, roll_no, email, created_at: new Date().toISOString() });
          return resolve({ data: null, error: null });
        }
        if (table === 'registrations' && state.op === 'delete') {
          for (let i = registrations.length - 1; i >= 0; i--) {
            if (state.filters.every(([col, val]) => registrations[i][col] === val)) {
              registrations.splice(i, 1);
            }
          }
          return resolve({ data: null, error: null });
        }
        return resolve({ data: null, error: { message: 'Unsupported mock query' } });
      },
    };
    return builder;
  }

  const pendingOtps = new Map();

  const db = {
    from: (table) => queryBuilder(table),
    auth: {
      async getUser(jwt) {
        const user = usersByToken.get(jwt);
        if (!user) return { data: { user: null }, error: { message: 'Invalid JWT' } };
        return { data: { user: structuredClone(user) }, error: null };
      },
      admin: {
        async generateLink({ type, email, password, options }) {
          const lower = email.toLowerCase();
          let user = usersByEmail.get(lower);
          if (type === 'signup') {
            if (user) {
              return { data: { properties: null, user: null }, error: { message: 'User already registered' } };
            }
            user = {
              id: `00000000-0000-0000-0000-${String(nextUserId++).padStart(12, '0')}`,
              email: lower,
              password,
              confirmed: false,
              user_metadata: options?.data || {},
              app_metadata: {},
            };
            usersByEmail.set(lower, user);
          }
          if (!user) return { data: { properties: null, user: null }, error: { message: 'User not found' } };
          const email_otp = type === 'signup' ? '738291' : '492018';
          pendingOtps.set(lower, email_otp);
          return {
            data: {
              properties: {
                email_otp,
                action_link: `https://example.supabase.co/auth/v1/verify?token=tok&type=${type}`,
              },
              user: structuredClone(user),
            },
            error: null,
          };
        },
        async createUser({ email, password, email_confirm, user_metadata = {}, app_metadata = {} }) {
          const lower = email.toLowerCase();
          if (usersByEmail.has(lower)) {
            return { data: { user: null }, error: { code: 'email_exists', message: 'User already registered' } };
          }
          const user = {
            id: `00000000-0000-0000-0000-${String(nextUserId++).padStart(12, '0')}`,
            email: lower,
            password,
            confirmed: Boolean(email_confirm),
            user_metadata,
            app_metadata,
          };
          usersByEmail.set(lower, user);
          return { data: { user: structuredClone(user) }, error: null };
        },
        async updateUserById(id, attrs) {
          const user = [...usersByEmail.values()].find((u) => u.id === id);
          if (!user) return { data: { user: null }, error: { message: 'Not found' } };
          if (attrs.password) user.password = attrs.password;
          if (attrs.app_metadata) user.app_metadata = attrs.app_metadata;
          if (attrs.user_metadata) user.user_metadata = attrs.user_metadata;
          return { data: { user: structuredClone(user) }, error: null };
        },
        async listUsers() {
          return { data: { users: [...usersByEmail.values()].map((u) => structuredClone(u)) }, error: null };
        },
        async getUserById(id) {
          const user = [...usersByEmail.values()].find((u) => u.id === id);
          if (!user) return { data: { user: null }, error: { message: 'Not found' } };
          return { data: { user: structuredClone(user) }, error: null };
        },
        async signOut(jwt) {
          usersByToken.delete(jwt);
          return { data: null, error: null };
        },
      },
    },
  };

  function createAuthClient() {
    return {
      auth: {
        async signUp({ email, password, options }) {
          const lower = email.toLowerCase();
          if (usersByEmail.has(lower)) {
            return {
              data: { user: { id: 'obf', email: lower, identities: [] }, session: null },
              error: null,
            };
          }
          const user = {
            id: `00000000-0000-0000-0000-${String(nextUserId++).padStart(12, '0')}`,
            email: lower,
            password,
            confirmed: !requireConfirmationOnSignUp,
            user_metadata: options?.data || {},
            app_metadata: {},
          };
          usersByEmail.set(lower, user);
          if (requireConfirmationOnSignUp) {
            pendingOtps.set(lower, '654321');
            return { data: { user: structuredClone(user), session: null }, error: null };
          }
          return { data: { user: structuredClone(user), session: makeSession(user) }, error: null };
        },
        async signInWithPassword({ email, password }) {
          const user = usersByEmail.get(email.toLowerCase());
          if (!user || user.password !== password) {
            return { data: { user: null, session: null }, error: { message: 'Invalid login credentials' } };
          }
          if (!user.confirmed) {
            return { data: { user: null, session: null }, error: { code: 'email_not_confirmed', message: 'Email not confirmed' } };
          }
          return { data: { user: structuredClone(user), session: makeSession(user) }, error: null };
        },
        async signInWithOtp({ email }) {
          const user = usersByEmail.get(email.toLowerCase());
          if (!user) return { data: {}, error: { message: 'Signups not allowed for otp' } };
          pendingOtps.set(email.toLowerCase(), '112233');
          return { data: {}, error: null };
        },
        async verifyOtp({ email, token }) {
          const lower = email.toLowerCase();
          const user = usersByEmail.get(lower);
          const expected = pendingOtps.get(lower);
          if (!user || !expected || expected !== token) {
            return { data: { user: null, session: null }, error: { message: 'Token has expired or is invalid' } };
          }
          pendingOtps.delete(lower);
          user.confirmed = true;
          return { data: { user: structuredClone(user), session: makeSession(user) }, error: null };
        },
        async refreshSession({ refresh_token }) {
          refreshCallCount += 1;
          const user = refreshTokens.get(refresh_token);
          if (!user) return { data: { user: null, session: null }, error: { message: 'Invalid refresh token' } };
          refreshTokens.delete(refresh_token);
          return { data: { user: structuredClone(user), session: makeSession(user) }, error: null };
        },
        async resend({ email }) {
          if (email) pendingOtps.set(email.toLowerCase(), '654321');
          return { data: {}, error: null };
        },
        async resetPasswordForEmail() {
          return { data: {}, error: null };
        },
      },
    };
  }

  return {
    db,
    createAuthClient,
    usersByEmail,
    usersByToken,
    events,
    registrations,
    setRequireConfirmation(v) {
      requireConfirmationOnSignUp = v;
    },
    getRefreshCount() {
      return refreshCallCount;
    },
  };
}

function extractCookies(res) {
  const setCookies = res.headers.getSetCookie();
  const jar = {};
  for (const line of setCookies) {
    const [pair] = line.split(';');
    const idx = pair.indexOf('=');
    const name = pair.slice(0, idx);
    const val = pair.slice(idx + 1);
    if (val === '') delete jar[name];
    else jar[name] = val;
  }
  return { setCookies, jar };
}

function cookieHeader(jar) {
  return Object.entries(jar)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

async function withServer(options, fn) {
  const mock = createMockSupabase();
  const app = createApp({
    db: mock.db,
    createAuthClient: mock.createAuthClient,
    adminEmails: new Set(['admin@campus.edu']),
    rateLimitOptions: { windowMs: 60_000, max: 15 },
    ...options,
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await fn({ baseUrl, mock });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('helper utilities handle cookie parsing, timing-safe admin key, and role trust boundary', () => {
  assert.deepEqual(parseCookies('a=1; b=hello%20world; broken=%E0%A4%A'), {
    a: '1',
    b: 'hello world',
    broken: '%E0%A4%A',
  });
  assert.equal(verifyAdminKey('secret-123', 'secret-123'), true);
  assert.equal(verifyAdminKey('secret-123', 'secret-124'), false);
  assert.equal(verifyAdminKey('', 'anything'), false);

  const spoofed = serializeUser({
    id: 'u1',
    email: 'user@campus.edu',
    user_metadata: { name: 'Spoofer', role: 'admin' },
    app_metadata: {},
  });
  assert.equal(spoofed.role, 'attendee');

  const realAdmin = serializeUser({
    id: 'u2',
    email: 'lead@campus.edu',
    user_metadata: { name: 'Lead' },
    app_metadata: { role: 'admin' },
  });
  assert.equal(realAdmin.role, 'admin');

  assert.equal(
    normalizeSupabaseUrl('https://demo.supabase.co/rest/v1/'),
    'https://demo.supabase.co'
  );
  assert.equal(
    normalizeSupabaseUrl(' https://demo.supabase.co/ '),
    'https://demo.supabase.co'
  );
});

test('attendee signup, login, session cookies, booking, cancellation, and logout work end-to-end', async () => {
  await withServer({}, async ({ baseUrl, mock }) => {
    // 1. Root redirects unauthenticated visitors to login-first flow
    const rootAnon = await fetch(`${baseUrl}/`, { redirect: 'manual' });
    assert.equal(rootAnon.status, 302);
    assert.equal(rootAnon.headers.get('location'), '/login.html');

    // Static login page serves cleanly without technical jargon or hardcoded event previews
    const loginHtmlRes = await fetch(`${baseUrl}/login.html`);
    assert.equal(loginHtmlRes.status, 200);
    assert.equal(loginHtmlRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(loginHtmlRes.headers.get('x-frame-options'), 'DENY');
    const html = await loginHtmlRes.text();
    assert.match(html, /Sign in — Eventora/);
    assert.doesNotMatch(html, /Organiser access key|adminKeyInput|Attendee &amp; Organiser SSO|HTTP-Only Cookie|SEAT #14/);

    // 2. Unauthenticated booking is blocked
    const unauthBook = await fetch(`${baseUrl}/api/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event_id: 1, name: 'Anon' }),
    });
    assert.equal(unauthBook.status, 401);

    // 3. Participant signup requires rollNo and sets HTTP-only cookies
    const missingStudentRoll = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Aarav',
        email: 'aarav@campus.edu',
        password: 'password123',
        role: 'attendee',
      }),
    });
    assert.equal(missingStudentRoll.status, 400);

    const signupRes = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Aarav',
        rollNo: '24CSE042',
        email: 'aarav@campus.edu',
        password: 'password123',
        role: 'attendee',
      }),
    });
    assert.equal(signupRes.status, 201);
    const signupData = await signupRes.json();
    assert.equal(signupData.user.role, 'attendee');
    assert.equal(signupData.user.rollNo, '24CSE042');
    const { setCookies, jar } = extractCookies(signupRes);
    assert.ok(jar.ev_access_token);
    assert.ok(jar.ev_refresh_token);
    assert.ok(setCookies.every((c) => /HttpOnly/i.test(c) && /SameSite=Lax/i.test(c)));

    // 4. Authenticated visitor can open /, and booking requires roll_no + verified email
    const rootAuthed = await fetch(`${baseUrl}/`, {
      headers: { Cookie: cookieHeader(jar) },
      redirect: 'manual',
    });
    assert.equal(rootAuthed.status, 200);

    const missingRoll = await fetch(`${baseUrl}/api/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader(jar) },
      body: JSON.stringify({ event_id: 1, name: 'Aarav', roll_no: '' }),
    });
    assert.equal(missingRoll.status, 400);

    const bookRes = await fetch(`${baseUrl}/api/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader(jar) },
      body: JSON.stringify({ event_id: 1, name: 'Aarav', roll_no: '24CSE042', email: 'victim@campus.edu' }),
    });
    assert.equal(bookRes.status, 201);
    assert.equal(mock.registrations[0].email, 'aarav@campus.edu');
    assert.equal(mock.registrations[0].roll_no, '24CSE042');

    const sessAfterBook = await fetch(`${baseUrl}/api/auth/session`, {
      headers: { Cookie: cookieHeader(jar) },
    });
    const sessData = await sessAfterBook.json();
    assert.equal(sessData.user.rollNo, '24CSE042');

    // 5. My registrations returns attendee's booking
    const myRes = await fetch(`${baseUrl}/api/my-registrations`, {
      headers: { Cookie: cookieHeader(jar) },
    });
    assert.equal(myRes.status, 200);
    const regs = await myRes.json();
    assert.equal(regs.length, 1);

    // 6. Attendee cannot access admin endpoints
    const adminCreate = await fetch(`${baseUrl}/api/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader(jar) },
      body: JSON.stringify({
        title: 'Unauthorized Event',
        venue: 'Hall',
        starts_at: '2027-03-01T10:00:00Z',
        seats: 20,
      }),
    });
    assert.equal(adminCreate.status, 403);

    // 7. Attendee cannot access organiser team endpoints
    const orgListAttempt = await fetch(`${baseUrl}/api/admin/organisers`, {
      headers: { Cookie: cookieHeader(jar) },
    });
    assert.equal(orgListAttempt.status, 403);

    // 8. Cancel registration & logout clear cookies
    const delRes = await fetch(`${baseUrl}/api/registrations/1`, {
      method: 'DELETE',
      headers: { Cookie: cookieHeader(jar) },
    });
    assert.equal(delRes.status, 200);
    assert.equal(mock.registrations.length, 0);

    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: cookieHeader(jar) },
    });
    assert.equal(logoutRes.status, 200);
    const afterLogout = extractCookies(logoutRes);
    assert.equal(afterLogout.jar.ev_access_token, undefined);
    assert.equal(afterLogout.jar.ev_refresh_token, undefined);
  });
});

test('ADMIN_EMAILS allowlist and Organiser Team management control admin access without any key', async () => {
  await withServer({}, async ({ baseUrl }) => {
    // Allowlisted organiser signs up (no rollNo needed) and gets organiser access automatically
    const orgSignup = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Lead Organiser',
        email: 'admin@campus.edu',
        password: 'organiser-password',
        role: 'admin',
      }),
    });
    assert.equal(orgSignup.status, 201);
    const orgData = await orgSignup.json();
    assert.equal(orgData.user.role, 'admin');
    assert.equal(orgData.redirectTo, '/admin.html');
    const { jar } = extractCookies(orgSignup);

    // Regular student participant signs up with rollNo
    const attSignup = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Meera',
        rollNo: '24ECE011',
        email: 'meera@campus.edu',
        password: 'correct-password',
        role: 'attendee',
      }),
    });
    assert.equal(attSignup.status, 201);
    assert.equal((await attSignup.json()).user.role, 'attendee');

    // Participant cannot sign in on the Organiser tab
    const wrongRoleLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'meera@campus.edu', password: 'correct-password', role: 'admin' }),
    });
    assert.equal(wrongRoleLogin.status, 403);

    // Organiser grants organiser access to Meera via Admin Panel API
    const addOrg = await fetch(`${baseUrl}/api/admin/organisers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader(jar) },
      body: JSON.stringify({ email: 'meera@campus.edu' }),
    });
    assert.equal(addOrg.status, 200);
    const added = await addOrg.json();
    assert.equal(added.organiser.email, 'meera@campus.edu');

    // Meera logs in on Organiser tab and automatically routes to /admin.html
    const meeraLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'meera@campus.edu', password: 'correct-password', role: 'admin' }),
    });
    assert.equal(meeraLogin.status, 200);
    const meeraLoginData = await meeraLogin.json();
    assert.equal(meeraLoginData.user.role, 'admin');
    assert.equal(meeraLoginData.redirectTo, '/admin.html');

    // Organiser revokes Meera's admin role
    const revokeOrg = await fetch(`${baseUrl}/api/admin/organisers/${added.organiser.id}`, {
      method: 'DELETE',
      headers: { Cookie: cookieHeader(jar) },
    });
    assert.equal(revokeOrg.status, 200);

    // Admin can create, view, edit, and delete an event
    const createEv = await fetch(`${baseUrl}/api/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader(jar) },
      body: JSON.stringify({
        title: 'Design Day',
        venue: 'Studio 1',
        starts_at: '2027-02-20T11:00:00Z',
        seats: 40,
      }),
    });
    assert.equal(createEv.status, 201);
    const created = await createEv.json();

    const listAttendees = await fetch(`${baseUrl}/api/events/${created.id}/registrations`, {
      headers: { Cookie: cookieHeader(jar) },
    });
    assert.equal(listAttendees.status, 200);
    assert.deepEqual(await listAttendees.json(), []);

    const editEv = await fetch(`${baseUrl}/api/events/${created.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader(jar) },
      body: JSON.stringify({
        title: 'Design Day Updated',
        venue: 'Main Hall',
        starts_at: '2027-02-20T12:00:00Z',
        seats: 75,
      }),
    });
    assert.equal(editEv.status, 200);
    const edited = await editEv.json();
    assert.equal(edited.title, 'Design Day Updated');
    assert.equal(edited.seats, 75);

    const delEv = await fetch(`${baseUrl}/api/events/${created.id}`, {
      method: 'DELETE',
      headers: { Cookie: cookieHeader(jar) },
    });
    assert.equal(delEv.status, 200);
  });
});

test('first organiser signup bootstraps after Email OTP and blocks uninvited subsequent organiser signups', async () => {
  await withServer({ adminEmails: new Set() }, async ({ baseUrl, mock }) => {
    mock.setRequireConfirmation(true);

    // First organiser signs up without ADMIN_EMAILS or any key
    const firstOrg = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'First Organiser',
        email: 'firstorg@campus.edu',
        password: 'password123',
        role: 'admin',
      }),
    });
    assert.equal(firstOrg.status, 202);
    const firstData = await firstOrg.json();
    assert.equal(firstData.requiresOtp, true);

    // Verify OTP completes organiser role setup and routes to /admin.html
    const verifyFirst = await fetch(`${baseUrl}/api/auth/verify-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'firstorg@campus.edu', token: '654321', type: 'signup', role: 'admin' }),
    });
    assert.equal(verifyFirst.status, 200);
    const verified = await verifyFirst.json();
    assert.equal(verified.user.role, 'admin');
    assert.equal(verified.redirectTo, '/admin.html');

    // Second uninvited user cannot sign up directly as organiser
    const secondOrg = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Random Student',
        email: 'intruder@campus.edu',
        password: 'password123',
        role: 'admin',
      }),
    });
    assert.equal(secondOrg.status, 403);
  });
});

test('verify-otp rejects non-numeric OTP tokens', async () => {
  await withServer({}, async ({ baseUrl }) => {
    const res = await fetch(`${baseUrl}/api/auth/verify-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'student@campus.edu', token: 'abc123', type: 'signup' }),
    });
    assert.equal(res.status, 400);
  });
});

test('direct SMTP delivery via generateLink sends numeric OTP and verifies organiser and participant accounts', async () => {
  const sent = [];
  await withServer({
    adminEmails: new Set(),
    sendEmail: async (mail) => sent.push(mail),
  }, async ({ baseUrl }) => {
    const orgRes = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Siddhu Deep',
        email: 'sidd@campus.edu',
        password: 'password123',
        role: 'admin',
      }),
    });
    assert.equal(orgRes.status, 202);
    assert.equal(sent.length, 1);
    assert.match(sent[0].subject, /738291/);

    // Resend confirmation while unconfirmed sends a fresh numeric OTP
    const resendRes = await fetch(`${baseUrl}/api/auth/resend-confirmation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'sidd@campus.edu' }),
    });
    assert.equal(resendRes.status, 200);
    assert.equal(sent.length, 2);
    assert.match(sent[1].subject, /492018/);

    const verifyRes = await fetch(`${baseUrl}/api/auth/verify-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'sidd@campus.edu', token: '492018', type: 'signup', role: 'admin' }),
    });
    assert.equal(verifyRes.status, 200);
    const verified = await verifyRes.json();
    assert.equal(verified.user.role, 'admin');
    assert.equal(verified.redirectTo, '/admin.html');
    assert.ok(extractCookies(verifyRes).jar.ev_access_token);
  });
});

test('expired access token refreshes once across concurrent requests and rotates cookies', async () => {
  await withServer({}, async ({ baseUrl, mock }) => {
    const signupRes = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Riya',
        rollNo: '24IT009',
        email: 'riya@campus.edu',
        password: 'password123',
      }),
    });
    const { jar } = extractCookies(signupRes);

    // Expire/invalidate access token in mock while keeping valid refresh token
    mock.usersByToken.delete(jar.ev_access_token);

    const [r1, r2] = await Promise.all([
      fetch(`${baseUrl}/api/auth/session`, { headers: { Cookie: cookieHeader(jar) } }),
      fetch(`${baseUrl}/api/auth/session`, { headers: { Cookie: cookieHeader(jar) } }),
    ]);

    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    const d1 = await r1.json();
    const d2 = await r2.json();
    assert.equal(d1.user.email, 'riya@campus.edu');
    assert.equal(d2.user.email, 'riya@campus.edu');
    assert.equal(mock.getRefreshCount(), 1);

    const rotated = extractCookies(r1);
    assert.ok(rotated.jar.ev_access_token);
    assert.notEqual(rotated.jar.ev_refresh_token, jar.ev_refresh_token);

    // Logging out invalidates both the rotated token and any cached pre-rotation refresh entry
    await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: cookieHeader(jar) },
    });
    const afterLogoutReplay = await fetch(`${baseUrl}/api/auth/session`, {
      headers: { Cookie: cookieHeader(jar) },
    });
    assert.deepEqual(await afterLogoutReplay.json(), { user: null });
  });
});

test('static pages, forgot/reset password, email confirmation, CSRF guard, and rate limiting behave securely', async () => {
  await withServer({ rateLimitOptions: { windowMs: 60_000, max: 5 } }, async ({ baseUrl, mock }) => {
    for (const asset of ['/', '/login.html', '/admin.html', '/style.css', '/login.js', '/app.js', '/admin.js']) {
      const r = await fetch(`${baseUrl}${asset}`);
      assert.equal(r.status, 200, `${asset} should return 200`);
    }

    mock.setRequireConfirmation(true);

    // Unconfirmed student signup returns 202 requiresOtp and sets no cookies until OTP verified
    const signRes = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Kabir',
        rollNo: '24ME021',
        email: 'kabir@campus.edu',
        password: 'password123',
      }),
    });
    assert.equal(signRes.status, 202);
    const signData = await signRes.json();
    assert.equal(signData.requiresOtp, true);
    assert.equal(signData.otpType, 'signup');
    assert.equal(signRes.headers.getSetCookie().length, 0);

    // Login before email OTP verification returns 403 email_not_confirmed
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'kabir@campus.edu', password: 'password123' }),
    });
    assert.equal(loginRes.status, 403);
    const loginErr = await loginRes.json();
    assert.equal(loginErr.code, 'email_not_confirmed');

    // Wrong OTP fails, valid OTP confirms and sets session cookies
    const badOtp = await fetch(`${baseUrl}/api/auth/verify-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'kabir@campus.edu', token: '000000', type: 'signup' }),
    });
    assert.equal(badOtp.status, 400);

    const goodOtp = await fetch(`${baseUrl}/api/auth/verify-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'kabir@campus.edu', token: '654321', type: 'signup' }),
    });
    assert.equal(goodOtp.status, 200);
    const otpData = await goodOtp.json();
    assert.equal(otpData.user.email, 'kabir@campus.edu');
    assert.ok(extractCookies(goodOtp).jar.ev_access_token);

    // Passwordless Email OTP sign-in works too
    const sendOtpRes = await fetch(`${baseUrl}/api/auth/send-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'kabir@campus.edu' }),
    });
    assert.equal(sendOtpRes.status, 200);
    const verifyLoginOtp = await fetch(`${baseUrl}/api/auth/verify-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'kabir@campus.edu', token: '112233', type: 'email' }),
    });
    assert.equal(verifyLoginOtp.status, 200);

    // Cross-origin POST is blocked
    const csrfRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil.example',
      },
      body: JSON.stringify({ email: 'kabir@campus.edu', password: 'password123' }),
    });
    assert.equal(csrfRes.status, 403);

    // Rate limiting triggers after 5 login hits (1 used above + 4 more = 5, 6th returns 429)
    for (let i = 0; i < 4; i++) {
      await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'kabir@campus.edu', password: 'password123' }),
      });
    }
    const limited = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'kabir@campus.edu', password: 'password123' }),
    });
    assert.equal(limited.status, 429);
    assert.ok(limited.headers.get('retry-after'));

    // Password reset endpoint updates password using verified recovery token
    const adminCreated = await mock.db.auth.admin.createUser({
      email: 'reset@campus.edu',
      password: 'old-password-123',
      email_confirm: true,
      user_metadata: { name: 'Reset User' },
    });
    const fakeRecoveryJwt = 'recovery-jwt-token';
    mock.usersByToken.set(fakeRecoveryJwt, adminCreated.data.user);

    const resetRes = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accessToken: fakeRecoveryJwt, password: 'new-password-456' }),
    });
    assert.equal(resetRes.status, 200);
    const resetData = await resetRes.json();
    assert.equal(resetData.user.email, 'reset@campus.edu');
    const resetCookies = extractCookies(resetRes);
    assert.ok(resetCookies.jar.ev_access_token);
  });
});

test('database schema-missing error returns diagnostic 503 payload on /api/events', async () => {
  const brokenDb = {
    from() {
      return {
        select() { return this; },
        order: async () => ({
          data: null,
          error: { code: 'PGRST205', message: "Could not find the table 'public.event_list' in the schema cache" },
        }),
      };
    },
    auth: { async getUser() { return { data: { user: null }, error: null }; } },
  };
  await withServer({ db: brokenDb }, async ({ baseUrl }) => {
    const res = await fetch(`${baseUrl}/api/events`);
    assert.equal(res.status, 503);
    const data = await res.json();
    assert.equal(data.code, 'SCHEMA_MISSING');
    assert.match(data.error, /schema\.sql/i);
  });

  const deniedDb = {
    from() {
      return {
        select() { return this; },
        order: async () => ({
          data: null,
          error: { code: '42501', message: 'permission denied for view event_list' },
        }),
      };
    },
    auth: { async getUser() { return { data: { user: null }, error: null }; } },
  };
  await withServer({ db: deniedDb }, async ({ baseUrl }) => {
    const res = await fetch(`${baseUrl}/api/events`);
    assert.equal(res.status, 503);
    const data = await res.json();
    assert.equal(data.code, 'DB_PERMISSION_DENIED');
    assert.match(data.error, /GRANT/i);
  });
});
