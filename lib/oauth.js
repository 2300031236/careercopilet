// Google and GitHub OAuth 2.0 helpers.
// Authorize, token and profile URLs can be overridden with env vars for tests.

import './env.js';

function env(name, fallback) {
  return (process.env[name] || '').trim() || fallback;
}

function providerSettings(provider) {
  if (provider === 'google') {
    return {
      clientId: env('GOOGLE_CLIENT_ID', ''),
      clientSecret: env('GOOGLE_CLIENT_SECRET', ''),
      authorizeUrl: env('GOOGLE_AUTHORIZE_URL', 'https://accounts.google.com/o/oauth2/v2/auth'),
      tokenUrl: env('GOOGLE_TOKEN_URL', 'https://oauth2.googleapis.com/token'),
      userInfoUrl: env('GOOGLE_USERINFO_URL', 'https://openidconnect.googleapis.com/v1/userinfo'),
      redirectPath: '/api/auth/oauth/google/callback'
    };
  }
  if (provider === 'github') {
    return {
      clientId: env('GITHUB_CLIENT_ID', ''),
      clientSecret: env('GITHUB_CLIENT_SECRET', ''),
      authorizeUrl: env('GITHUB_AUTHORIZE_URL', 'https://github.com/login/oauth/authorize'),
      tokenUrl: env('GITHUB_TOKEN_URL', 'https://github.com/login/oauth/access_token'),
      userInfoUrl: env('GITHUB_API_URL', 'https://api.github.com'),
      redirectPath: '/api/auth/oauth/github/callback'
    };
  }
  return null;
}

export function getOAuthConfig() {
  const google = providerSettings('google');
  const github = providerSettings('github');
  return {
    google: Boolean(google.clientId && google.clientSecret),
    github: Boolean(github.clientId && github.clientSecret)
  };
}

export function isProviderConfigured(provider) {
  const settings = providerSettings(provider);
  return Boolean(settings && settings.clientId && settings.clientSecret);
}

export function buildAuthorizeUrl(provider, { redirectUri, state }) {
  const settings = providerSettings(provider);
  if (!settings || !settings.clientId || !settings.clientSecret) {
    throw Object.assign(new Error(`${provider} sign-in is not set up yet.`), { status: 400, code: 'OAUTH_NOT_CONFIGURED' });
  }
  if (provider === 'google') {
    const url = new URL(settings.authorizeUrl);
    url.searchParams.set('client_id', settings.clientId);
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', 'openid email profile');
    url.searchParams.set('state', state);
    url.searchParams.set('prompt', 'select_account');
    return url.toString();
  }
  const url = new URL(settings.authorizeUrl);
  url.searchParams.set('client_id', settings.clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('scope', 'read:user user:email');
  url.searchParams.set('state', state);
  url.searchParams.set('allow_signup', 'true');
  return url.toString();
}

async function fetchJson(url, options, label) {
  let response;
  try {
    response = await fetch(url, { ...options, signal: AbortSignal.timeout(15_000) });
  } catch (error) {
    const reason = error?.name === 'TimeoutError' ? `${label} took too long to respond.` : `Could not reach ${label}.`;
    throw Object.assign(new Error(reason), { status: 502, code: 'OAUTH_FAILED' });
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    console.warn(`[oauth] ${label} error ${response.status}: ${String(data?.error_description || data?.error || data?.message || '').slice(0, 200)}`);
    throw Object.assign(new Error(`${label} did not complete sign-in.`), { status: 502, code: 'OAUTH_FAILED' });
  }
  return data || {};
}

async function exchangeCode(provider, settings, code, redirectUri) {
  // Token exchange uses a form body for both providers.
  const body = new URLSearchParams({
    client_id: settings.clientId,
    client_secret: settings.clientSecret,
    code,
    redirect_uri: redirectUri
  });
  if (provider === 'github') {
    body.set('grant_type', 'authorization_code');
    const data = await fetchJson(settings.tokenUrl, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString()
    }, 'GitHub');
    if (!data.access_token) throw Object.assign(new Error('GitHub did not return an access token.'), { status: 502, code: 'OAUTH_FAILED' });
    return data.access_token;
  }
  body.set('grant_type', 'authorization_code');
  const data = await fetchJson(settings.tokenUrl, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString()
  }, 'Google');
  if (!data.access_token) throw Object.assign(new Error('Google did not return an access token.'), { status: 502, code: 'OAUTH_FAILED' });
  return data.access_token;
}

export async function fetchOAuthProfile(provider, { code, redirectUri }) {
  const settings = providerSettings(provider);
  if (!settings || !settings.clientId || !settings.clientSecret) {
    throw Object.assign(new Error(`${provider} sign-in is not set up yet.`), { status: 400, code: 'OAUTH_NOT_CONFIGURED' });
  }
  if (!code) throw Object.assign(new Error('The sign-in code was missing.'), { status: 400, code: 'OAUTH_FAILED' });

  const accessToken = await exchangeCode(provider, settings, code, redirectUri);

  if (provider === 'google') {
    const profile = await fetchJson(settings.userInfoUrl, {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' }
    }, 'Google');
    if (!profile.email) throw Object.assign(new Error('Google did not share an email address.'), { status: 400, code: 'OAUTH_EMAIL' });
    if (profile.email_verified === false) throw Object.assign(new Error('Your Google email address is not verified.'), { status: 400, code: 'OAUTH_EMAIL' });
    return {
      provider: 'google',
      providerId: String(profile.sub || ''),
      email: profile.email,
      name: profile.name || profile.given_name || '',
      avatarUrl: profile.picture || ''
    };
  }

  const githubBase = settings.userInfoUrl.replace(/\/+$/, '');
  const profile = await fetchJson(`${githubBase}/user`, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/vnd.github+json', 'User-Agent': 'CareerCompass' }
  }, 'GitHub');
  const emailsUrl = `${githubBase}/user/emails`;
  let emails = [];
  try {
    const emailResponse = await fetch(emailsUrl, {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/vnd.github+json', 'User-Agent': 'CareerCompass' },
      signal: AbortSignal.timeout(15_000)
    });
    if (emailResponse.ok) emails = await emailResponse.json().catch(() => []);
  } catch {
    emails = [];
  }
  const list = Array.isArray(emails) ? emails : [];
  const primary = list.find((item) => item && item.primary && item.verified) || list.find((item) => item && item.verified);
  const email = primary?.email || (profile.email && !list.length ? profile.email : '');
  if (!email) throw Object.assign(new Error('GitHub did not share a verified email address. Add a verified email to GitHub, or sign in with email instead.'), { status: 400, code: 'OAUTH_EMAIL' });
  return {
    provider: 'github',
    providerId: String(profile.id || ''),
    email,
    name: profile.name || profile.login || '',
    avatarUrl: profile.avatar_url || ''
  };
}
