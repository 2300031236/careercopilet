// Accounts, password hashing, sessions and email one-time codes.
// Data is stored in data/auth.json. Only hashes of passwords, sessions and
// one-time codes are written to disk.

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import './env.js';
import { getEmailConfig, sendOtpEmail } from './email.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = process.env.CAREERCOMPASS_DATA_DIR
  ? path.resolve(process.env.CAREERCOMPASS_DATA_DIR)
  : path.join(ROOT_DIR, 'data');
const AUTH_FILE = path.join(DATA_DIR, 'auth.json');

const SESSION_SECRET = String(process.env.SESSION_SECRET || '').trim() || crypto.randomBytes(32).toString('hex');
const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_RESEND_MS = 45 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const OTP_PURPOSES = ['signup', 'login', 'reset'];
const scryptAsync = promisify(crypto.scrypt);
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

let db = { version: 1, users: [], sessions: [], otps: [] };
let saveChain = Promise.resolve();

function authError(message, status = 400, code = 'AUTH_ERROR') {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  return error;
}

async function persist() {
  const snapshot = JSON.stringify(db, null, 2);
  saveChain = saveChain
    .catch(() => {})
    .then(async () => {
      await fs.mkdir(DATA_DIR, { recursive: true });
      const tempFile = `${AUTH_FILE}.${process.pid}.tmp`;
      await fs.writeFile(tempFile, snapshot, 'utf8');
      await fs.rename(tempFile, AUTH_FILE);
    });
  return saveChain;
}

function pruneMemory() {
  const now = Date.now();
  db.sessions = db.sessions.filter((session) => Date.parse(session.expiresAt) > now);
  db.otps = db.otps.filter((otp) => Date.parse(otp.expiresAt) > now - 60 * 60 * 1000);
}

export async function initAuthStore() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  try {
    const raw = await fs.readFile(AUTH_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.users)) {
      throw new Error('Unexpected account store format.');
    }
    db = {
      version: 1,
      users: parsed.users,
      sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
      otps: Array.isArray(parsed.otps) ? parsed.otps : []
    };
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn(`[auth] Could not read data/auth.json (${error.message}). Starting with no accounts.`);
    db = { version: 1, users: [], sessions: [], otps: [] };
  }
  pruneMemory();
  await persist();
}

/* ---------- Normalization and hashing ---------- */

export function normalizeEmail(value) {
  return String(value ?? '').trim().toLowerCase().slice(0, 254);
}

export function isValidEmail(email) {
  return typeof email === 'string' && email.length >= 5 && email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
}

function sanitizeName(value, fallback = 'CareerCompass user') {
  const cleaned = String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  return cleaned || fallback;
}

export function validatePassword(password) {
  const value = String(password ?? '');
  if (value.length < 8) return 'Use a password with at least 8 characters.';
  if (value.length > 200) return 'That password is too long. Use 200 characters or fewer.';
  return null;
}

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = await scryptAsync(String(password), salt, 64, SCRYPT_OPTIONS);
  return `scrypt$16384$8$1$${salt}$${Buffer.from(derived).toString('hex')}`;
}

export async function verifyPassword(password, storedHash) {
  if (!storedHash || typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p)) return false;
  try {
    const expected = Buffer.from(parts[5], 'hex');
    const derived = await scryptAsync(String(password), parts[4], expected.length, { N, r, p, maxmem: 64 * 1024 * 1024 });
    const actual = Buffer.from(derived);
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

function hmac(value) {
  return crypto.createHmac('sha256', SESSION_SECRET).update(String(value)).digest('hex');
}

function hashSessionToken(token) {
  return hmac(`session:${token}`);
}

function hashOtp(purpose, email, code) {
  return hmac(`otp:${purpose}:${email}:${code}`);
}

function safeHexEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  } catch {
    return false;
  }
}

/* ---------- Users ---------- */

export function toPublicUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    avatarUrl: user.avatarUrl || '',
    providers: Object.keys(user.oauth || {}),
    hasPassword: Boolean(user.passwordHash),
    createdAt: user.createdAt
  };
}

