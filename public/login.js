const $ = (id) => document.getElementById(id);

const SVG_NS = 'http://www.w3.org/2000/svg';

function eyeIcon(open) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2.1');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');

  const paths = open
    ? ['M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0']
    : [
        'M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49',
        'M14.084 14.158a3 3 0 0 1-4.242-4.242',
        'M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143',
        'm2 2 20 20',
      ];
  for (const d of paths) {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    svg.append(p);
  }
  if (open) {
    const c = document.createElementNS(SVG_NS, 'circle');
    c.setAttribute('cx', '12');
    c.setAttribute('cy', '12');
    c.setAttribute('r', '3');
    svg.append(c);
  }
  return svg;
}

const state = {
  role: 'attendee',
  mode: 'login', // 'login' | 'signup' | 'otp-login' | 'verify-otp' | 'forgot' | 'recovery'
  pendingEmail: '',
  otpType: 'signup',
  recoveryToken: '',
  busy: false,
};

function sanitizeNext(raw) {
  if (!raw || typeof raw !== 'string') return '';
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\')) return '';
  return raw;
}

const params = new URLSearchParams(window.location.search);
const nextPath = sanitizeNext(params.get('next'));
if (params.get('role') === 'admin') state.role = 'admin';
if (params.get('mode') === 'signup') state.mode = 'signup';

function setMessage(text, type = 'info') {
  const box = $('authMsg');
  box.textContent = text || '';
  box.className = text ? `msg msg-${type}` : 'msg';
}

function toggleResend(show, email = '') {
  state.pendingEmail = email;
  $('resendWrap').classList.toggle('hidden', !show);
}

function updateStrength() {
  const show = state.mode === 'signup';
  $('strengthWrap').classList.toggle('hidden', !show);
  if (!show) return;

  const val = $('passwordInput').value;
  let score = 0;
  if (val.length >= 8) score += 1;
  if (val.length >= 12) score += 1;
  if (/[A-Z]/.test(val) && /[a-z]/.test(val)) score += 1;
  if (/\d/.test(val) || /[^A-Za-z0-9]/.test(val)) score += 1;

  const levels = [
    { width: '0%', color: '#e6e8f4', label: '' },
    { width: '25%', color: '#ef4444', label: 'Weak' },
    { width: '50%', color: '#f59e0b', label: 'Fair' },
    { width: '75%', color: '#4f46e5', label: 'Good' },
    { width: '100%', color: '#10b981', label: 'Strong' },
  ];
  const lvl = val ? levels[Math.max(1, score)] : levels[0];
  $('strengthFill').style.width = lvl.width;
  $('strengthFill').style.backgroundColor = lvl.color;
  $('strengthLabel').textContent = lvl.label;
  $('strengthLabel').style.color = lvl.label ? lvl.color : '';
}

