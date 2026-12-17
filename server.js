import './lib/env.js';
import crypto from 'node:crypto';
import express from 'express';
import multer from 'multer';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  initStore,
  listDocs,
  getStats,
  addDocument,
  removeDocument,
  seedMissingDocs,
  embedPendingChunks
} from './lib/store.js';
import {
  isConfigured,
  getConfigInfo,
  embedTexts,
  createChatCompletion,
  createJsonCompletion,
  AiError,
  CHAT_MODEL
} from './lib/ai.js';
import { retrieveContext } from './lib/rag.js';
import { normalizeProfile, buildCareerPrompt, normalizeMessages } from './lib/prompt.js';
import {
  normalizeInterviewSetup,
  normalizeQuestion,
  normalizeTranscript,
  buildInterviewStartPrompt,
  buildInterviewAnswerPrompt,
  normalizeAnswerResult,
  computeInterviewReport,
  buildInterviewReportPrompt,
  normalizeInterviewReport,
  normalizeResumeRequest,
  buildResumePrompt,
  normalizeResumeReview
} from './lib/coach.js';
import {
  initAuthStore,
  toPublicUser,
  getUserBySessionToken,
  createSession,
  destroySession,
  requestSignupOtp,
  resendOtp,
  verifySignupOtp,
  requestLoginOtp,
  verifyLoginOtp,
  authenticatePassword,
  requestPasswordResetOtp,
  resetPassword,
  upsertOAuthUser
} from './lib/auth.js';
import { getOAuthConfig, isProviderConfigured, buildAuthorizeUrl, fetchOAuthProfile } from './lib/oauth.js';
import { EmailError, getEmailConfig, sendInterviewReportEmail, emailNotConfiguredMessage } from './lib/email.js';
import { initReportStore, saveInterviewReport, getInterviewReport, updateInterviewReportEmail } from './lib/reports.js';

const require = createRequire(import.meta.url);
const pdfParse = require('pdf-parse/lib/pdf-parse.js');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || (process.env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1');
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_TEXT_CHARS = 120_000;
const MAX_RESUME_CHARS = 50_000;

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '2mb' }));

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
  next();
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_BYTES, files: 1 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!['.pdf', '.txt', '.md', '.markdown'].includes(ext)) {
      const error = new Error('Unsupported file type. Upload a PDF, TXT, or MD file.');
      error.status = 400;
      cb(error);
      return;
    }
    cb(null, true);
  }
});

const SESSION_COOKIE = 'cc_session';
const OAUTH_STATE_COOKIE = 'cc_oauth_state';
const COOKIE_MAX_AGE_SEC = 30 * 24 * 60 * 60;
const rateBuckets = new Map();
const reportEmailCooldowns = new Map();

function getAppUrl() {
  const configured = String(process.env.APP_URL || '').trim().replace(/\/+$/, '');
  return configured || `http://${HOST}:${PORT}`;
}

function parseCookies(header) {
  const cookies = {};
  if (!header) return cookies;
  for (const part of String(header).split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    const name = part.slice(0, index).trim();
    if (!name) continue;
    let value = part.slice(index + 1).trim();
    try { value = decodeURIComponent(value); } catch { /* keep raw value */ }
    cookies[name] = value;
  }
  return cookies;
}

function secureSuffix() {
  return getAppUrl().startsWith('https://') || String(process.env.COOKIE_SECURE || '') === '1' ? '; Secure' : '';
}

function setSessionCookie(res, token) {
  res.append('Set-Cookie', `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${COOKIE_MAX_AGE_SEC}${secureSuffix()}`);
}

function clearSessionCookie(res) {
  res.append('Set-Cookie', `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureSuffix()}`);
}

function setOAuthStateCookie(res, value) {
  res.append('Set-Cookie', `${OAUTH_STATE_COOKIE}=${encodeURIComponent(value)}; Path=/api/auth; HttpOnly; SameSite=Lax; Max-Age=600${secureSuffix()}`);
}

function clearOAuthStateCookie(res) {
  res.append('Set-Cookie', `${OAUTH_STATE_COOKIE}=; Path=/api/auth; HttpOnly; SameSite=Lax; Max-Age=0${secureSuffix()}`);
}

