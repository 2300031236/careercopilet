// CareerCompass sign-in, signup, email-code and password-reset page.
// Account endpoints set an httpOnly session cookie. The browser never stores a token.

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const PATHS = {
  login: '/login',
  'login-code': '/login?method=code',
  signup: '/signup',
  forgot: '/forgot-password'
};

const TITLES = {
  login: 'Sign in — CareerCompass',
  'login-code': 'Sign in with a code — CareerCompass',
  signup: 'Create your account — CareerCompass',
  forgot: 'Forgot password — CareerCompass',
  otp: 'Enter your code — CareerCompass'
};

const OAUTH_ERRORS = {
  google_not_configured: 'Google sign-in is not set up yet. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to .env, then restart the server.',
  github_not_configured: 'GitHub sign-in is not set up yet. Add GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET to .env, then restart the server.',
  oauth_state: 'That sign-in link expired or did not match. Try again.',
  oauth_email: 'Your sign-in provider did not share a verified email address. Use email sign-in, or verify your email with the provider and try again.',
  oauth_failed: 'The sign-in provider did not finish the sign-in. Try again.',
  google_cancelled: 'Google sign-in was cancelled.',
  github_cancelled: 'GitHub sign-in was cancelled.'
};

const OTP_COPY = {
  signup: {
    kicker: 'Confirm your email',
    title: 'Check your inbox',
    submit: 'Verify and create account',
    lead: (email) => `Enter the 6-digit code we sent to ${email} to finish creating your account.`
  },
  login: {
    kicker: 'Password-free sign in',
    title: 'Check your inbox',
    submit: 'Verify and sign in',
    lead: (email) => `Enter the 6-digit code we sent to ${email} to sign in.`
  },
  reset: {
    kicker: 'Reset your password',
    title: 'Check your inbox',
    submit: 'Reset password',
    lead: (email) => `Enter the 6-digit code we sent to ${email} and choose a new password.`
  }
};

const state = {
  view: 'login',
  config: {},
  otp: null,
  resendTimer: null,
  busy: false
};

const els = {
  banner: $('#authBanner'),
  views: $$('.auth-view'),
  oauthLinks: $$('[data-oauth]'),
  oauthHints: $$('.oauth-hint'),
  loginForm: $('#loginForm'),
  loginEmail: $('#loginEmail'),
  loginPassword: $('#loginPassword'),
  loginError: $('#loginError'),
  loginSubmit: $('#loginSubmit'),
  loginCodeForm: $('#loginCodeForm'),
  loginCodeEmail: $('#loginCodeEmail'),
  loginCodeError: $('#loginCodeError'),
  loginCodeSubmit: $('#loginCodeSubmit'),
  signupForm: $('#signupForm'),
  signupName: $('#signupName'),
  signupEmail: $('#signupEmail'),
  signupPassword: $('#signupPassword'),
  signupError: $('#signupError'),
  signupSubmit: $('#signupSubmit'),
  forgotForm: $('#forgotForm'),
  forgotEmail: $('#forgotEmail'),
  forgotError: $('#forgotError'),
  forgotSubmit: $('#forgotSubmit'),
  otpKicker: $('#otpKicker'),
  otpTitle: $('#otpTitle'),
  otpLead: $('#otpLead'),
  otpForm: $('#otpForm'),
  otpCode: $('#otpCode'),
  otpPasswordField: $('#otpPasswordField'),
  otpNewPassword: $('#otpNewPassword'),
  otpError: $('#otpError'),
  otpNote: $('#otpNote'),
  otpSubmit: $('#otpSubmit'),
  resendBtn: $('#resendBtn'),
  otpChangeBtn: $('#otpChangeBtn'),
  devCodeBox: $('#devCodeBox'),
  devCodeValue: $('#devCodeValue')
};

/* ---------- Small helpers ---------- */

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}

function showBanner(message) {
  els.banner.textContent = message;
  els.banner.hidden = !message;
}

function showError(element, message) {
  if (!element) return;
  element.textContent = message || '';
  element.hidden = !message;
}

function clearErrors() {
  for (const element of $$('.form-error')) {
    element.textContent = '';
    element.hidden = true;
  }
  const note = $('#otpNote');
  if (note) { note.textContent = ''; note.hidden = true; }
}

function setBusy(button, busy, label = 'Working…') {
  if (!button) return;
  if (busy) {
    if (!button.dataset.originalHtml) button.dataset.originalHtml = button.innerHTML;
    button.disabled = true;
    button.innerHTML = `<span class="spinner"></span> ${escapeHtml(label)}`;
  } else {
    button.disabled = false;
    if (button.dataset.originalHtml) {
      button.innerHTML = button.dataset.originalHtml;
      delete button.dataset.originalHtml;
    }
  }
}