function renderForm() {
  const isAdmin = state.role === 'admin';
  const isSignup = state.mode === 'signup';
  const isOtpLogin = state.mode === 'otp-login';
  const isVerifyOtp = state.mode === 'verify-otp';
  const isForgot = state.mode === 'forgot';
  const isRecovery = state.mode === 'recovery';
  const showTabs = state.mode === 'login' || state.mode === 'signup';

  document.querySelectorAll('[data-role]').forEach((btn) => {
    const active = btn.dataset.role === state.role;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });

  document.querySelectorAll('[data-mode]').forEach((btn) => {
    const active = btn.dataset.mode === state.mode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });

  $('roleSwitch').classList.toggle('hidden', isVerifyOtp || isRecovery || isForgot);
  $('modeTabs').classList.toggle('hidden', !showTabs);
  $('authForm').classList.toggle('hidden', isVerifyOtp || isRecovery);
  $('otpForm').classList.toggle('hidden', !isVerifyOtp);
  $('resetForm').classList.toggle('hidden', !isRecovery);

  $('nameField').classList.toggle('hidden', !isSignup);
  $('nameInput').required = isSignup;

  const showRollField = isSignup && !isAdmin;
  $('rollField').classList.toggle('hidden', !showRollField);
  $('rollInput').required = showRollField;

  const hidePassword = isOtpLogin || isForgot;
  $('passwordField').classList.toggle('hidden', hidePassword);
  $('passwordInput').required = !hidePassword;
  $('passwordInput').autocomplete = isSignup ? 'new-password' : 'current-password';

  $('otpLoginToggle').classList.toggle('hidden', state.mode !== 'login');
  $('forgotLink').classList.toggle('hidden', state.mode !== 'login');
  $('backToSignInLink').classList.toggle('hidden', !(isForgot || isOtpLogin));

  if (isVerifyOtp) {
    $('formHeading').textContent = 'Check your email';
    $('formSub').textContent = `Enter the OTP sent to ${state.pendingEmail} (or click the link in the email)`;
  } else if (isRecovery) {
    $('formHeading').textContent = 'Set a new password';
    $('formSub').textContent = 'Enter a new password for your account';
  } else if (isForgot) {
    $('formHeading').textContent = 'Reset password';
    $('formSub').textContent = 'We will send a reset link to your email';
    $('submitBtn').textContent = 'Send Reset Link';
  } else if (isOtpLogin) {
    $('formHeading').textContent = isAdmin ? 'Organiser OTP login' : 'Participant OTP login';
    $('formSub').textContent = 'We will email a one-time verification code';
    $('submitBtn').textContent = 'Send OTP';
  } else if (isAdmin) {
    $('formHeading').textContent = isSignup ? 'Create organiser account' : 'Organiser sign in';
    $('formSub').textContent = isSignup
      ? 'Verify your email with an OTP to manage events'
      : 'Sign in to manage campus events';
    $('submitBtn').textContent = isSignup ? 'Create Organiser & Send OTP' : 'Sign In as Organiser';
  } else {
    $('formHeading').textContent = isSignup ? 'Create student account' : 'Welcome back';
    $('formSub').textContent = isSignup
      ? 'Register with your College ID / Roll No and verify via email OTP'
      : 'Sign in to view and book campus events';
    $('submitBtn').textContent = isSignup ? 'Create Account & Send OTP' : 'Sign In as Participant';
  }

  updateStrength();
}

function showSignedInPanel(user) {
  const initials = (user.name || user.email || 'U')
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || '')
    .join('');
  $('avatarInitials').textContent = initials || 'U';
  $('sessionName').textContent = user.name;
  $('sessionEmail').textContent = user.email;
  $('sessionRole').textContent = user.role === 'admin' ? 'Organiser' : 'Participant';
  $('goDashboardLink').href = user.role === 'admin' ? '/admin.html' : '/';
  $('goDashboardLink').textContent = user.role === 'admin' ? 'Open Organiser Panel' : 'Open Events Dashboard';
  $('alreadySignedIn').classList.remove('hidden');
  $('authFlow').classList.add('hidden');
}

function showAuthFlow() {
  $('alreadySignedIn').classList.add('hidden');
  $('authFlow').classList.remove('hidden');
  renderForm();
}

function handleRedirectHash() {
  if (!window.location.hash) return { recovery: false, linkTokens: null };
  const hashParams = new URLSearchParams(window.location.hash.slice(1));
  const type = hashParams.get('type');
  const accessToken = hashParams.get('access_token');
  const refreshToken = hashParams.get('refresh_token');
  const expiresIn = hashParams.get('expires_in');
  const errDesc = hashParams.get('error_description');

  window.history.replaceState(null, '', window.location.pathname + window.location.search);

  if (errDesc) {
    setMessage(errDesc.replace(/\+/g, ' '), 'error');
    return { recovery: false, linkTokens: null };
  }

  if (type === 'recovery' && accessToken) {
    state.mode = 'recovery';
    state.recoveryToken = accessToken;
    renderForm();
    setMessage('Reset link verified. Enter your new password below.', 'info');
    return { recovery: true, linkTokens: null };
  }

  if (accessToken && refreshToken) {
    return { recovery: false, linkTokens: { accessToken, refreshToken, expiresIn } };
  }

  if (type === 'signup') {
    setMessage('Email confirmed! Sign in below to continue.', 'ok');
  }
  return { recovery: false, linkTokens: null };
}

async function postJson(url, payload) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

document.querySelectorAll('[data-role]').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.role = btn.dataset.role;
    setMessage('');
    toggleResend(false);
    renderForm();
  });
});