function attachAuth(req, res, next) {
  try {
    const cookies = parseCookies(req.headers.cookie);
    req.sessionToken = cookies[SESSION_COOKIE] || '';
    const auth = req.sessionToken ? getUserBySessionToken(req.sessionToken) : null;
    req.user = auth?.user || null;
    req.session = auth?.session || null;
  } catch (error) {
    console.warn(`[auth] Session lookup failed: ${error.message}`);
    req.user = null;
    req.session = null;
  }
  next();
}
app.use(attachAuth);

function requireApiAuth(req, res, next) {
  if (req.user) return next();
  return res.status(401).json({ code: 'UNAUTHENTICATED', error: 'Please sign in to continue.' });
}

function limitAuth(limit, windowMs = 10 * 60 * 1000) {
  return (req, res, next) => {
    const key = `${req.ip || 'local'}:${req.method}:${req.originalUrl.split('?')[0]}`;
    const now = Date.now();
    if (rateBuckets.size > 2000) {
      for (const [bucketKey, bucket] of rateBuckets) {
        if (now - bucket.start > 60 * 60 * 1000) rateBuckets.delete(bucketKey);
      }
    }
    let bucket = rateBuckets.get(key);
    if (!bucket || now - bucket.start > windowMs) {
      bucket = { start: now, count: 0 };
      rateBuckets.set(key, bucket);
    }
    bucket.count += 1;
    if (bucket.count > limit) {
      return res.status(429).json({ code: 'RATE_LIMIT', error: 'Too many tries. Wait a few minutes and try again.' });
    }
    return next();
  };
}

function redirectOAuthError(res, code, provider) {
  const params = new URLSearchParams({ error: code });
  if (provider) params.set('provider', provider);
  return res.redirect(`/login?${params.toString()}`);
}

function reportEmailUnavailableMessage() {
  const email = getEmailConfig();
  return email.devMode
    ? 'Email is not sent in local test mode. Add RESEND_API_KEY to .env to receive the full review by email.'
    : emailNotConfiguredMessage();
}

async function sendReportForRecord(record, user) {
  const emailConfig = getEmailConfig();
  if (!emailConfig.configured) {
    const status = { sent: false, to: user.email, at: null, error: reportEmailUnavailableMessage() };
    await updateInterviewReportEmail(record.id, status);
    return status;
  }
  try {
    await sendInterviewReportEmail({
      to: user.email,
      userName: user.name,
      setup: record.setup,
      report: record.report,
      turns: record.turns
    });
    const status = { sent: true, to: user.email, at: new Date().toISOString(), error: null };
    await updateInterviewReportEmail(record.id, status);
    return status;
  } catch (error) {
    console.warn(`[email] Interview report email failed: ${error.message}`);
    const status = { sent: false, to: user.email, at: null, error: error.message || 'Could not send the email. Try again.' };
    await updateInterviewReportEmail(record.id, status);
    return status;
  }
}

function toClientDoc(doc) {
  return {
    id: doc.id,
    title: doc.title,
    sourceType: doc.sourceType,
    filename: doc.filename,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    chunkCount: doc.chunks.length,
    embedded: doc.chunks.length > 0 && doc.chunks.every((chunk) => Array.isArray(chunk.embedding) && chunk.embedding.length > 0),
    preview: (doc.chunks[0]?.text || '').replace(/\s+/g, ' ').slice(0, 160)
  };
}

function titleFromFilename(filename) {
  return path.basename(filename || 'Untitled source', path.extname(filename || '')).replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140) || 'Untitled source';
}

