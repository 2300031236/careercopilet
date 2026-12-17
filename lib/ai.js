import dotenv from 'dotenv';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const ENV_PATH = path.join(ROOT_DIR, '.env');

// Built-in presets. Both services expose an OpenAI-compatible API, so the rest
// of the app does not need to know which one is active.
const PROVIDER_PRESETS = {
  gemini: {
    label: 'Google Gemini',
    keyName: 'GEMINI_API_KEY',
    keyCandidates: ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'OPENAI_API_KEY'],
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    chatModel: 'gemini-3.5-flash-lite',
    embeddingModel: 'gemini-embedding-001'
  },
  openai: {
    label: 'OpenAI',
    keyName: 'OPENAI_API_KEY',
    keyCandidates: ['OPENAI_API_KEY'],
    baseUrl: 'https://api.openai.com/v1',
    chatModel: 'gpt-4o-mini',
    embeddingModel: 'text-embedding-3-small'
  }
};

// Missing settings come from .env. A real key already set in the environment
// wins; a placeholder key in the environment yields to a real key in .env.
dotenv.config({ path: ENV_PATH, override: false, quiet: true });

const requestedProvider = String(process.env.AI_PROVIDER || 'gemini').trim().toLowerCase();
const PROVIDER = Object.prototype.hasOwnProperty.call(PROVIDER_PRESETS, requestedProvider) ? requestedProvider : 'openai';
const PRESET = PROVIDER_PRESETS[PROVIDER];

let fileEnv = {};
try {
  fileEnv = dotenv.parse(fs.readFileSync(ENV_PATH));
} catch {
  // No .env file. The setup banner in the app will explain what is missing.
}

for (const name of PRESET.keyCandidates) {
  if (!isKeyUsable(process.env[name]) && isKeyUsable(fileEnv[name])) {
    process.env[name] = fileEnv[name];
  }
}

const API_KEY = PRESET.keyCandidates
  .map((name) => String(process.env[name] || '').trim())
  .find((value) => isKeyUsable(value)) || '';
const BASE_URL = (process.env.OPENAI_BASE_URL || PRESET.baseUrl).replace(/\/+$/, '');
export const CHAT_MODEL = (process.env.OPENAI_MODEL || PRESET.chatModel).trim();
export const EMBEDDING_MODEL = process.env.OPENAI_EMBEDDING_MODEL === undefined
  ? PRESET.embeddingModel
  : String(process.env.OPENAI_EMBEDDING_MODEL).trim();

export function isKeyUsable(key = '') {
  const value = String(key || '').trim();
  if (value.length < 20) return false;
  if (/^(your[_-]?|replace|changeme|placeholder|example|api[_-]?key)/i.test(value)) return false;
  if (/your[_-]?api[_-]?key/i.test(value)) return false;
  return true;
}

export function isConfigured() {
  return isKeyUsable(API_KEY);
}

export function getConfigInfo() {
  return {
    configured: isConfigured(),
    provider: PROVIDER,
    providerLabel: PRESET.label,
    keyName: PRESET.keyName,
    chatModel: CHAT_MODEL,
    embeddingModel: EMBEDDING_MODEL,
    embeddingsEnabled: Boolean(EMBEDDING_MODEL),
    customBaseUrl: BASE_URL !== PRESET.baseUrl
  };
}

export class AiError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.name = 'AiError';
    this.status = status;
  }
}

const KEY_HELP = `Check ${PRESET.keyName} in .env, then restart the server.`;

async function request(pathname, body) {
  if (!isConfigured()) {
    throw new AiError(`The AI service is not configured. Add a real ${PRESET.keyName} to .env and restart the server.`, 503);
  }

  const payload = JSON.stringify(body);
  let response = null;

  // Briefly unavailable upstream services (502/503/504) are common on free
  // tiers. Retry once before showing an error to the student.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      response = await fetch(`${BASE_URL}${pathname}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${API_KEY}`,
          'Content-Type': 'application/json'
        },
        body: payload,
        signal: AbortSignal.timeout(90_000)
      });
    } catch (error) {
      const reason = error?.name === 'TimeoutError' ? 'The AI service took too long to respond.' : 'The AI service could not be reached. Check your internet connection.';
      throw new AiError(reason, 502);
    }

    if ([502, 503, 504].includes(response.status) && attempt === 0) {
      await new Promise((resolve) => setTimeout(resolve, 900));
      continue;
    }
    break;
  }

  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = data?.error?.message || data?.message || '';
    if (response.status === 401 || response.status === 403) {
      throw new AiError(`The AI service rejected the API key. ${KEY_HELP}`, 502);
    }
    if (response.status === 429) {
      throw new AiError('The AI service is busy or the account limit was reached. Wait a moment and try again.', 429);
    }
    if (response.status === 404) {
      throw new AiError(`The AI model or endpoint was not found. Check OPENAI_MODEL and OPENAI_BASE_URL.${detail ? ` (${detail.slice(0, 160)})` : ''}`, 502);
    }
    if ([502, 503, 504].includes(response.status)) {
      throw new AiError('The AI service is temporarily unavailable. Wait a moment and try again.', 502);
    }
    throw new AiError(`The AI service returned an error (${response.status}).${detail ? ` ${detail.slice(0, 200)}` : ''}`, 502);
  }
  return data;
}

export async function embedTexts(texts) {
  if (!texts.length) return [];
  if (!EMBEDDING_MODEL) throw new AiError('Embedding search is turned off for this provider.', 400);
  const output = [];
  const batchSize = 48;
  for (let start = 0; start < texts.length; start += batchSize) {
    const batch = texts.slice(start, start + batchSize).map((text) => String(text).slice(0, 6000));
    const data = await request('/embeddings', { model: EMBEDDING_MODEL, input: batch });
    const rows = [...(data?.data || [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    if (rows.length !== batch.length) {
      throw new AiError('The embeddings response was incomplete.', 502);
    }
    for (const row of rows) {
      if (!Array.isArray(row.embedding)) throw new AiError('The embeddings response was not valid.', 502);
      output.push(row.embedding);
    }
  }
  return output;
}

export async function createChatCompletion(messages, { temperature = 0.4, maxTokens = 1300 } = {}) {
  const payload = {
    model: CHAT_MODEL,
    messages,
    temperature,
    max_tokens: maxTokens
  };

  // Gemini 3 Flash decides how much to "think" before answering. A low setting
  // keeps answers fast and leaves room in max_tokens for the actual reply.
  if (PROVIDER === 'gemini') {
    payload.reasoning_effort = 'low';
    payload.max_tokens = Math.max(maxTokens, 2048);
  }

  const data = await request('/chat/completions', payload);
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) {
    throw new AiError('The AI service returned an empty answer. Try again.', 502);
  }
  return content.trim();
}

function parseJsonObject(text) {
  const cleaned = String(text || '').trim();
  const body = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  for (const candidate of [body, body.slice(body.indexOf('{'), body.lastIndexOf('}') + 1)]) {
    if (!candidate || !candidate.startsWith('{')) continue;
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {
      // Try the next candidate.
    }
  }
  return null;
}

// Ask the model for a strict JSON object. Used by interview practice and
// resume review, where the server needs structured fields to score reliably.
export async function createJsonCompletion(messages, { temperature = 0.3, maxTokens = 3000 } = {}) {
  const content = await createChatCompletion(messages, { temperature, maxTokens });
  const parsed = parseJsonObject(content);
  if (!parsed) {
    throw new AiError('The AI returned a response that could not be read. Please try again.', 502);
  }
  return parsed;
}