document.querySelectorAll('[data-mode]').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.mode = btn.dataset.mode;
    setMessage('');
    toggleResend(false);
    renderForm();
  });
});

document.querySelectorAll('.toggle-vis').forEach((btn) => {
  btn.replaceChildren(eyeIcon(true));
  btn.addEventListener('click', () => {
    const input = $(btn.dataset.target);
    const showing = input.type === 'text';
    input.type = showing ? 'password' : 'text';
    btn.replaceChildren(eyeIcon(showing));
    btn.setAttribute('aria-pressed', String(!showing));
    btn.setAttribute('aria-label', `${showing ? 'Show' : 'Hide'} field value`);
  });
});

$('passwordInput').addEventListener('input', updateStrength);

$('otpLoginToggle').addEventListener('click', () => {
  state.mode = 'otp-login';
  setMessage('');
  toggleResend(false);
  renderForm();
});

$('forgotLink').addEventListener('click', () => {
  state.mode = 'forgot';
  setMessage('');
  toggleResend(false);
  renderForm();
});

$('backToSignInLink').addEventListener('click', () => {
  state.mode = 'login';
  setMessage('');
  toggleResend(false);
  renderForm();
});

$('resendBtn').addEventListener('click', async () => {
  if (!state.pendingEmail || state.busy) return;
  $('resendBtn').disabled = true;
  try {
    const { ok, data } = await postJson('/api/auth/resend-confirmation', { email: state.pendingEmail });
    if (ok) {
      toggleResend(false);
      state.otpType = 'signup';
      state.mode = 'verify-otp';
      renderForm();
      setMessage(data.message || 'Verification OTP sent. Enter it below.', 'ok');
      $('otpInput').focus();
    } else {
      setMessage(data.error || 'Could not send OTP.', 'error');
    }
  } catch {
    setMessage('Network error while sending OTP.', 'error');
  } finally {
    $('resendBtn').disabled = false;
  }
});

$('otpResendBtn').addEventListener('click', async () => {
  if (!state.pendingEmail || state.busy) return;
  $('otpResendBtn').disabled = true;
  try {
    const endpoint = state.otpType === 'signup' ? '/api/auth/resend-confirmation' : '/api/auth/send-otp';
    const { ok, data } = await postJson(endpoint, { email: state.pendingEmail });
    setMessage(data.message || data.error || 'OTP resent.', ok ? 'ok' : 'error');
  } catch {
    setMessage('Network error while resending OTP.', 'error');
  } finally {
    $('otpResendBtn').disabled = false;
  }
});

$('otpBackBtn').addEventListener('click', () => {
  state.mode = state.otpType === 'signup' ? 'signup' : 'otp-login';
  $('otpInput').value = '';
  setMessage('');
  renderForm();
});

$('authForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  if (state.busy) return;

  const email = $('emailInput').value.trim();
  const password = $('passwordInput').value;
  const name = $('nameInput').value.trim();
  const rollNo = $('rollInput').value.trim();

  state.busy = true;
  const prevLabel = $('submitBtn').textContent;
  $('submitBtn').disabled = true;
  $('submitBtn').textContent = 'Please wait...';
  setMessage('');
  toggleResend(false);

  try {
    if (state.mode === 'forgot') {
      const { ok, data } = await postJson('/api/auth/forgot-password', { email });
      setMessage(data.message || data.error || 'Check your email.', ok ? 'ok' : 'error');
      return;
    }

    if (state.mode === 'otp-login') {
      const { ok, data } = await postJson('/api/auth/send-otp', { email });
      if (!ok) {
        setMessage(data.error || 'Could not send OTP.', 'error');
        return;
      }
      state.pendingEmail = email;
      state.otpType = 'email';
      state.mode = 'verify-otp';
      $('otpInput').value = '';
      renderForm();
      setMessage(data.message, 'info');
      $('otpInput').focus();
      return;
    }

    const endpoint = state.mode === 'signup' ? '/api/auth/signup' : '/api/auth/login';
    const payload = state.mode === 'signup'
      ? { name, rollNo: state.role === 'attendee' ? rollNo : '', email, password, role: state.role }
      : { email, password, role: state.role };

    const { ok, data } = await postJson(endpoint, payload);

    if (!ok) {
      setMessage(data.error || 'Authentication failed', 'error');
      if (data.code === 'email_not_confirmed') {
        toggleResend(true, email);
      }
      return;
    }

    if (data.requiresOtp) {
      state.pendingEmail = data.email || email;
      state.otpType = data.otpType || 'signup';
      state.mode = 'verify-otp';
      $('otpInput').value = '';
      renderForm();
      setMessage(data.message, 'ok');
      $('otpInput').focus();
      return;
    }

    const target = nextPath || data.redirectTo || '/';
    window.location.assign(target);
  } catch {
    setMessage('Network error. Check that the Eventora server is running.', 'error');
  } finally {
    state.busy = false;
    $('submitBtn').disabled = false;
    if (state.mode !== 'recovery') renderForm();
    else $('submitBtn').textContent = prevLabel;
  }
});

