import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { STARTER_DOCS } from '../seed-docs.js';
import { chunkText } from './rag.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = process.env.CAREERCOMPASS_DATA_DIR
  ? path.resolve(process.env.CAREERCOMPASS_DATA_DIR)
  : path.join(ROOT_DIR, 'data');
const DB_FILE = path.join(DATA_DIR, 'kb.json');

let db = { version: 1, docs: [] };
let saveChain = Promise.resolve();

async function persist() {
  const snapshot = JSON.stringify(db, null, 2);
  saveChain = saveChain
    .catch(() => {})
    .then(async () => {
      await fs.mkdir(DATA_DIR, { recursive: true });
      const tempFile = `${DB_FILE}.${process.pid}.tmp`;
      await fs.writeFile(tempFile, snapshot, 'utf8');
      await fs.rename(tempFile, DB_FILE);
    });
  return saveChain;
}

function makeDoc({ title, sourceType, content, starterKey = null, filename = null, order = 0, ownerId = null }) {
  const now = new Date().toISOString();
  const chunks = chunkText(content).map((text) => ({
    id: crypto.randomUUID(),
    text,
    embedding: null
  }));
  return {
    id: crypto.randomUUID(),
    title: String(title || 'Untitled source').trim().slice(0, 160),
    sourceType,
    starterKey,
    filename: filename ? String(filename).slice(0, 200) : null,
    order,
    ownerId: ownerId || null,
    hiddenForUserIds: [],
    createdAt: now,
    updatedAt: now,
    chunks
  };
}

// Starter guides (ownerId = null) are shared by all accounts. Uploaded or
// pasted sources belong to one account. Hiding a starter guide is per account.
function visibleDocs(userId = null) {
  return db.docs.filter((doc) => {
    if (doc.ownerId) return Boolean(userId) && doc.ownerId === userId;
    return !(userId && Array.isArray(doc.hiddenForUserIds) && doc.hiddenForUserIds.includes(userId));
  });
}

export async function initStore() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  try {
    const raw = await fs.readFile(DB_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.docs)) throw new Error('Unexpected knowledge base format.');
    db = parsed;
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.warn(`[store] Could not read data/kb.json (${error.message}). Starting with starter guides.`);
    }
    db = { version: 1, docs: STARTER_DOCS.slice().sort((a, b) => a.order - b.order).map((doc) => makeDoc({ ...doc, sourceType: 'starter', starterKey: doc.key })) };
    await persist();
  }
}

export function listDocs({ includeChunks = false, userId = null, includeAll = false } = {}) {
  const docs = (includeAll ? db.docs : visibleDocs(userId)).map((doc) => {
    const base = {
      id: doc.id,
      title: doc.title,
      sourceType: doc.sourceType,
      filename: doc.filename,
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
      chunkCount: doc.chunks.length,
      embedded: doc.chunks.length > 0 && doc.chunks.every((chunk) => Array.isArray(chunk.embedding)),
      preview: (doc.chunks[0]?.text || '').replace(/\s+/g, ' ').slice(0, 160)
    };
    return includeChunks ? { ...base, chunks: doc.chunks } : base;
  });
  return docs.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
}

export function getStats(userId = null) {
  const visible = visibleDocs(userId);
  const chunkCount = visible.reduce((sum, doc) => sum + doc.chunks.length, 0);
  const embeddedChunks = visible.reduce(
    (sum, doc) => sum + doc.chunks.filter((chunk) => Array.isArray(chunk.embedding) && chunk.embedding.length > 0).length,
    0
  );
  return { documentCount: visible.length, chunkCount, embeddedChunks };
}

export async function addDocument({ title, content, sourceType = 'note', filename = null, ownerId = null }) {
  const doc = makeDoc({ title, content, sourceType, filename, ownerId });
  if (!doc.chunks.length) {
    throw Object.assign(new Error('The source has too little text to use. Add at least a few sentences.'), { status: 400 });
  }
  db.docs.unshift(doc);
  await persist();
  return doc;
}

export async function removeDocument(id, userId = null) {
  const index = db.docs.findIndex((doc) => doc.id === id);
  if (index === -1) return false;
  const doc = db.docs[index];
  if (doc.ownerId) {
    if (!userId || doc.ownerId !== userId) return false;
    db.docs.splice(index, 1);
  } else {
    if (!userId) return false;
    doc.hiddenForUserIds = Array.isArray(doc.hiddenForUserIds) ? doc.hiddenForUserIds : [];
    if (!doc.hiddenForUserIds.includes(userId)) doc.hiddenForUserIds.push(userId);
  }
  await persist();
  return true;
}

export async function seedMissingDocs(userId = null) {
  const existingByKey = new Map(db.docs.filter((doc) => doc.starterKey).map((doc) => [doc.starterKey, doc]));
  let added = 0;
  let changed = false;
  for (const starter of STARTER_DOCS.slice().sort((a, b) => a.order - b.order)) {
    const existing = existingByKey.get(starter.key);
    if (!existing) {
      const doc = makeDoc({ ...starter, sourceType: 'starter', starterKey: starter.key });
      db.docs.push(doc);
      existingByKey.set(starter.key, doc);
      added += 1;
      changed = true;
      continue;
    }
    if (userId && Array.isArray(existing.hiddenForUserIds) && existing.hiddenForUserIds.includes(userId)) {
      existing.hiddenForUserIds = existing.hiddenForUserIds.filter((id) => id !== userId);
      added += 1;
      changed = true;
    }
  }
  if (changed) await persist();
  return added;
}

/**
 * Create embeddings for chunks that do not have one yet. Returns the number
 * of newly embedded chunks.
 */
export async function embedPendingChunks(embedFn) {
  const pending = [];
  for (const doc of db.docs) {
    for (const chunk of doc.chunks) {
      if (!Array.isArray(chunk.embedding) || chunk.embedding.length === 0) {
        pending.push(chunk);
      }
    }
  }
  if (!pending.length) return 0;

  const vectors = await embedFn(pending.map((chunk) => chunk.text));
  if (vectors.length !== pending.length) throw new Error('Embedding count mismatch.');
  pending.forEach((chunk, index) => {
    chunk.embedding = vectors[index];
  });
  await persist();
  return pending.length;
}