export function findUserByEmail(email) {
  const normalized = normalizeEmail(email);
  return db.users.find((user) => user.email === normalized) || null;
}

export function findUserById(id) {
  return db.users.find((user) => user.id === id) || null;
}

async function createUser({ name, email, passwordHash = null, provider = null, providerId = null, avatarUrl = '' }) {
  const normalized = normalizeEmail(email);
  if (!isValidEmail(normalized)) throw authError('Enter a valid email address.', 400, 'VALIDATION');
  if (db.users.some((user) => user.email === normalized)) {
    throw authError('An account with this email already exists. Sign in instead.', 409, 'EMAIL_IN_USE');
  }
  const now = new Date().toISOString();
  const oauth = provider && providerId ? { [provider]: { id: String(providerId), email: normalized } } : {};
  const user = {
    id: crypto.randomUUID(),
    name: sanitizeName(name, normalized.split('@')[0]),
    email: normalized,
    emailVerifiedAt: now,
    passwordHash: passwordHash || null,
    oauth,
    avatarUrl: String(avatarUrl || '').slice(0, 500),
    createdAt: now,
    updatedAt: now
  };
  db.users.push(user);
  await persist();
  return user;
}

export async function upsertOAuthUser({ provider, providerId, email, name, avatarUrl = '' }) {
  if (!['google', 'github'].includes(provider)) throw authError('Unsupported sign-in provider.', 400, 'OAUTH_PROVIDER');
  const normalized = normalizeEmail(email);
  if (!isValidEmail(normalized)) throw authError('The sign-in provider did not share a verified email address.', 400, 'OAUTH_EMAIL');
  if (!providerId) throw authError('The sign-in provider did not share an account id.', 400, 'OAUTH_FAILED');

  let user = db.users.find((item) => item.oauth?.[provider]?.id === String(providerId));
  if (!user) user = findUserByEmail(normalized);

  if (!user) {
    return createUser({ name, email: normalized, provider, providerId, avatarUrl });
  }

  const now = new Date().toISOString();
  user.oauth = user.oauth && typeof user.oauth === 'object' ? user.oauth : {};
  user.oauth[provider] = { id: String(providerId), email: normalized };
  if (!user.avatarUrl && avatarUrl) user.avatarUrl = String(avatarUrl).slice(0, 500);
  if ((!user.name || user.name === 'CareerCompass user') && name) user.name = sanitizeName(name, user.email.split('@')[0]);
  if (!user.emailVerifiedAt) user.emailVerifiedAt = now;
  user.updatedAt = now;
  await persist();
  return user;
}

async function updateUserPassword(user, passwordHash) {
  const now = new Date().toISOString();
  user.passwordHash = passwordHash;
  if (!user.emailVerifiedAt) user.emailVerifiedAt = now;
  user.updatedAt = now;
  await persist();
  return user;
}

/* ---------- Sessions ---------- */

export async function createSession(userId) {
  pruneMemory();
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  db.sessions.push({
    id: hashSessionToken(token),
    userId,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + SESSION_TTL_MS).toISOString()
  });
  await persist();
  return token;
}

export function getUserBySessionToken(token) {
  if (!token || typeof token !== 'string') return null;
  const id = hashSessionToken(token);
  const now = Date.now();
  const session = db.sessions.find((item) => item.id === id && Date.parse(item.expiresAt) > now);
  if (!session) return null;
  const user = findUserById(session.userId);
  if (!user) return null;
  return { user, session };
}

export async function destroySession(token) {
  if (!token) return;
  const id = hashSessionToken(token);
  const before = db.sessions.length;
  db.sessions = db.sessions.filter((session) => session.id !== id);
  if (db.sessions.length !== before) await persist();
}

export async function destroyUserSessions(userId) {
  const before = db.sessions.length;
  db.sessions = db.sessions.filter((session) => session.userId !== userId);
  if (db.sessions.length !== before) await persist();
}