function titleFromContent(content) {
  const firstLine = String(content || '').split(/\r?\n/).find((line) => line.trim());
  if (!firstLine) return 'Untitled note';
  return firstLine.replace(/^#+\s*/, '').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Untitled note';
}

function cleanExtractedText(text) {
  return String(text || '')
    .replace(/\u0000/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim();
}

async function tryEmbedAll() {
  if (!isConfigured()) return { attempted: false, warning: null };
  if (!getConfigInfo().embeddingsEnabled) return { attempted: false, warning: null };
  try {
    await embedPendingChunks(embedTexts);
    return { attempted: true, warning: null };
  } catch (error) {
    console.warn(`[embed] ${error.message}`);
    return {
      attempted: true,
      warning: 'Source saved, but the semantic index is not ready. Keyword search will still find it.'
    };
  }
}

async function getLibraryContext(query, userId = null) {
  const embeddingAttempt = await tryEmbedAll();
  let warning = embeddingAttempt.warning;
  const docs = listDocs({ includeChunks: true, userId });
  let queryEmbedding = null;
  const hasStoredEmbeddings = docs.some((doc) => doc.chunks.some((chunk) => Array.isArray(chunk.embedding) && chunk.embedding.length > 0));
  if (hasStoredEmbeddings) {
    try {
      const [vector] = await embedTexts([query]);
      if (Array.isArray(vector)) queryEmbedding = vector;
    } catch (error) {
      console.warn(`[embed] Query embedding failed, using keyword search: ${error.message}`);
      warning = 'Semantic search was unavailable for this answer. Keyword search was used.';
    }
  }
  const retrieval = retrieveContext(docs, query, queryEmbedding);
  return { ...retrieval, warning };
}

function ensureConfigured(res) {
  if (isConfigured()) return true;
  const keyName = getConfigInfo().keyName;
  res.status(503).json({
    code: 'NOT_CONFIGURED',
    error: `The AI model is not connected yet. Add a real ${keyName} to a .env file, restart the server, then try again.`
  });
  return false;
}

async function extractUploadedText(file) {
  const ext = path.extname(file.originalname || '').toLowerCase();
  if (ext !== '.pdf') return cleanExtractedText(file.buffer.toString('utf8'));
  try {
    const parsed = await pdfParse(file.buffer);
    return cleanExtractedText(parsed?.text || '');
  } catch {
    return null;
  }
}

/* ---------- Account and sign-in routes (public) ---------- */

app.get('/api/auth/config', (req, res) => {
  const oauth = getOAuthConfig();
  const email = getEmailConfig();
  res.json({
    google: oauth.google,
    github: oauth.github,
    emailConfigured: email.configured,
    emailDevMode: email.devMode
  });
});

app.get('/api/auth/me', (req, res) => {
  if (!req.user) return res.status(401).json({ code: 'UNAUTHENTICATED', error: 'Please sign in to continue.' });
  res.json({ user: toPublicUser(req.user) });
});

app.post('/api/auth/logout', async (req, res, next) => {
  try {
    if (req.sessionToken) await destroySession(req.sessionToken);
    clearSessionCookie(res);
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

app.post('/api/auth/signup/request', limitAuth(15), async (req, res, next) => {
  try {
    res.json(await requestSignupOtp(req.body && typeof req.body === 'object' ? req.body : {}));
  } catch (error) {
    next(error);
  }
});

app.post('/api/auth/signup/verify', limitAuth(30), async (req, res, next) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const { user, token } = await verifySignupOtp(body);
    setSessionCookie(res, token);
    res.json({ user: toPublicUser(user) });
  } catch (error) {
    next(error);
  }
});

app.post('/api/auth/otp/resend', limitAuth(15), async (req, res, next) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    res.json(await resendOtp({ email: body.email, purpose: body.purpose }));
  } catch (error) {
    next(error);
  }
});

app.post('/api/auth/login', limitAuth(20), async (req, res, next) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const user = await authenticatePassword(body);
    const token = await createSession(user.id);
    setSessionCookie(res, token);
    res.json({ user: toPublicUser(user) });
  } catch (error) {
    next(error);
  }
});

app.post('/api/auth/login/otp/request', limitAuth(15), async (req, res, next) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    res.json(await requestLoginOtp(body));
  } catch (error) {
    next(error);
  }
});

app.post('/api/auth/login/otp/verify', limitAuth(30), async (req, res, next) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const { user, token } = await verifyLoginOtp(body);
    setSessionCookie(res, token);
    res.json({ user: toPublicUser(user) });
  } catch (error) {
    next(error);
  }
});

app.post('/api/auth/password/forgot', limitAuth(15), async (req, res, next) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    res.json(await requestPasswordResetOtp(body));
  } catch (error) {
    next(error);
  }
});

app.post('/api/auth/password/reset', limitAuth(20), async (req, res, next) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const { user, token } = await resetPassword(body);
    setSessionCookie(res, token);
    res.json({ user: toPublicUser(user) });
  } catch (error) {
    next(error);
  }
});

app.get('/api/auth/oauth/:provider', (req, res) => {
  const provider = req.params.provider;
  if (provider !== 'google' && provider !== 'github') return res.status(404).json({ error: 'Sign-in provider not found.' });
  if (!isProviderConfigured(provider)) return redirectOAuthError(res, `${provider}_not_configured`, provider);
  try {
    const state = crypto.randomBytes(24).toString('base64url');
    setOAuthStateCookie(res, `${provider}:${state}`);
    const redirectUri = `${getAppUrl()}/api/auth/oauth/${provider}/callback`;
    res.redirect(buildAuthorizeUrl(provider, { redirectUri, state }));
  } catch (error) {
    console.warn(`[oauth] Could not start ${provider} sign-in: ${error.message}`);
    redirectOAuthError(res, `${provider}_not_configured`, provider);
  }
});