async function postJson(url, body) {
  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
  } catch {
    throw new Error('Could not reach the server. Make sure the app is still running, then try again.');
  }
  let data = null;
  try { data = await response.json(); } catch { /* non-JSON error */ }
  if (!response.ok) {
    const error = new Error(data?.error || `Request failed (${response.status}). Try again.`);
    error.code = data?.code || '';
    error.status = response.status;
    throw error;
  }
  return data || {};
}

function validEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value);
}

/* ---------- Navigation ---------- */

function viewFromLocation() {
  const path = window.location.pathname.replace(/\/+$/, '') || '/';
  if (path === '/signup') return 'signup';
  if (path === '/forgot-password') return 'forgot';
  if (path === '/login' && new URLSearchParams(window.location.search).get('method') === 'code') return 'login-code';
  return 'login';
}

function updateOAuthControls() {
  const providers = [
    { key: 'google', label: 'Google', vars: 'GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET' },
    { key: 'github', label: 'GitHub', vars: 'GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET' }
  ];
  for (const link of els.oauthLinks) {
    const provider = link.dataset.oauth;
    const off = state.config[provider] === false;
    link.classList.toggle('is-off', off);
    link.setAttribute('aria-disabled', off ? 'true' : 'false');
    link.title = off ? 'Not set up yet' : '';
  }
  const offProviders = providers.filter((item) => state.config[item.key] === false);
  const message = offProviders.length
    ? `${offProviders.map((item) => item.label).join(' and ')} sign-in is not set up yet. Add ${offProviders.map((item) => item.vars).join(', and ')} to .env, then restart the server.`
    : '';
  for (const hint of els.oauthHints) {
    hint.textContent = message;
    hint.hidden = !message;
  }
}

async function loadConfig() {
  try {
    const response = await fetch('/api/auth/config', { headers: { Accept: 'application/json' } });
    if (!response.ok) return;
    const data = await response.json();
    state.config = {
      google: Boolean(data.google),
      github: Boolean(data.github),
      emailConfigured: Boolean(data.emailConfigured),
      emailDevMode: Boolean(data.emailDevMode)
    };
    updateOAuthControls();
  } catch {
    // Keep the page usable. The server gives a clear error on submit.
  }
}

function switchView(view, { push = true, focus = true } = {}) {
  if (!['login', 'login-code', 'signup', 'forgot', 'otp'].includes(view)) view = 'login';
  state.view = view;

  for (const section of els.views) {
    section.hidden = section.dataset.view !== view;
  }

  if (view !== 'otp') {
    stopResendTimer();
    const path = PATHS[view] || PATHS.login;
    if (push && `${window.location.pathname}${window.location.search}` !== path) {
      window.history.pushState({ view }, '', path);
    }
    document.title = TITLES[view] || TITLES.login;
  } else {
    document.title = TITLES.otp;
  }

  if (view !== 'otp') clearErrors();
  updateOAuthControls();

  if (focus) {
    const focusTargets = {
      login: els.loginEmail,
      'login-code': els.loginCodeEmail,
      signup: els.signupName,
      forgot: els.forgotEmail,
      otp: () => (state.otp?.purpose === 'reset' && state.otp?.devCode ? els.otpNewPassword : els.otpCode)
    };
    let target = focusTargets[view];
    if (typeof target === 'function') target = target();
    if (target) window.setTimeout(() => target.focus(), 30);
  }
}

/* ---------- OTP screen ---------- */

function stopResendTimer() {
  if (state.resendTimer) {
    window.clearInterval(state.resendTimer);
    state.resendTimer = null;
  }
}

function startResendTimer(seconds) {
  stopResendTimer();
  let remaining = Math.max(0, Number(seconds) || 0);
  const render = () => {
    if (remaining > 0) {
      els.resendBtn.disabled = true;
      els.resendBtn.textContent = `Resend code in ${remaining}s`;
    } else {
      els.resendBtn.disabled = false;
      els.resendBtn.textContent = 'Resend code';
      stopResendTimer();
    }
  };
  render();
  if (remaining <= 0) return;
  state.resendTimer = window.setInterval(() => {
    remaining -= 1;
    render();
  }, 1000);
}

function showDevCode(code) {
  if (code) {
    els.devCodeValue.textContent = String(code);
    els.devCodeBox.hidden = false;
  } else {
    els.devCodeValue.textContent = '';
    els.devCodeBox.hidden = true;
  }
}