/* ---------- One-time email codes ---------- */

function otpKey(purpose, email) {
  return `${purpose}:${email}`;
}

async function issueOtp({ purpose, email, data = null }) {
  if (!OTP_PURPOSES.includes(purpose)) throw authError('That code type is not supported.', 400, 'VALIDATION');
  const key = otpKey(purpose, email);
  const now = Date.now();
  const existing = db.otps.find((otp) => otp.key === key);
  if (existing) {
    const sentAt = Date.parse(existing.lastSentAt || '');
    if (Number.isFinite(sentAt)) {
      const waitMs = OTP_RESEND_MS - (now - sentAt);
      if (waitMs > 0) {
        throw authError(`Please wait ${Math.ceil(waitMs / 1000)} seconds before requesting another code.`, 429, 'OTP_COOLDOWN');
      }
    }
  }

  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  const record = {
    key,
    purpose,
    email,
    codeHash: hashOtp(purpose, email, code),
    expiresAt: new Date(now + OTP_TTL_MS).toISOString(),
    attempts: 0,
    lastSentAt: new Date(now).toISOString(),
    data: data ?? existing?.data ?? null
  };
  db.otps = db.otps.filter((otp) => otp.key !== key);
  db.otps.push(record);
  await persist();

  const config = getEmailConfig();
  if (!config.devMode) {
    try {
      await sendOtpEmail({ to: email, code, purpose });
    } catch (error) {
      db.otps = db.otps.filter((otp) => otp.key !== key);
      await persist();
      throw error;
    }
  }

  const result = {
    ok: true,
    email,
    expiresIn: Math.floor(OTP_TTL_MS / 1000),
    resendAfter: Math.floor(OTP_RESEND_MS / 1000),
    devMode: config.devMode
  };
  if (config.devMode) result.devCode = code;
  return result;
}