app.get('/api/auth/oauth/:provider/callback', async (req, res) => {
  const provider = req.params.provider;
  if (provider !== 'google' && provider !== 'github') return res.status(404).json({ error: 'Sign-in provider not found.' });
  const cookies = parseCookies(req.headers.cookie);
  const expectedState = cookies[OAUTH_STATE_COOKIE] || '';
  clearOAuthStateCookie(res);
  const queryState = typeof req.query.state === 'string' ? req.query.state : '';
  const queryCode = typeof req.query.code === 'string' ? req.query.code : '';

  if (req.query.error) return redirectOAuthError(res, `${provider}_cancelled`, provider);
  if (!isProviderConfigured(provider)) return redirectOAuthError(res, `${provider}_not_configured`, provider);
  if (!queryCode || !queryState || expectedState !== `${provider}:${queryState}`) {
    return redirectOAuthError(res, 'oauth_state', provider);
  }

  try {
    const redirectUri = `${getAppUrl()}/api/auth/oauth/${provider}/callback`;
    const profile = await fetchOAuthProfile(provider, { code: queryCode, redirectUri });
    const user = await upsertOAuthUser(profile);
    const token = await createSession(user.id);
    setSessionCookie(res, token);
    res.redirect('/');
  } catch (error) {
    console.warn(`[oauth] ${provider} callback failed: ${error.message}`);
    redirectOAuthError(res, error.code === 'OAUTH_EMAIL' ? 'oauth_email' : 'oauth_failed', provider);
  }
});

/* Everything below needs a signed-in account. */
app.use('/api', requireApiAuth);

app.get('/api/status', (req, res) => {
  res.json({ ...getConfigInfo(), ...getStats(req.user.id) });
});

app.get('/api/documents', (req, res) => {
  res.json({ documents: listDocs({ userId: req.user.id }) });
});

app.post('/api/documents', async (req, res, next) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const content = cleanExtractedText(body.content);
    if (content.length < 40) {
      return res.status(400).json({ error: 'Add at least a few sentences so the source is useful.' });
    }
    if (content.length > MAX_TEXT_CHARS) {
      return res.status(400).json({ error: `That source is too long. The limit is ${MAX_TEXT_CHARS.toLocaleString()} characters.` });
    }
    const title = String(body.title || '').trim().slice(0, 160) || titleFromContent(content);
    const doc = await addDocument({ title, content, sourceType: 'note', ownerId: req.user.id });
    const embedding = await tryEmbedAll();
    res.status(201).json({ document: toClientDoc(doc), warning: embedding.warning });
  } catch (error) {
    next(error);
  }
});

app.post('/api/documents/upload', upload.single('file'), async (req, res, next) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'Choose a PDF, TXT, or MD file to upload.' });
    }
    const ext = path.extname(req.file.originalname || '').toLowerCase();
    let extracted = '';
    if (ext === '.pdf') {
      try {
        const parsed = await pdfParse(req.file.buffer);
        extracted = cleanExtractedText(parsed?.text || '');
      } catch (error) {
        return res.status(400).json({ error: 'Could not read text from that PDF. It may be scanned or broken. Try a text-based PDF or paste the text instead.' });
      }
    } else {
      extracted = cleanExtractedText(req.file.buffer.toString('utf8'));
    }

    if (extracted.length < 40) {
      return res.status(400).json({ error: 'That file has too little readable text. Scanned PDFs and images are not supported. Paste the text instead.' });
    }
    if (extracted.length > MAX_TEXT_CHARS) {
      return res.status(400).json({ error: `That file is too long. The limit is ${MAX_TEXT_CHARS.toLocaleString()} characters (about 25,000 words).` });
    }

    const requestedTitle = String(req.body?.title || '').trim().slice(0, 160);
    const doc = await addDocument({
      title: requestedTitle || titleFromFilename(req.file.originalname),
      content: extracted,
      sourceType: ext === '.pdf' ? 'pdf' : 'file',
      filename: req.file.originalname,
      ownerId: req.user.id
    });
    const embedding = await tryEmbedAll();
    res.status(201).json({ document: toClientDoc(doc), warning: embedding.warning });
  } catch (error) {
    next(error);
  }
});