function startOtp({ email, purpose, data, originView }) {
  const copy = OTP_COPY[purpose] || OTP_COPY.login;
  state.otp = {
    email,
    purpose,
    originView,
    resendAfter: Number(data?.resendAfter) || 45,
    devCode: data?.devCode || ''
  };

  els.otpKicker.textContent = copy.kicker;
  els.otpTitle.textContent = copy.title;
  els.otpLead.textContent = copy.lead(email);
  els.otpSubmit.textContent = copy.submit;
  els.otpCode.value = '';
  els.otpNewPassword.value = '';
  els.otpPasswordField.hidden = purpose !== 'reset';
  if (purpose === 'reset') els.otpNewPassword.required = true;
  else els.otpNewPassword.required = false;
  els.otpError.hidden = true;
  els.otpNote.hidden = true;
  els.otpNote.textContent = '';
  showDevCode(state.otp.devCode);

  switchView('otp', { push: false, focus: false });
  startResendTimer(state.otp.resendAfter);
  window.setTimeout(() => {
    if (purpose === 'reset' && state.otp?.devCode) els.otpNewPassword.focus();
    else els.otpCode.focus();
  }, 30);
}

async function handleOtpSubmit(event) {
  event.preventDefault();
  if (!state.otp || state.busy) return;
  showError(els.otpError, '');
  els.otpNote.hidden = true;

  const code = els.otpCode.value.replace(/\D/g, '');
  if (code.length !== 6) {
    showError(els.otpError, 'Enter the 6-digit code from your email.');
    els.otpCode.focus();
    return;
  }

  const { email, purpose, originView } = state.otp;
  let newPassword = '';
  if (purpose === 'reset') {
    newPassword = els.otpNewPassword.value;
    if (newPassword.length < 8) {
      showError(els.otpError, 'Use a password with at least 8 characters.');
      els.otpNewPassword.focus();
      return;
    }
  }

  state.busy = true;
  setBusy(els.otpSubmit, true, purpose === 'reset' ? 'Resetting password…' : 'Checking code…');
  try {
    if (purpose === 'signup') {
      await postJson('/api/auth/signup/verify', { email, code });
    } else if (purpose === 'login') {
      await postJson('/api/auth/login/otp/verify', { email, code });
    } else {
      await postJson('/api/auth/password/reset', { email, code, password: newPassword });
    }
    window.location.assign('/');
  } catch (error) {
    state.busy = false;
    setBusy(els.otpSubmit, false);
    showError(els.otpError, error.message || 'That code did not work. Try again.');
    if (originView === 'forgot' || originView === 'signup') {
      // Keep the email visible so the user can request a fresh code if needed.
    }
  }
}

async function handleResend() {
  if (!state.otp || state.busy || els.resendBtn.disabled) return;
  showError(els.otpError, '');
  els.otpNote.hidden = true;
  els.resendBtn.disabled = true;
  els.resendBtn.textContent = 'Sending…';
  try {
    const data = await postJson('/api/auth/otp/resend', { email: state.otp.email, purpose: state.otp.purpose });
    state.otp.resendAfter = Number(data.resendAfter) || 45;
    state.otp.devCode = data.devCode || '';
    showDevCode(state.otp.devCode);
    els.otpCode.value = '';
    els.otpNote.textContent = `A new code was sent to ${state.otp.email}.`;
    els.otpNote.hidden = false;
    startResendTimer(state.otp.resendAfter);
    els.otpCode.focus();
  } catch (error) {
    showError(els.otpError, error.message || 'Could not send a new code. Try again.');
    if (error.code === 'OTP_COOLDOWN') {
      // The server knows the remaining wait. Enable the button again shortly.
      const seconds = Number(String(error.message).match(/(\d+)\s*seconds?/i)?.[1]) || 30;
      startResendTimer(seconds);
    } else {
      els.resendBtn.disabled = false;
      els.resendBtn.textContent = 'Resend code';
    }
  }
}

/* ---------- Form handlers ---------- */

async function handleLogin(event) {
  event.preventDefault();
  showError(els.loginError, '');
  const email = els.loginEmail.value.trim();
  const password = els.loginPassword.value;
  if (!email) { showError(els.loginError, 'Enter your email address.'); els.loginEmail.focus(); return; }
  if (!validEmail(email)) { showError(els.loginError, 'Enter a valid email address.'); els.loginEmail.focus(); return; }
  if (!password) { showError(els.loginError, 'Enter your password.'); els.loginPassword.focus(); return; }

  setBusy(els.loginSubmit, true, 'Signing in…');
  try {
    await postJson('/api/auth/login', { email, password });
    window.location.assign('/');
  } catch (error) {
    setBusy(els.loginSubmit, false);
    showError(els.loginError, error.message || 'Could not sign in. Try again.');
    els.loginPassword.focus();
    els.loginPassword.select();
  }
}