async function consumeOtp(purpose, email, code) {
  const normalizedCode = String(code ?? '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(normalizedCode)) throw authError('Enter the 6-digit code from your email.', 400, 'OTP_FORMAT');
  const key = otpKey(purpose, email);
  const index = db.otps.findIndex((otp) => otp.key === key);
  if (index === -1) throw authError('That code has expired or was already used. Request a new code.', 400, 'OTP_EXPIRED');
  const record = db.otps[index];
  const now = Date.now();

  if (Date.parse(record.expiresAt) <= now) {
    db.otps.splice(index, 1);
    await persist();
    throw authError('That code has expired. Request a new code.', 400, 'OTP_EXPIRED');
  }
  if ((record.attempts || 0) >= OTP_MAX_ATTEMPTS) {
    db.otps.splice(index, 1);
    await persist();
    throw authError('Too many incorrect attempts. Request a new code.', 429, 'OTP_ATTEMPTS');
  }

  const inputHash = hashOtp(purpose, email, normalizedCode);
  if (!safeHexEqual(record.codeHash, inputHash)) {
    record.attempts = (record.attempts || 0) + 1;
    await persist();
    throw authError('That code is not correct. Check the email and try again.', 400, 'OTP_INVALID');
  }

  db.otps.splice(index, 1);
  await persist();
  return record;
}

export async function resendOtp({ email, purpose }) {
  const normalized = normalizeEmail(email);
  if (!OTP_PURPOSES.includes(purpose)) throw authError('That code type is not supported.', 400, 'VALIDATION');
  if (!isValidEmail(normalized)) throw authError('Enter a valid email address.', 400, 'VALIDATION');
  const record = db.otps.find((otp) => otp.key === otpKey(purpose, normalized));
  if (!record) throw authError('Request a new code from the form first.', 400, 'OTP_MISSING');
  if (Date.parse(record.expiresAt) <= Date.now()) {
    db.otps = db.otps.filter((otp) => otp.key !== record.key);
    await persist();
    throw authError('That code has expired. Go back and request a new code.', 400, 'OTP_EXPIRED');
  }
  return issueOtp({ purpose, email: normalized, data: record.data ?? null });
}

export async function requestSignupOtp({ name, email, password }) {
  const cleanName = sanitizeName(name, '');
  if (cleanName.length < 2) throw authError('Add your name (at least 2 characters).', 400, 'VALIDATION');
  const normalized = normalizeEmail(email);
  if (!isValidEmail(normalized)) throw authError('Enter a valid email address.', 400, 'VALIDATION');
  const passwordError = validatePassword(password);
  if (passwordError) throw authError(passwordError, 400, 'VALIDATION');
  if (db.users.some((user) => user.email === normalized)) {
    throw authError('An account with this email already exists. Sign in or reset your password.', 409, 'EMAIL_IN_USE');
  }
  const passwordHash = await hashPassword(password);
  return issueOtp({ purpose: 'signup', email: normalized, data: { name: cleanName, passwordHash } });
}

export async function verifySignupOtp({ email, code }) {
  const normalized = normalizeEmail(email);
  const record = await consumeOtp('signup', normalized, code);
  const data = record.data;
  if (!data?.passwordHash) throw authError('Signup details were lost. Start signup again.', 400, 'SIGNUP_EXPIRED');
  if (db.users.some((user) => user.email === normalized)) {
    throw authError('An account with this email already exists. Sign in instead.', 409, 'EMAIL_IN_USE');
  }
  const user = await createUser({ name: data.name, email: normalized, passwordHash: data.passwordHash });
  const token = await createSession(user.id);
  return { user, token };
}

export async function requestLoginOtp({ email }) {
  const normalized = normalizeEmail(email);
  if (!isValidEmail(normalized)) throw authError('Enter a valid email address.', 400, 'VALIDATION');
  const user = findUserByEmail(normalized);
  if (!user) throw authError('No CareerCompass account uses that email. Create an account first.', 404, 'ACCOUNT_NOT_FOUND');
  return issueOtp({ purpose: 'login', email: normalized });
}

export async function verifyLoginOtp({ email, code }) {
  const normalized = normalizeEmail(email);
  await consumeOtp('login', normalized, code);
  const user = findUserByEmail(normalized);
  if (!user) throw authError('No CareerCompass account uses that email. Create an account first.', 404, 'ACCOUNT_NOT_FOUND');
  const token = await createSession(user.id);
  return { user, token };
}

export async function authenticatePassword({ email, password }) {
  const normalized = normalizeEmail(email);
  if (!isValidEmail(normalized)) throw authError('Enter a valid email address.', 400, 'VALIDATION');
  const user = findUserByEmail(normalized);
  const value = String(password ?? '');
  if (!user || !user.passwordHash || !value) throw authError('Email or password is not correct.', 401, 'LOGIN_FAILED');
  const ok = await verifyPassword(value, user.passwordHash);
  if (!ok) throw authError('Email or password is not correct.', 401, 'LOGIN_FAILED');
  return user;
}

export async function requestPasswordResetOtp({ email }) {
  const normalized = normalizeEmail(email);
  if (!isValidEmail(normalized)) throw authError('Enter a valid email address.', 400, 'VALIDATION');
  const user = findUserByEmail(normalized);
  if (!user) throw authError('No CareerCompass account uses that email. Check the address or create an account.', 404, 'ACCOUNT_NOT_FOUND');
  return issueOtp({ purpose: 'reset', email: normalized });
}

export async function resetPassword({ email, code, password }) {
  const normalized = normalizeEmail(email);
  const passwordError = validatePassword(password);
  if (passwordError) throw authError(passwordError, 400, 'VALIDATION');
  await consumeOtp('reset', normalized, code);
  const user = findUserByEmail(normalized);
  if (!user) throw authError('No CareerCompass account uses that email. Check the address or create an account.', 404, 'ACCOUNT_NOT_FOUND');
  const passwordHash = await hashPassword(password);
  await updateUserPassword(user, passwordHash);
  await destroyUserSessions(user.id);
  const token = await createSession(user.id);
  return { user, token };
}