app.delete('/api/documents/:id', async (req, res, next) => {
  try {
    const removed = await removeDocument(req.params.id, req.user.id);
    if (!removed) return res.status(404).json({ error: 'Source not found.' });
    res.json({ ok: true, ...getStats(req.user.id) });
  } catch (error) {
    next(error);
  }
});

app.post('/api/documents/seed', async (req, res, next) => {
  try {
    const added = await seedMissingDocs(req.user.id);
    let warning = null;
    if (added > 0) {
      const embedding = await tryEmbedAll();
      warning = embedding.warning;
    }
    res.json({ added, documents: listDocs({ userId: req.user.id }), warning });
  } catch (error) {
    next(error);
  }
});

app.post('/api/chat', async (req, res, next) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const history = normalizeMessages(body.messages);
    const lastMessage = history[history.length - 1];
    if (!lastMessage || lastMessage.role !== 'user') {
      return res.status(400).json({ error: 'Send a question to the career guide first.' });
    }

    if (!ensureConfigured(res)) return;

    const profile = normalizeProfile(body.profile);
    let query = lastMessage.content.slice(0, 2000);
    if (query.length < 45) {
      const extras = [profile.targetRole, profile.interests].filter(Boolean).join(' ').slice(0, 240);
      if (extras) query = `${query} ${extras}`.slice(0, 2000);
    }

    const retrieval = await getLibraryContext(query, req.user.id);
    const warning = retrieval.warning || null;
    const today = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
    const systemPrompt = buildCareerPrompt({ profile, contextBlocks: retrieval.contextBlocks, today });

    let reply;
    try {
      reply = await createChatCompletion([{ role: 'system', content: systemPrompt }, ...history], { temperature: 0.4, maxTokens: 1300 });
    } catch (error) {
      if (error instanceof AiError && error.status === 503) {
        return res.status(503).json({ code: 'NOT_CONFIGURED', error: error.message });
      }
      return next(error);
    }

    res.json({
      reply,
      sources: retrieval.sources,
      retrievalMode: retrieval.mode,
      model: CHAT_MODEL,
      ...(warning ? { warning } : {})
    });
  } catch (error) {
    next(error);
  }
});

/* ---------- Interview practice ---------- */

app.post('/api/interview/start', async (req, res, next) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const setupResult = normalizeInterviewSetup(body);
    if (setupResult.error) return res.status(400).json({ error: setupResult.error });
    if (!ensureConfigured(res)) return;

    const { setup } = setupResult;
    const profile = normalizeProfile(body.profile);
    const query = `${setup.role} ${setup.company} ${setup.interviewType} interview questions STAR method ${profile.field || ''}`.slice(0, 400);
    const retrieval = await getLibraryContext(query, req.user.id);
    const prompt = buildInterviewStartPrompt({ setup, profile, contextBlocks: retrieval.contextBlocks });
    const raw = await createJsonCompletion(
      [{ role: 'system', content: prompt.system }, { role: 'user', content: prompt.user }],
      { temperature: 0.55, maxTokens: 2048 }
    );
    const question = normalizeQuestion(raw?.question ?? raw);
    if (!question) throw new AiError('The coach could not create a question. Try again.', 502);
    res.json({ setup, question, totalQuestions: setup.questionCount, model: CHAT_MODEL });
  } catch (error) {
    next(error);
  }
});