$('otpForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  if (state.busy) return;

  const token = $('otpInput').value.trim();
  state.busy = true;
  $('otpSubmitBtn').disabled = true;
  $('otpSubmitBtn').textContent = 'Verifying...';
  setMessage('');

  try {
    const { ok, data } = await postJson('/api/auth/verify-otp', {
      email: state.pendingEmail,
      token,
      type: state.otpType,
      role: state.role,
    });
    if (!ok) {
      setMessage(data.error || 'Invalid or expired OTP', 'error');
      return;
    }
    window.location.assign(nextPath || data.redirectTo || '/');
  } catch {
    setMessage('Network error while verifying OTP.', 'error');
  } finally {
    state.busy = false;
    $('otpSubmitBtn').disabled = false;
    $('otpSubmitBtn').textContent = 'Verify & Continue';
  }
});

$('resetForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  if (state.busy) return;

  const password = $('resetPasswordInput').value;
  const confirm = $('resetConfirmInput').value;
  if (password !== confirm) {
    setMessage('Passwords do not match.', 'error');
    return;
  }

  state.busy = true;
  $('resetSubmitBtn').disabled = true;
  $('resetSubmitBtn').textContent = 'Updating...';
  setMessage('');

  try {
    const { ok, data } = await postJson('/api/auth/reset-password', {
      accessToken: state.recoveryToken,
      password,
    });
    if (!ok) {
      setMessage(data.error || 'Could not update password', 'error');
      return;
    }
    window.location.assign(nextPath || data.redirectTo || '/');
  } catch {
    setMessage('Network error while updating password.', 'error');
  } finally {
    state.busy = false;
    $('resetSubmitBtn').disabled = false;
    $('resetSubmitBtn').textContent = 'Update Password';
  }
});

$('switchAccountBtn').addEventListener('click', async () => {
  $('switchAccountBtn').disabled = true;
  try {
    await postJson('/api/auth/logout', {});
  } finally {
    $('switchAccountBtn').disabled = false;
    $('alreadyHint').classList.add('hidden');
    showAuthFlow();
    setMessage('Signed out. You can sign in with another account.', 'info');
  }
});

async function init() {
  const { recovery, linkTokens } = handleRedirectHash();
  if (params.get('confirmed') === '1' && !linkTokens) {
    setMessage('Email confirmed! Sign in below to continue.', 'ok');
  }

  renderForm();
  if (recovery) return;

  if (linkTokens) {
    setMessage('Completing sign in...', 'info');
    try {
      const { ok, data } = await postJson('/api/auth/complete-link', linkTokens);
      if (ok) {
        window.location.assign(nextPath || data.redirectTo || '/');
        return;
      }
      setMessage(data.error || 'Email confirmed! Please sign in.', 'info');
    } catch {
      setMessage('Email confirmed! Please sign in.', 'info');
    }
  }

  try {
    const res = await fetch('/api/auth/session');
    if (res.ok) {
      const { user } = await res.json();
      if (user) {
        if (params.get('role') === 'admin' && user.role !== 'admin') {
          $('alreadyHint').textContent = 'This account does not have organiser access yet.';
          $('alreadyHint').classList.remove('hidden');
        }
        showSignedInPanel(user);
      }
    }
  } catch {
    // Keep form usable even if session probe fails.
  }
}

init();
