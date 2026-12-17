// Completed interview reports. Stored so the owner can receive or re-send the
// full review by email. Data is kept in data/reports.json.

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import './env.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = process.env.CAREERCOMPASS_DATA_DIR
  ? path.resolve(process.env.CAREERCOMPASS_DATA_DIR)
  : path.join(ROOT_DIR, 'data');
const REPORTS_FILE = path.join(DATA_DIR, 'reports.json');
const MAX_REPORTS = 300;
const MAX_AGE_MS = 120 * 24 * 60 * 60 * 1000;

let db = { version: 1, reports: [] };
let saveChain = Promise.resolve();

async function persist() {
  const snapshot = JSON.stringify(db, null, 2);
  saveChain = saveChain
    .catch(() => {})
    .then(async () => {
      await fs.mkdir(DATA_DIR, { recursive: true });
      const tempFile = `${REPORTS_FILE}.${process.pid}.tmp`;
      await fs.writeFile(tempFile, snapshot, 'utf8');
      await fs.rename(tempFile, REPORTS_FILE);
    });
  return saveChain;
}

function prune() {
  const cutoff = Date.now() - MAX_AGE_MS;
  db.reports = db.reports.filter((report) => Date.parse(report.createdAt) > cutoff).slice(-MAX_REPORTS);
}

export async function initReportStore() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  try {
    const raw = await fs.readFile(REPORTS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    db = { version: 1, reports: Array.isArray(parsed?.reports) ? parsed.reports : [] };
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn(`[reports] Could not read data/reports.json (${error.message}). Starting fresh.`);
    db = { version: 1, reports: [] };
  }
  prune();
  await persist();
}

export async function saveInterviewReport({ userId, setup, report, turns, email }) {
  const record = {
    id: crypto.randomUUID(),
    userId,
    createdAt: new Date().toISOString(),
    setup,
    report,
    turns,
    email: email || { sent: false, to: '', at: null, error: null }
  };
  db.reports.push(record);
  prune();
  await persist();
  return record;
}

export function getInterviewReport(id) {
  return db.reports.find((report) => report.id === id) || null;
}

export async function updateInterviewReportEmail(id, email) {
  const record = db.reports.find((report) => report.id === id);
  if (!record) return null;
  record.email = email;
  await persist();
  return record;
}