app.post('/api/interview/answer', async (req, res, next) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const setupResult = normalizeInterviewSetup(body.setup);
    if (setupResult.error) return res.status(400).json({ error: setupResult.error });
    const { setup } = setupResult;

    const questionNumber = Number(body.questionNumber);
    if (!Number.isInteger(questionNumber) || questionNumber < 1 || questionNumber > setup.questionCount) {
      return res.status(400).json({ error: 'That interview step is not valid. Restart the interview and try again.' });
    }
    const question = normalizeQuestion(body.question);
    if (!question) return res.status(400).json({ error: 'The interview question was missing. Restart the interview and try again.' });

    const answer = String(body.answer ?? '').replace(/\u0000/g, '').trim();
    if (!answer) return res.status(400).json({ error: 'Write your answer before sending it.' });
    if (answer.length > 5000) return res.status(400).json({ error: 'That answer is too long. Keep it under 5,000 characters.' });

    const priorTurns = normalizeTranscript(body.transcript);
    if (priorTurns.length !== questionNumber - 1) {
      return res.status(400).json({ error: 'The interview state is out of sync. Restart the interview and try again.' });
    }
    if (!ensureConfigured(res)) return;

    const profile = normalizeProfile(body.profile);
    const isLast = questionNumber === setup.questionCount;
    const query = `${setup.role} ${setup.company} ${setup.interviewType} interview ${question.focus} answer feedback`.slice(0, 400);
    const retrieval = await getLibraryContext(query, req.user.id);

    const answerPrompt = buildInterviewAnswerPrompt({
      setup, profile, priorTurns, question, answer, questionNumber, contextBlocks: retrieval.contextBlocks
    });
    const answerRaw = await createJsonCompletion(
      [{ role: 'system', content: answerPrompt.system }, { role: 'user', content: answerPrompt.user }],
      { temperature: 0.3, maxTokens: 2200 }
    );
    const { evaluation, nextQuestion } = normalizeAnswerResult(answerRaw, { isLast });

    if (!isLast) {
      res.json({ evaluation, nextQuestion, complete: false, model: CHAT_MODEL });
      return;
    }

    const turns = [...priorTurns, { question, answer, evaluation }];
    const computed = computeInterviewReport(turns);
    const reportPrompt = buildInterviewReportPrompt({ setup, profile, turns, computed, contextBlocks: retrieval.contextBlocks });
    const reportRaw = await createJsonCompletion(
      [{ role: 'system', content: reportPrompt.system }, { role: 'user', content: reportPrompt.user }],
      { temperature: 0.3, maxTokens: 2500 }
    );
    const report = normalizeInterviewReport(reportRaw, computed);
    const initialEmail = { sent: false, to: req.user.email, at: null, error: null };
    const record = await saveInterviewReport({
      userId: req.user.id,
      setup,
      report,
      turns,
      email: initialEmail
    });
    const emailStatus = await sendReportForRecord(record, req.user);
    res.json({
      evaluation,
      nextQuestion: null,
      complete: true,
      report,
      reportId: record.id,
      email: emailStatus,
      model: CHAT_MODEL
    });
  } catch (error) {
    next(error);
  }
});

app.post('/api/interview/report/:id/email', async (req, res, next) => {
  try {
    const record = getInterviewReport(req.params.id);
    if (!record || record.userId !== req.user.id) {
      return res.status(404).json({ code: 'NOT_FOUND', error: 'That interview report was not found.' });
    }
    if (!getEmailConfig().configured) {
      return res.status(503).json({ code: 'EMAIL_NOT_CONFIGURED', error: reportEmailUnavailableMessage() });
    }
    const last = reportEmailCooldowns.get(record.id);
    if (last && Date.now() - last < 20_000) {
      return res.status(429).json({ code: 'RATE_LIMIT', error: 'The report was just sent. Wait a few seconds before sending it again.' });
    }
    reportEmailCooldowns.set(record.id, Date.now());
    const emailStatus = await sendReportForRecord(record, req.user);
    if (!emailStatus.sent) {
      return res.status(502).json({ code: 'EMAIL_ERROR', error: emailStatus.error || 'Could not send the email. Try again.' });
    }
    res.json({ email: emailStatus });
  } catch (error) {
    next(error);
  }
});

/* ---------- Resume review ---------- */

app.post('/api/resume/review', upload.single('resume'), async (req, res, next) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const meta = normalizeResumeRequest(body);
    if (meta.error) return res.status(400).json({ error: meta.error });

    let rawProfile = {};
    if (typeof body.profile === 'string') {
      try { rawProfile = JSON.parse(body.profile); } catch { rawProfile = {}; }
    } else if (body.profile && typeof body.profile === 'object') {
      rawProfile = body.profile;
    }
    const profile = normalizeProfile(rawProfile);
    if (!ensureConfigured(res)) return;

    let resumeText = '';
    if (req.file) {
      const extracted = await extractUploadedText(req.file);
      if (extracted === null) {
        return res.status(400).json({ error: 'Could not read text from that PDF. It may be scanned or broken. Try a text-based PDF or paste the text instead.' });
      }
      resumeText = extracted;
    } else {
      resumeText = cleanExtractedText(body.resumeText || '');
    }

    if (resumeText.length < 100) {
      return res.status(400).json({ error: 'Add a resume with at least a few lines of readable text. Scanned PDFs and images are not supported; paste the text instead.' });
    }
    if (resumeText.length > MAX_RESUME_CHARS) {
      return res.status(400).json({ error: `That resume is too long. The limit is ${MAX_RESUME_CHARS.toLocaleString()} characters.` });
    }

    const { role, company, jobDescription } = meta;
    const query = `${role} ${company} resume ATS keywords action verbs results ${jobDescription.slice(0, 300)}`.slice(0, 450);
    const retrieval = await getLibraryContext(query, req.user.id);
    const prompt = buildResumePrompt({ role, company, jobDescription, resumeText, profile, contextBlocks: retrieval.contextBlocks });
    const raw = await createJsonCompletion(
      [{ role: 'system', content: prompt.system }, { role: 'user', content: prompt.user }],
      { temperature: 0.25, maxTokens: 3200 }
    );
    const review = normalizeResumeReview(raw, { role, company, hasJobDescription: Boolean(jobDescription) });
    res.json({ review, model: CHAT_MODEL });
  } catch (error) {
    next(error);
  }
});