async function handleSignup(event) {
  event.preventDefault();
  showError(els.signupError, '');
  const name = els.signupName.value.trim();
  const email = els.signupEmail.value.trim();
  const password = els.signupPassword.value;
  if (name.length < 2) { showError(els.signupError, 'Add your name (at least 2 characters).'); els.signupName.focus(); return; }
  if (!validEmail(email)) { showError(els.signupError, 'Enter a valid email address.'); els.signupEmail.focus(); return; }
  if (password.length < 8) { showError(els.signupError, 'Use a password with at least 8 characters.'); els.signupPassword.focus(); return; }

  setBusy(els.signupSubmit, true, 'Sending code…');
  try {
    const data = await postJson('/api/auth/signup/request', { name, email, password });
    setBusy(els.signupSubmit, false);
    startOtp({ email, purpose: 'signup', data, originView: 'signup' });
  } catch (error) {
    setBusy(els.signupSubmit, false);
    showError(els.signupError, error.message || 'Could not start signup. Try again.');
  }
}

async function handleLoginCode(event) {
  event.preventDefault();
  showError(els.loginCodeError, '');
  const email = els.loginCodeEmail.value.trim();
  if (!validEmail(email)) {
    showError(els.loginCodeError, 'Enter a valid email address.');
    els.loginCodeEmail.focus();
    return;
  }

  setBusy(els.loginCodeSubmit, true, 'Sending code…');
  try {
    const data = await postJson('/api/auth/login/otp/request', { email });
    setBusy(els.loginCodeSubmit, false);
    startOtp({ email, purpose: 'login', data, originView: 'login-code' });
  } catch (error) {
    setBusy(els.loginCodeSubmit, false);
    showError(els.loginCodeError, error.message || 'Could not send a code. Try again.');
  }
}

async function handleForgot(event) {
  event.preventDefault();
  showError(els.forgotError, '');
  const email = els.forgotEmail.value.trim();
  if (!validEmail(email)) {
    showError(els.forgotError, 'Enter a valid email address.');
    els.forgotEmail.focus();
    return;
  }

  setBusy(els.forgotSubmit, true, 'Sending code…');
  try {
    const data = await postJson('/api/auth/password/forgot', { email });
    setBusy(els.forgotSubmit, false);
    startOtp({ email, purpose: 'reset', data, originView: 'forgot' });
  } catch (error) {
    setBusy(els.forgotSubmit, false);
    showError(els.forgotError, error.message || 'Could not send a reset code. Try again.');
  }
}

/* ---------- Events and startup ---------- */

els.loginForm.addEventListener('submit', handleLogin);
els.signupForm.addEventListener('submit', handleSignup);
els.loginCodeForm.addEventListener('submit', handleLoginCode);
els.forgotForm.addEventListener('submit', handleForgot);
els.otpForm.addEventListener('submit', handleOtpSubmit);
els.resendBtn.addEventListener('click', handleResend);

els.otpCode.addEventListener('input', () => {
  const digits = els.otpCode.value.replace(/\D/g, '').slice(0, 6);
  if (els.otpCode.value !== digits) els.otpCode.value = digits;
});

els.otpChangeBtn.addEventListener('click', () => {
  const origin = state.otp?.originView || 'login';
  state.otp = null;
  stopResendTimer();
  clearErrors();
  switchView(origin, { push: true });
});

document.addEventListener('click', (event) => {
  const link = event.target.closest('[data-goto]');
  if (!link) return;
  if (link.tagName === 'A') event.preventDefault();
  showBanner('');
  switchView(link.dataset.goto, { push: true });
});

for (const link of els.oauthLinks) {
  link.addEventListener('click', (event) => {
    const provider = link.dataset.oauth;
    if (state.config[provider] === false) {
      event.preventDefault();
      const label = provider === 'google' ? 'Google' : 'GitHub';
      const vars = provider === 'google' ? 'GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET' : 'GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET';
      showBanner(`${label} sign-in is not set up yet. Add ${vars} to .env, then restart the server.`);
      return;
    }
    showBanner('');
  });
}

window.addEventListener('popstate', () => {
  if (state.view === 'otp') {
    state.otp = null;
    stopResendTimer();
  }
  clearErrors();
  showBanner('');
  switchView(viewFromLocation(), { push: false });
});

function init() {
  loadConfig();

  const params = new URLSearchParams(window.location.search);
  const oauthError = params.get('error');
  if (oauthError) {
    showBanner(OAUTH_ERRORS[oauthError] || 'Sign-in did not finish. Try again.');
    params.delete('error');
    params.delete('provider');
    const query = params.toString();
    const cleanUrl = `${window.location.pathname}${query ? `?${query}` : ''}`;
    window.history.replaceState({}, '', cleanUrl);
  }

  switchView(viewFromLocation(), { push: false, focus: !oauthError });
}

init();