const PUBLIC_DIR = path.join(__dirname, 'public');

app.get(['/login', '/signup', '/forgot-password'], (req, res) => {
  if (req.user) return res.redirect('/');
  res.sendFile('auth.html', { root: PUBLIC_DIR });
});

app.get(['/', '/index.html'], (req, res) => {
  if (!req.user) return res.redirect('/login');
  res.sendFile('index.html', { root: PUBLIC_DIR });
});

app.get(['/smart-interview', '/smart-interview.html'], (req, res) => {
  if (!req.user) return res.redirect('/login');
  res.sendFile('smart-interview.html', { root: PUBLIC_DIR });
});

app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

app.use((req, res, next) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'API route not found.' });
  next();
});

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  let status = Number(error.status) || 500;
  let message = error.message || 'Something went wrong. Try again.';
  let code = error.code || 'ERROR';

  if (error instanceof multer.MulterError) {
    status = 400;
    code = 'UPLOAD_ERROR';
    message = error.code === 'LIMIT_FILE_SIZE'
      ? 'That file is too large. The limit is 8 MB.'
      : 'The upload did not work. Choose one PDF, TXT, or MD file up to 8 MB.';
  } else if (error instanceof AiError) {
    code = status === 503 ? 'NOT_CONFIGURED' : status === 429 ? 'RATE_LIMIT' : 'AI_ERROR';
  } else if (error instanceof EmailError) {
    code = error.status === 503 ? 'EMAIL_NOT_CONFIGURED' : error.status === 429 ? 'EMAIL_BUSY' : 'EMAIL_ERROR';
  } else if (status >= 500) {
    code = 'SERVER_ERROR';
    message = 'Something went wrong on the server. Try again.';
  }

  if (status >= 500) console.error('[error]', error.message);
  if (req.path.startsWith('/api/')) {
    res.status(status).json({ error: message, code });
  } else {
    res.status(status).type('text/plain').send(message);
  }
});

try {
  await initStore();
  await initAuthStore();
  await initReportStore();
  const server = app.listen(PORT, HOST, () => {
    console.log(`CareerCompass is running at http://${HOST}:${PORT}`);
    const info = getConfigInfo();
    if (info.configured) {
      console.log(`AI provider: ${info.providerLabel} | model: ${CHAT_MODEL} (key found)`);
    } else {
      console.log(`AI provider: ${info.providerLabel} | not connected. Add a real ${info.keyName} to .env, then restart.`);
    }
    const oauth = getOAuthConfig();
    console.log(`Sign-in: Google ${oauth.google ? 'on' : 'off'} | GitHub ${oauth.github ? 'on' : 'off'}`);
    const email = getEmailConfig();
    if (email.configured) {
      console.log('Email: Resend configured');
    } else if (email.devMode) {
      console.log('Email: not configured. Local test mode shows email codes on screen. Add RESEND_API_KEY for real email.');
    } else {
      console.log('Email: not configured. Add RESEND_API_KEY to send codes and interview reports.');
    }
  });
  server.on('error', (error) => {
    if (error.code === 'EADDRINUSE') {
      console.error(`Port ${PORT} is already in use. Stop the other server or set PORT in .env.`);
    } else {
      console.error(`Server error: ${error.message}`);
    }
    process.exitCode = 1;
  });
} catch (error) {
  console.error(`Could not start CareerCompass: ${error.message}`);
  process.exitCode = 1;
}
