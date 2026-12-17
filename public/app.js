// CareerCompass browser app. All model calls go through the local server so the
// API key never reaches the browser.

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const STORAGE_KEYS = {
  profile: 'careercompass_profile_v1',
  messages: 'careercompass_messages_v1',
  mode: 'careercompass_mode_v1',
  interview: 'careercompass_interview_v1',
  resume: 'careercompass_resume_v1',
  lastUser: 'careercompass_last_user'
};

const PROFILE_FIELDS = {
  name: 'profileName',
  field: 'profileField',
  year: 'profileYear',
  targetRole: 'profileTargetRole',
  interests: 'profileInterests'
};

const ALLOWED_FILE_EXTENSIONS = ['pdf', 'txt', 'md', 'markdown'];
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_NOTE_CHARS = 120000;
const MAX_RESUME_CHARS = 50000;
const MAX_MESSAGES_STORED = 30;

const MODE_META = {
  chat: { title: 'Career guide', sub: 'Grounded in your library' },
  interview: { title: 'Interview coach', sub: 'Adaptive practice with scoring' },
  resume: { title: 'Resume review', sub: 'Estimated ATS match and fixes' }
};
const INTERVIEW_TYPE_LABELS = {
  mixed: 'Mixed interview',
  behavioral: 'Behavioral',
  technical: 'Technical / role skills',
  case: 'Case / problem-solving'
};
const LEVEL_LABELS = { internship: 'Internship', entry: 'Entry-level', experienced: 'Experienced' };

const state = {
  status: { configured: false, provider: '', keyName: 'GEMINI_API_KEY', chatModel: '', embeddingModel: '', documentCount: 0 },
  documents: [],
  docsLoaded: false,
  mode: 'chat',
  messages: [],
  busy: false,
  profile: { name: '', field: '', year: '', targetRole: '', interests: '' },
  activeTab: 'file',
  selectedFile: null,
  savingSource: false,
  interview: null,
  interviewBusy: false,
  interviewDraft: '',
  interviewError: '',
  interviewVoiceMode: false,
  voiceSupported: (typeof window !== 'undefined') && ('SpeechRecognition' in window || 'webkitSpeechRecognition' in window),
  voiceListening: false,
  voiceSpeaking: false,
  voiceStatus: '',
  lastSpokenQuestion: '',
  voiceRecognition: null,
  voiceSubmitOnEnd: false,
  resume: null,
  resumeBusy: false,
  resumeTab: 'file',
  resumeFile: null,
  user: null,
  reportEmailBusy: false
};

const els = {
  body: document.body,
  accountStrip: $('#accountStrip'),
  accountAvatar: $('#accountAvatar'),
  accountName: $('#accountName'),
  accountEmail: $('#accountEmail'),
  logoutBtn: $('#logoutBtn'),
  menuBtn: $('#menuBtn'),
  sidebarCloseBtn: $('#sidebarCloseBtn'),
  libraryBtn: $('#libraryBtn'),
  closeLibraryBtn: $('#closeLibraryBtn'),
  scrim: $('#scrim'),
  newChatBtn: $('#newChatBtn'),
  topbarTitle: $('#topbarTitle'),
  statusDot: $('#statusDot'),
  topbarSub: $('#topbarSub'),
  modeTabs: $$('.mode-tab'),
  setupBanner: $('#setupBanner'),
  setupKeyName: $('#setupKeyName'),
  recheckBtn: $('#recheckBtn'),
  chatScroll: $('#chatScroll'),
  composerWrap: $('#composerWrap'),
  emptyState: $('#emptyState'),
  messages: $('#messages'),
  starters: $('#starters'),
  composer: $('#composer'),
  promptInput: $('#promptInput'),
  sendBtn: $('#sendBtn'),
  groundingHint: $('#groundingHint'),
  sidebarDocCount: $('#sidebarDocCount'),
  sidebarAddBtn: $('#sidebarAddBtn'),
  addSourceBtn: $('#addSourceBtn'),
  docList: $('#docList'),
  docCountBadge: $('#docCountBadge'),
  profileForm: $('#profileForm'),
  autosaveText: $('#autosaveText'),
  sourceModal: $('#sourceModal'),
  closeSourceModalBtn: $('#closeSourceModalBtn'),
  cancelSourceModalBtn: $('#cancelSourceModalBtn'),
  modalHint: $('#modalHint'),
  sourceForm: $('#sourceForm'),
  panelFile: $('#panel-file'),
  panelText: $('#panel-text'),
  dropzone: $('#dropzone'),
  fileInput: $('#fileInput'),
  fileLabel: $('#fileLabel'),
  fileHint: $('#fileHint'),
  uploadTitle: $('#uploadTitle'),
  noteTitle: $('#noteTitle'),
  noteContent: $('#noteContent'),
  sourceError: $('#sourceError'),
  saveSourceBtn: $('#saveSourceBtn'),
  citeModal: $('#citeModal'),
  closeCiteModalBtn: $('#closeCiteModalBtn'),
  citeLabel: $('#citeLabel'),
  citeTitle: $('#citeTitle'),
  citeSnippet: $('#citeSnippet'),
  interviewView: $('#interviewView'),
  interviewSetup: $('#interviewSetup'),
  interviewForm: $('#interviewForm'),
  interviewRole: $('#interviewRole'),
  interviewCompany: $('#interviewCompany'),
  interviewType: $('#interviewType'),
  interviewLevel: $('#interviewLevel'),
  interviewCount: $('#interviewCount'),
  interviewAnswerMode: $('#interviewAnswerMode'),
  interviewError: $('#interviewError'),
  interviewStartBtn: $('#interviewStartBtn'),
  interviewStage: $('#interviewStage'),
  resumeView: $('#resumeView'),
  resumeSetup: $('#resumeSetup'),
  resumeForm: $('#resumeForm'),
  resumeRole: $('#resumeRole'),
  resumeCompany: $('#resumeCompany'),
  resumeJobDescription: $('#resumeJobDescription'),
  resumeFile: $('#resumeFile'),
  resumeDropzone: $('#resumeDropzone'),
  resumeFileLabel: $('#resumeFileLabel'),
  resumeFileHint: $('#resumeFileHint'),
  resumePaste: $('#resumePaste'),
  resumePanelFile: $('#resumePanelFile'),
  resumePanelText: $('#resumePanelText'),
  resumeError: $('#resumeError'),
  resumeSubmitBtn: $('#resumeSubmitBtn'),
  resumeResult: $('#resumeResult'),
  toast: $('#toast')
};

let toastTimer = null;
let profileSaveTimer = null;

/* ---------- Small helpers ---------- */

function makeId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `m-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[char]));
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatScore(value, decimals = 1) {
  const number = Number(value);
  if (!Number.isFinite(number)) return '–';
  const factor = 10 ** decimals;
  return String(Math.round(number * factor) / factor);
}

function clampPercent(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.min(100, Math.max(0, number));
}

function scoreTone(score) {
  const value = clampPercent(score);
  if (value >= 80) return 'high';
  if (value >= 60) return 'mid';
  return 'low';
}

function safeStrings(value, limit = 8) {
  const list = Array.isArray(value) ? value : [];
  return list.map((item) => String(item ?? '').trim()).filter(Boolean).slice(0, limit);
}

function friendlyError(error, fallback) {
  if (error instanceof TypeError) return 'Could not reach the server. Make sure the app is still running, then try again.';
  return error?.message || fallback;
}

function setButtonBusy(button, busy, label = 'Working…') {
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

function showToast(message, tone = '') {
  window.clearTimeout(toastTimer);
  els.toast.textContent = message;
  els.toast.className = `toast${tone === 'warn' ? ' warn' : ''}`;
  els.toast.hidden = false;
  toastTimer = window.setTimeout(() => { els.toast.hidden = true; }, 4200);
}

function redirectToLogin() {
  if (!window.location.pathname.startsWith('/login')) window.location.assign('/login');
}

async function api(url, options = {}) {
  const { authRedirect = true, ...fetchOptions } = options;
  let response;
  try {
    response = await fetch(url, fetchOptions);
  } catch {
    throw new TypeError('network');
  }
  let data = null;
  try { data = await response.json(); } catch { /* non-JSON error */ }
  if (!response.ok) {
    if (response.status === 401 && authRedirect) redirectToLogin();
    const error = new Error(data?.error || `Request failed (${response.status}).`);
    error.code = data?.code || '';
    error.status = response.status;
    throw error;
  }
  return data;
}

/* ---------- Account ---------- */

function clearLocalCareerData() {
  try {
    for (const key of Object.values(STORAGE_KEYS)) localStorage.removeItem(key);
  } catch { /* storage may be disabled */ }
}

function syncAccountStorage(user) {
  try {
    const lastUserId = localStorage.getItem(STORAGE_KEYS.lastUser) || '';
    if (lastUserId !== user.id) {
      for (const [name, key] of Object.entries(STORAGE_KEYS)) {
        if (name !== 'lastUser') localStorage.removeItem(key);
      }
      localStorage.setItem(STORAGE_KEYS.lastUser, user.id);
    }
  } catch { /* storage may be disabled */ }
}

function renderAccount() {
  const user = state.user;
  if (!els.accountStrip) return;
  els.accountStrip.hidden = !user;
  if (!user) return;
  const name = String(user.name || '').trim() || String(user.email || '').split('@')[0] || 'Your account';
  const email = String(user.email || '');
  els.accountName.textContent = name;
  els.accountEmail.textContent = email;
  els.accountName.title = name;
  els.accountEmail.title = email;
  const initial = (name.charAt(0) || email.charAt(0) || '?').toUpperCase();
  if (user.avatarUrl) {
    els.accountAvatar.innerHTML = `<img src="${escapeHtml(String(user.avatarUrl))}" alt="">`;
  } else {
    els.accountAvatar.textContent = initial;
  }
}

async function initAccount() {
  try {
    const data = await api('/api/auth/me', { authRedirect: false });
    if (!data?.user) {
      window.location.assign('/login');
      return false;
    }
    state.user = data.user;
    syncAccountStorage(state.user);
    renderAccount();
    return true;
  } catch (error) {
    if (error.status === 401) {
      window.location.assign('/login');
      return false;
    }
    renderAccount();
    return true;
  }
}

async function logout() {
  if (!els.logoutBtn || els.logoutBtn.disabled) return;
  els.logoutBtn.disabled = true;
  try {
    await api('/api/auth/logout', { method: 'POST' });
    clearLocalCareerData();
    window.location.assign('/login');
  } catch (error) {
    els.logoutBtn.disabled = false;
    showToast(error.message || 'Could not sign out. Try again.', 'warn');
  }
}

/* ---------- Status and library ---------- */

function keyName() {
  return state.status.keyName || 'GEMINI_API_KEY';
}

function renderStatus() {
  const configured = Boolean(state.status.configured);
  els.setupBanner.hidden = configured;
  if (els.setupKeyName) els.setupKeyName.textContent = keyName();
  els.statusDot.classList.toggle('online', configured);

  const count = state.docsLoaded ? state.documents.length : Number(state.status.documentCount || 0);
  const label = count === 1 ? 'source' : 'sources';
  els.sidebarDocCount.textContent = `${count} ${label}`;

  if (configured) {
    els.groundingHint.textContent = count
      ? `Searching ${count} ${label} · ${state.status.chatModel || 'AI model'}`
      : `No library sources yet · ${state.status.chatModel || 'AI model'}`;
  } else {
    els.groundingHint.textContent = `${count} ${label} in library · AI model not connected`;
  }
}

async function loadStatus({ showErrors = false } = {}) {
  try {
    const data = await api('/api/status');
    state.status = { ...state.status, ...data };
    renderStatus();
    return data;
  } catch {
    if (showErrors) showToast('Could not reach the server. Make sure the app is still running.', 'warn');
    renderStatus();
    return null;
  }
}

async function loadDocuments() {
  try {
    const data = await api('/api/documents');
    state.documents = Array.isArray(data.documents) ? data.documents : [];
    state.docsLoaded = true;
    renderDocs();
    renderStatus();
  } catch {
    els.docList.innerHTML = '<div class="doc-empty">Could not load your library. <button class="btn btn-dark small" id="retryDocsBtn" type="button">Try again</button></div>';
  }
}

function docTypeLabel(doc) {
  if (doc.sourceType === 'starter') return 'Starter guide';
  if (doc.sourceType === 'pdf') return 'PDF';
  if (doc.sourceType === 'note') return 'Pasted text';
  return 'File';
}

function renderDocs() {
  const count = state.documents.length;
  els.docCountBadge.textContent = String(count);

  if (!count) {
    els.docList.innerHTML = '<div class="doc-empty"><p>No sources yet. Add a note, a PDF, or a pasted guide to ground your answers.</p><button class="btn btn-dark small" id="restoreBtn" type="button">Restore starter guides</button></div>';
    return;
  }

  els.docList.innerHTML = state.documents.map((doc) => {
    const title = escapeHtml(doc.title);
    const type = ['starter', 'pdf', 'note', 'file'].includes(doc.sourceType) ? doc.sourceType : 'file';
    const icon = type === 'starter' ? 'i-book' : 'i-file';
    const passages = Number(doc.chunkCount || 0);
    const passageLabel = passages === 1 ? 'passage' : 'passages';
    return `<article class="doc-card" data-type="${type}" data-doc-id="${escapeHtml(doc.id)}">
      <span class="doc-icon"><svg class="icon"><use href="#${icon}"/></svg></span>
      <div class="doc-info">
        <div class="doc-title" title="${title}">${title}</div>
        <div class="doc-meta"><span class="mode-dot" title="Available for search"></span>${passages} ${passageLabel} · ${docTypeLabel(doc)}</div>
      </div>
      <button class="doc-delete" type="button" data-delete-doc="${escapeHtml(doc.id)}" aria-label="Remove ${title}" title="Remove source">
        <svg class="icon"><use href="#i-trash"/></svg>
      </button>
    </article>`;
  }).join('');
}

async function deleteDocument(id) {
  const doc = state.documents.find((item) => item.id === id);
  if (!doc) return;
  if (!window.confirm(`Remove “${doc.title}” from your library?`)) return;

  try {
    await api(`/api/documents/${encodeURIComponent(id)}`, { method: 'DELETE' });
    state.documents = state.documents.filter((item) => item.id !== id);
    renderDocs();
    renderStatus();
    showToast('Source removed from your library.');
  } catch (error) {
    showToast(error instanceof TypeError ? 'Could not reach the server. Make sure the app is still running.' : (error.message || 'Could not remove that source.'), 'warn');
  }
}

async function restoreStarterDocs(button) {
  const original = button.textContent;
  button.disabled = true;
  button.textContent = 'Adding starter guides…';
  try {
    const data = await api('/api/documents/seed', { method: 'POST' });
    state.documents = Array.isArray(data.documents) ? data.documents : state.documents;
    state.docsLoaded = true;
    renderDocs();
    renderStatus();
    showToast(data.added ? `${data.added} starter ${data.added === 1 ? 'guide' : 'guides'} added.` : 'Starter guides are already in your library.');
    if (data.warning) showToast(data.warning, 'warn');
  } catch (error) {
    button.disabled = false;
    button.textContent = original;
    showToast(error instanceof TypeError ? 'Could not reach the server. Make sure the app is still running.' : (error.message || 'Could not restore the starter guides.'), 'warn');
  }
}

/* ---------- Profile ---------- */

function readProfile() {
  const profile = {};
  for (const [key, id] of Object.entries(PROFILE_FIELDS)) {
    const el = document.getElementById(id);
    profile[key] = el ? el.value.trim() : '';
  }
  state.profile = profile;
  return profile;
}

function saveProfile() {
  readProfile();
  try { localStorage.setItem(STORAGE_KEYS.profile, JSON.stringify(state.profile)); } catch { /* storage may be disabled */ }
}

function loadProfileUI() {
  let stored = {};
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEYS.profile) || '{}');
    if (parsed && typeof parsed === 'object') stored = parsed;
  } catch { stored = {}; }

  for (const [key, id] of Object.entries(PROFILE_FIELDS)) {
    const el = document.getElementById(id);
    if (el && typeof stored[key] === 'string') el.value = stored[key];
  }
  readProfile();
}

function scheduleProfileSave() {
  els.autosaveText.textContent = 'Saving…';
  window.clearTimeout(profileSaveTimer);
  profileSaveTimer = window.setTimeout(() => {
    saveProfile();
    els.autosaveText.textContent = 'Saved on this device';
  }, 320);
}

/* ---------- Drawers ---------- */

function updateScrim() {
  const open = els.body.classList.contains('sidebar-open') || els.body.classList.contains('library-open');
  els.scrim.hidden = !open;
}

function openDrawer(name) {
  els.body.classList.remove('sidebar-open', 'library-open');
  els.body.classList.add(`${name}-open`);
  updateScrim();
}

function closeDrawers() {
  els.body.classList.remove('sidebar-open', 'library-open');
  updateScrim();
}

/* ---------- Markdown rendering (safe: text is escaped first) ---------- */

function citationHtml(number, sources) {
  const exists = sources.some((source) => Number(source.index) === number);
  if (!exists) return `[${number}]`;
  return `<button type="button" class="cite-ref" data-cite="${number}" aria-label="View source ${number}">${number}</button>`;
}

function inlineMd(text, sources) {
  const codeSpans = [];
  let value = String(text).replace(/`([^`]+)`/g, (match, code) => {
    codeSpans.push(`<code>${code}</code>`);
    return `\u0000${codeSpans.length - 1}\u0000`;
  });

  value = value.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  value = value.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  value = value.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  value = value.replace(/\[(\d{1,2}(?:\s*,\s*\d{1,2})+)\]/g, (match, list) => list
    .split(',')
    .map((part) => citationHtml(Number(part.trim()), sources))
    .join(' '));
  value = value.replace(/\[(\d{1,2})\]/g, (match, number) => citationHtml(Number(number), sources));
  value = value.replace(/\u0000(\d+)\u0000/g, (match, index) => codeSpans[Number(index)] ?? '');

  return value;
}

function renderMarkdown(raw, sources = []) {
  const lines = escapeHtml(String(raw || '')).replace(/\r\n/g, '\n').split('\n');
  let html = '';
  let paragraph = [];
  let listType = null;
  let inCode = false;
  let codeLines = [];

  const closeParagraph = () => {
    if (!paragraph.length) return;
    html += `<p>${paragraph.map((line) => inlineMd(line, sources)).join('<br>')}</p>`;
    paragraph = [];
  };
  const closeList = () => {
    if (!listType) return;
    html += `</${listType}>`;
    listType = null;
  };

  for (const line of lines) {
    const trimmed = line.trim();

    if (trimmed.startsWith('```')) {
      closeParagraph();
      closeList();
      if (inCode) {
        html += `<pre><code>${codeLines.join('\n')}</code></pre>`;
        codeLines = [];
        inCode = false;
      } else {
        inCode = true;
      }
      continue;
    }

    if (inCode) {
      codeLines.push(line);
      continue;
    }

    if (!trimmed) {
      closeParagraph();
      closeList();
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      closeParagraph();
      closeList();
      html += '<hr>';
      continue;
    }

    const heading = trimmed.match(/^(#{1,4})\s+(.*)$/);
    if (heading) {
      closeParagraph();
      closeList();
      const level = heading[1].length;
      const tag = level === 1 ? 'h2' : level === 2 ? 'h3' : 'h4';
      html += `<${tag}>${inlineMd(heading[2], sources)}</${tag}>`;
      continue;
    }

    const bullet = trimmed.match(/^[-*•]\s+(.*)$/);
    if (bullet) {
      closeParagraph();
      if (listType !== 'ul') {
        closeList();
        html += '<ul>';
        listType = 'ul';
      }
      html += `<li>${inlineMd(bullet[1], sources)}</li>`;
      continue;
    }

    const numbered = trimmed.match(/^\d+[.)]\s+(.*)$/);
    if (numbered) {
      closeParagraph();
      if (listType !== 'ol') {
        closeList();
        html += '<ol>';
        listType = 'ol';
      }
      html += `<li>${inlineMd(numbered[1], sources)}</li>`;
      continue;
    }

    const quote = trimmed.match(/^&gt;\s?(.*)$/);
    if (quote) {
      closeParagraph();
      closeList();
      html += `<blockquote>${inlineMd(quote[1], sources)}</blockquote>`;
      continue;
    }

    if (listType) closeList();
    paragraph.push(trimmed);
  }

  if (inCode) html += `<pre><code>${codeLines.join('\n')}</code></pre>`;
  closeParagraph();
  closeList();
  return html || '<p></p>';
}

/* ---------- Messages ---------- */

function loadStoredMessages() {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEYS.messages) || '[]');
    if (!Array.isArray(parsed)) return;
    state.messages = parsed
      .filter((message) => message && (message.role === 'user' || message.role === 'assistant') && typeof message.content === 'string')
      .slice(-MAX_MESSAGES_STORED)
      .map((message) => ({
        id: typeof message.id === 'string' && message.id ? message.id : makeId(),
        role: message.role,
        content: message.content,
        error: Boolean(message.error),
        sources: Array.isArray(message.sources)
          ? message.sources
              .filter((source) => source && typeof source.title === 'string')
              .map((source) => ({
                index: Number(source.index) || 0,
                title: source.title,
                snippet: String(source.snippet || ''),
                documentId: String(source.documentId || ''),
                score: Number(source.score) || 0
              }))
          : []
      }));
  } catch {
    state.messages = [];
  }
}

function persistMessages() {
  const slim = state.messages.slice(-MAX_MESSAGES_STORED).map((message) => ({
    id: message.id || makeId(),
    role: message.role,
    content: message.content,
    error: Boolean(message.error),
    sources: Array.isArray(message.sources) ? message.sources : [],
    model: message.model || ''
  }));
  try { localStorage.setItem(STORAGE_KEYS.messages, JSON.stringify(slim)); } catch { /* storage may be full or disabled */ }
}

function sourceRowHtml(sources) {
  const chips = sources.map((source) => {
    const number = Number(source.index);
    const title = escapeHtml(source.title);
    return `<button type="button" class="source-chip" data-cite="${number}" title="${title}">
      <span class="num">${number}</span><span class="title">${title}</span>
    </button>`;
  }).join('');
  return `<div class="sources"><span class="sources-label">From your library</span>${chips}</div>`;
}

function messageHtml(message) {
  if (message.role === 'user') {
    return `<div class="user-bubble">${escapeHtml(message.content)}</div>`;
  }
  const sources = Array.isArray(message.sources) ? message.sources : [];
  const content = message.error
    ? `<p>${escapeHtml(message.content)}</p>`
    : renderMarkdown(message.content, sources);
  return `<div class="assistant-head">
      <span class="assistant-avatar"><svg class="icon"><use href="#i-compass"/></svg></span>
      <span class="assistant-name">CareerCompass <span>${message.error ? 'Notice' : 'Guide'}</span></span>
    </div>
    <div class="assistant-content${message.error ? ' error-content' : ''}">${content}</div>
    ${!message.error && sources.length ? sourceRowHtml(sources) : ''}`;
}

function addMessageToDOM(message) {
  const node = document.createElement('div');
  node.className = `message ${message.role}`;
  node.dataset.msgId = message.id || makeId();
  node.innerHTML = messageHtml(message);
  els.messages.appendChild(node);
  return node;
}

function renderStoredMessages() {
  els.messages.innerHTML = '';
  for (const message of state.messages) addMessageToDOM(message);
}

function updateEmptyState() {
  els.emptyState.hidden = state.messages.length > 0;
}

function scrollToBottom(instant = false) {
  if (instant) {
    els.chatScroll.scrollTop = els.chatScroll.scrollHeight;
    return;
  }
  window.requestAnimationFrame(() => {
    els.chatScroll.scrollTo({ top: els.chatScroll.scrollHeight, behavior: 'smooth' });
  });
}

function showTyping(label) {
  removeTyping();
  const node = document.createElement('div');
  node.className = 'message assistant typing-wrap';
  node.innerHTML = `<div class="assistant-head">
      <span class="assistant-avatar"><svg class="icon"><use href="#i-compass"/></svg></span>
      <span class="assistant-name">CareerCompass <span>Guide</span></span>
    </div>
    <div class="assistant-content typing-content">
      <span>${escapeHtml(label)}</span>
      <span class="typing-dots" aria-hidden="true"><i></i><i></i><i></i></span>
    </div>`;
  els.messages.appendChild(node);
  scrollToBottom();
}

function removeTyping() {
  $$('.typing-wrap', els.messages).forEach((node) => node.remove());
}

function appendAssistantNotice(text) {
  const message = { id: makeId(), role: 'assistant', content: text, error: true, sources: [] };
  state.messages.push(message);
  addMessageToDOM(message);
  persistMessages();
  updateEmptyState();
  scrollToBottom();
}

function setBusy(busy) {
  state.busy = busy;
  els.sendBtn.disabled = busy;
  $$('.starter-card', els.starters).forEach((button) => { button.disabled = busy; });
  els.chatScroll.setAttribute('aria-busy', busy ? 'true' : 'false');
}

async function sendMessage(rawText) {
  const content = String(rawText ?? '').trim();
  if (!content || state.busy) return;
  if (content.length > 4000) {
    showToast('That message is too long. Keep it under 4,000 characters.', 'warn');
    return;
  }

  readProfile();
  saveProfile();
  els.autosaveText.textContent = 'Saved on this device';

  const userMessage = { id: makeId(), role: 'user', content, sources: [] };
  state.messages.push(userMessage);
  addMessageToDOM(userMessage);
  persistMessages();
  updateEmptyState();
  els.promptInput.value = '';
  syncTextarea();
  setBusy(true);
  scrollToBottom();

  if (!state.status.configured) {
    appendAssistantNotice(`I can’t answer yet because the AI model is not connected. Add a real ${keyName()} to a .env file in the project folder, restart the server, then press “Check again” above.`);
    setBusy(false);
    return;
  }

  const hasDocs = state.documents.length > 0;
  showTyping(hasDocs ? 'Searching your library and writing…' : 'Thinking through your question…');

  try {
    const history = state.messages
      .filter((message) => !message.error && (message.role === 'user' || message.role === 'assistant'))
      .slice(-16)
      .map((message) => ({ role: message.role, content: message.content }));

    const data = await api('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: history, profile: state.profile })
    });

    removeTyping();
    const assistantMessage = {
      id: makeId(),
      role: 'assistant',
      content: String(data.reply || ''),
      sources: Array.isArray(data.sources) ? data.sources : [],
      model: data.model || '',
      error: false
    };
    state.messages.push(assistantMessage);
    addMessageToDOM(assistantMessage);
    persistMessages();
    scrollToBottom();
    if (data.warning) showToast(data.warning, 'warn');
  } catch (error) {
    removeTyping();
    let notice;
    if (error instanceof TypeError) {
      notice = 'I couldn’t reach the server. Make sure the app is still running, then try again.';
    } else {
      notice = error.message || 'Something went wrong while answering. Please try again.';
    }
    appendAssistantNotice(notice);
    if (error.code === 'NOT_CONFIGURED') await loadStatus();
  } finally {
    setBusy(false);
    if (window.matchMedia('(min-width: 921px)').matches) els.promptInput.focus();
  }
}

function newChat() {
  if (state.busy) {
    showToast('Wait for the current answer to finish first.', 'warn');
    return;
  }
  if (!state.messages.length) {
    els.promptInput.focus();
    return;
  }
  state.messages = [];
  persistMessages();
  removeTyping();
  els.messages.innerHTML = '';
  updateEmptyState();
  els.chatScroll.scrollTop = 0;
  showToast('Started a new chat.');
  els.promptInput.focus();
}

/* ---------- Add source modal ---------- */

function setFormError(message) {
  els.sourceError.textContent = message || '';
  els.sourceError.hidden = !message;
}

function setActiveTab(tab) {
  state.activeTab = tab === 'text' ? 'text' : 'file';
  $$('.tab', els.sourceModal).forEach((button) => {
    const active = button.dataset.tab === state.activeTab;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', String(active));
  });
  els.panelFile.hidden = state.activeTab !== 'file';
  els.panelText.hidden = state.activeTab !== 'text';
  els.modalHint.textContent = state.activeTab === 'file'
    ? 'Upload a text-based PDF, TXT or MD file, up to 8 MB. Scanned image PDFs will not work.'
    : 'Paste up to 120,000 characters. Good for mentor notes, job descriptions, or a guide you wrote.';
  setFormError('');
}

function resetDropzone() {
  els.dropzone.classList.remove('has-file', 'dragover');
  els.fileLabel.innerHTML = 'Drop your file here, or <span>browse</span>';
  els.fileHint.textContent = 'PDF · TXT · MD · up to 8 MB';
}

function resetSourceForm() {
  state.selectedFile = null;
  els.fileInput.value = '';
  els.uploadTitle.value = '';
  els.noteTitle.value = '';
  els.noteContent.value = '';
  resetDropzone();
  setActiveTab('file');
}

function setSelectedFile(file) {
  if (!file) return;
  const extension = String(file.name || '').split('.').pop().toLowerCase();
  if (!ALLOWED_FILE_EXTENSIONS.includes(extension)) {
    state.selectedFile = null;
    els.fileInput.value = '';
    resetDropzone();
    setFormError('That file type is not supported. Choose a PDF, TXT, or MD file.');
    return;
  }
  if (file.size > MAX_FILE_BYTES) {
    state.selectedFile = null;
    els.fileInput.value = '';
    resetDropzone();
    setFormError('That file is too large. The limit is 8 MB.');
    return;
  }
  setFormError('');
  state.selectedFile = file;
  els.dropzone.classList.add('has-file');
  els.fileLabel.textContent = file.name;
  els.fileHint.textContent = `${formatBytes(file.size)} · click or drop to change`;
}

function setSavingSource(saving, label = 'Adding…') {
  state.savingSource = saving;
  els.saveSourceBtn.disabled = saving;
  if (saving) {
    els.saveSourceBtn.innerHTML = `<span class="spinner"></span> ${escapeHtml(label)}`;
  } else {
    els.saveSourceBtn.innerHTML = '<svg class="icon"><use href="#i-plus"/></svg> Add to library';
  }
}

function openSourceModal() {
  closeCiteModal();
  resetSourceForm();
  els.sourceModal.hidden = false;
  const modal = $('.modal', els.sourceModal);
  modal.setAttribute('tabindex', '-1');
  modal.focus({ preventScroll: true });
}

function closeSourceModal() {
  if (els.sourceModal.hidden) return;
  els.sourceModal.hidden = true;
  resetSourceForm();
}

async function submitSourceForm(event) {
  event.preventDefault();
  if (state.savingSource) return;
  setFormError('');

  try {
    let data;
    if (state.activeTab === 'file') {
      if (!state.selectedFile) {
        setFormError('Choose a PDF, TXT, or MD file first.');
        return;
      }
      const formData = new FormData();
      formData.append('file', state.selectedFile);
      const title = els.uploadTitle.value.trim();
      if (title) formData.append('title', title);
      setSavingSource(true, 'Reading and indexing…');
      data = await api('/api/documents/upload', { method: 'POST', body: formData });
    } else {
      const content = els.noteContent.value.trim();
      if (content.length < 40) {
        setFormError('Add at least a few sentences so the source is useful.');
        return;
      }
      if (content.length > MAX_NOTE_CHARS) {
        setFormError(`That text is too long. The limit is ${MAX_NOTE_CHARS.toLocaleString()} characters.`);
        return;
      }
      const title = els.noteTitle.value.trim();
      setSavingSource(true, 'Adding…');
      data = await api('/api/documents', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, content })
      });
    }

    closeSourceModal();
    if (data.warning) showToast(data.warning, 'warn');
    else showToast('Source added to your library.');
    await loadDocuments();
  } catch (error) {
    let message;
    if (error instanceof TypeError) message = 'Could not reach the server. Make sure the app is still running.';
    else message = error.message || 'Could not add that source. Try again.';
    setFormError(message);
  } finally {
    setSavingSource(false);
  }
}

/* ---------- Citation modal ---------- */

function openCiteModal(source) {
  els.citeLabel.textContent = `Source ${source.index}`;
  els.citeTitle.textContent = source.title;
  els.citeSnippet.textContent = source.snippet || '';
  els.citeModal.hidden = false;
  const modal = $('.modal', els.citeModal);
  modal.setAttribute('tabindex', '-1');
  modal.focus({ preventScroll: true });
}

function closeCiteModal() {
  els.citeModal.hidden = true;
}

function handleMessageClick(event) {
  const cite = event.target.closest('[data-cite]');
  if (!cite) return;
  const holder = cite.closest('[data-msg-id]');
  const message = state.messages.find((item) => item.id === holder?.dataset.msgId);
  const source = (message?.sources || []).find((item) => Number(item.index) === Number(cite.dataset.cite));
  if (source) openCiteModal(source);
}

/* ---------- Recheck connection ---------- */

async function recheckConnection() {
  const original = els.recheckBtn.textContent;
  els.recheckBtn.disabled = true;
  els.recheckBtn.textContent = 'Checking…';
  const status = await loadStatus({ showErrors: false });
  els.recheckBtn.disabled = false;
  els.recheckBtn.textContent = original;
  if (status?.configured) showToast('AI model connected. You can start chatting.');
  else showToast(`Still not connected. Check ${keyName()} in .env, then restart the server.`, 'warn');
}

/* ---------- Composer ---------- */

function syncTextarea() {
  els.promptInput.style.height = 'auto';
  els.promptInput.style.height = `${Math.min(els.promptInput.scrollHeight, 150)}px`;
}

/* ---------- Tool modes, interview practice and resume review ---------- */

function loadStoredMode() {
  try {
    const stored = localStorage.getItem(STORAGE_KEYS.mode) || '';
    return Object.prototype.hasOwnProperty.call(MODE_META, stored) ? stored : 'chat';
  } catch {
    return 'chat';
  }
}

function persistMode() {
  if (window.CC_SMART_INTERVIEW) return;
  try { localStorage.setItem(STORAGE_KEYS.mode, state.mode); } catch { /* storage may be disabled */ }
}

function persistInterview() {
  try {
    if (!state.interview) localStorage.removeItem(STORAGE_KEYS.interview);
    else localStorage.setItem(STORAGE_KEYS.interview, JSON.stringify(state.interview));
  } catch { /* storage may be full or disabled */ }
}

function persistResume() {
  try {
    if (!state.resume) localStorage.removeItem(STORAGE_KEYS.resume);
    else localStorage.setItem(STORAGE_KEYS.resume, JSON.stringify(state.resume));
  } catch { /* storage may be full or disabled */ }
}

function cleanStoredQuestion(value) {
  if (!value || typeof value !== 'object' || typeof value.text !== 'string' || value.text.trim().length < 8) return null;
  return {
    text: value.text.trim().slice(0, 600),
    focus: typeof value.focus === 'string' ? value.focus.slice(0, 80) : '',
    tip: typeof value.tip === 'string' ? value.tip.slice(0, 320) : ''
  };
}

function cleanStoredEvaluation(value) {
  if (!value || typeof value !== 'object') return null;
  const dimensions = {};
  for (const key of ['relevance', 'structure', 'depth', 'communication']) {
    const number = Number(value[key]);
    if (!Number.isFinite(number)) return null;
    dimensions[key] = Math.min(10, Math.max(1, number));
  }
  const overall = Number(value.overall);
  return {
    ...dimensions,
    overall: Number.isFinite(overall)
      ? overall
      : dimensions.relevance * 0.3 + dimensions.structure * 0.25 + dimensions.depth * 0.25 + dimensions.communication * 0.2,
    whatWorked: safeStrings(value.whatWorked, 4),
    whatToImprove: safeStrings(value.whatToImprove, 4),
    coachingTip: String(value.coachingTip || '').slice(0, 500),
    sampleStrongerAnswer: String(value.sampleStrongerAnswer || '').slice(0, 900)
  };
}

function loadStoredInterview() {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEYS.interview) || 'null');
    if (!parsed || typeof parsed !== 'object' || !parsed.setup || typeof parsed.setup !== 'object') return null;
    const rawSetup = parsed.setup;
    const setup = {
      role: String(rawSetup.role || '').trim().slice(0, 100),
      company: String(rawSetup.company || '').trim().slice(0, 100),
      interviewType: ['mixed', 'behavioral', 'technical', 'case'].includes(rawSetup.interviewType) ? rawSetup.interviewType : 'mixed',
      level: ['internship', 'entry', 'experienced'].includes(rawSetup.level) ? rawSetup.level : 'entry',
      questionCount: [3, 5, 7].includes(Number(rawSetup.questionCount)) ? Number(rawSetup.questionCount) : 5
    };
    if (setup.role.length < 2) return null;

    const transcript = [];
    if (Array.isArray(parsed.transcript)) {
      for (const turn of parsed.transcript.slice(0, 7)) {
        const question = cleanStoredQuestion(turn?.question);
        const evaluation = cleanStoredEvaluation(turn?.evaluation);
        const answer = typeof turn?.answer === 'string' ? turn.answer.slice(0, 5000) : '';
        if (!question || !evaluation || !answer.trim()) continue;
        transcript.push({ question, answer, evaluation });
      }
    }

    const report = parsed.report && typeof parsed.report === 'object' && Number.isFinite(Number(parsed.report.overallScore))
      ? parsed.report
      : null;
    const currentQuestion = report ? null : cleanStoredQuestion(parsed.currentQuestion);
    if (!report && !currentQuestion) return null;

    let questionNumber = Number(parsed.questionNumber);
    if (!Number.isInteger(questionNumber) || questionNumber < 1 || questionNumber > setup.questionCount) {
      questionNumber = Math.min(setup.questionCount, transcript.length + 1);
    }
    if (!report && transcript.length !== questionNumber - 1) return null;

    const reportId = report && typeof parsed.reportId === 'string' ? parsed.reportId.slice(0, 100) : '';
    const rawEmail = report && parsed.email && typeof parsed.email === 'object' ? parsed.email : null;
    const email = rawEmail
      ? {
          sent: Boolean(rawEmail.sent),
          to: String(rawEmail.to || '').slice(0, 254),
          at: typeof rawEmail.at === 'string' ? rawEmail.at.slice(0, 50) : null,
          error: rawEmail.error ? String(rawEmail.error).slice(0, 500) : null
        }
      : null;

    return {
      setup,
      currentQuestion,
      questionNumber,
      transcript,
      report,
      reportId,
      email,
      voiceMode: Boolean(parsed.voiceMode),
      createdAt: Number(parsed.createdAt) || Date.now()
    };
  } catch {
    return null;
  }
}

function loadStoredResume() {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEYS.resume) || 'null');
    const review = parsed?.review;
    if (!review || typeof review !== 'object' || !Array.isArray(review.breakdown)) return null;
    const rawTarget = parsed?.target && typeof parsed.target === 'object' ? parsed.target : null;
    const target = rawTarget
      ? {
          role: String(rawTarget.role || '').slice(0, 100),
          company: String(rawTarget.company || '').slice(0, 100),
          jobDescription: String(rawTarget.jobDescription || '').slice(0, 9000)
        }
      : null;
    return { review, ...(target ? { target } : {}), savedAt: Number(parsed.savedAt) || Date.now() };
  } catch {
    return null;
  }
}

function scrollModeTop(view) {
  if (!view) return;
  window.requestAnimationFrame(() => { view.scrollTo({ top: 0, behavior: 'instant' }); });
}

function scrollModeToBottom(view, instant = false) {
  if (!view) return;
  window.requestAnimationFrame(() => {
    view.scrollTo({ top: view.scrollHeight, behavior: instant ? 'instant' : 'smooth' });
  });
}

function setMode(mode, { persist = true } = {}) {
  const next = Object.prototype.hasOwnProperty.call(MODE_META, mode) ? mode : 'chat';
  state.mode = next;
  els.modeTabs.forEach((tab) => {
    const active = tab.dataset.mode === next;
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-selected', String(active));
  });
  els.chatScroll.hidden = next !== 'chat';
  els.composerWrap.hidden = next !== 'chat';
  els.interviewView.hidden = next !== 'interview';
  els.resumeView.hidden = next !== 'resume';
  els.topbarTitle.textContent = MODE_META[next].title;
  els.topbarSub.textContent = MODE_META[next].sub;
  els.newChatBtn.hidden = next !== 'chat';
  if (persist) persistMode();

  if (next === 'interview') {
    renderInterview();
    if (state.interview && !state.interview.report) scrollModeToBottom(els.interviewView);
    else scrollModeTop(els.interviewView);
  } else if (next === 'resume') {
    renderResume();
    scrollModeTop(els.resumeView);
  } else if (state.messages.length) {
    scrollToBottom(true);
  }
}

/* ---------- Interview practice ---------- */

function prefillInterviewForm(setup = null) {
  if (setup && typeof setup === 'object') {
    els.interviewRole.value = setup.role || '';
    els.interviewCompany.value = setup.company || '';
    if ([...els.interviewType.options].some((option) => option.value === setup.interviewType)) els.interviewType.value = setup.interviewType;
    if ([...els.interviewLevel.options].some((option) => option.value === setup.level)) els.interviewLevel.value = setup.level;
    if ([...els.interviewCount.options].some((option) => option.value === String(setup.questionCount))) els.interviewCount.value = String(setup.questionCount);
    if (els.interviewAnswerMode) els.interviewAnswerMode.value = state.interviewVoiceMode ? 'voice' : 'text';
    return;
  }
  if (!els.interviewRole.value.trim() && state.profile.targetRole) els.interviewRole.value = state.profile.targetRole;
  if (els.interviewAnswerMode) {
    if (!state.voiceSupported) els.interviewAnswerMode.value = 'text';
    else els.interviewAnswerMode.value = state.interviewVoiceMode ? 'voice' : 'text';
  }
}

function readInterviewForm() {
  return {
    role: els.interviewRole.value.trim(),
    company: els.interviewCompany.value.trim(),
    interviewType: els.interviewType.value,
    level: els.interviewLevel.value,
    questionCount: Number(els.interviewCount.value)
  };
}

function showInterviewError(message) {
  els.interviewError.textContent = message || '';
  els.interviewError.hidden = !message;
}

function evaluationDetailHtml(evaluation) {
  const ev = evaluation && typeof evaluation === 'object' ? evaluation : {};
  const worked = safeStrings(ev.whatWorked, 4);
  const improve = safeStrings(ev.whatToImprove, 4);
  const blocks = [];
  if (worked.length) {
    blocks.push(`<div class="feedback-block good"><h4><svg class="icon"><use href="#i-check"/></svg> What worked</h4><ul>${worked.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul></div>`);
  }
  if (improve.length) {
    blocks.push(`<div class="feedback-block improve"><h4><svg class="icon"><use href="#i-target"/></svg> To improve</h4><ul>${improve.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul></div>`);
  }
  return `<div class="score-row">
      <div class="score-pill"><span>Relevance</span><strong>${formatScore(ev.relevance)}<small>/10</small></strong></div>
      <div class="score-pill"><span>Structure</span><strong>${formatScore(ev.structure)}<small>/10</small></strong></div>
      <div class="score-pill"><span>Depth</span><strong>${formatScore(ev.depth)}<small>/10</small></strong></div>
      <div class="score-pill"><span>Communication</span><strong>${formatScore(ev.communication)}<small>/10</small></strong></div>
    </div>
    ${blocks.length ? `<div class="feedback-grid">${blocks.join('')}</div>` : ''}
    ${ev.coachingTip ? `<p class="coach-tip"><strong>Coach tip:</strong> ${escapeHtml(ev.coachingTip)}</p>` : ''}
    ${ev.sampleStrongerAnswer ? `<details class="sample-answer"><summary>See a stronger example answer</summary><p>${escapeHtml(ev.sampleStrongerAnswer)}</p></details>` : ''}`;
}

function interviewTurnHtml(turn, number, open = false) {
  const question = turn?.question && typeof turn.question === 'object' ? turn.question : {};
  const evaluation = turn?.evaluation && typeof turn.evaluation === 'object' ? turn.evaluation : {};
  const label = `Question ${number}${question.focus ? ` · ${question.focus}` : ''}`;
  return `<details class="turn-card"${open ? ' open' : ''}>
      <summary>
        <span class="turn-summary-left"><svg class="icon turn-chevron"><use href="#i-chevron"/></svg><span class="turn-summary-text">${escapeHtml(label)}</span></span>
        <span class="turn-score">${formatScore(evaluation.overall)}/10</span>
      </summary>
      <div class="turn-body">
        <p class="turn-q">${escapeHtml(String(question.text || ''))}</p>
        <div class="turn-answer"><span class="pending-label">Your answer</span>${escapeHtml(String(turn?.answer || ''))}</div>
        ${evaluationDetailHtml(evaluation)}
      </div>
    </details>`;
}

function interviewActiveInner(active) {
  const setup = active.setup && typeof active.setup === 'object' ? active.setup : {};
  const total = Number(setup.questionCount) || 5;
  const questionNumber = Number(active.questionNumber) || 1;
  const transcript = Array.isArray(active.transcript) ? active.transcript : [];
  const question = active.currentQuestion || { text: '', focus: '', tip: '' };
  const answered = transcript.length;
  const percent = clampPercent((answered / total) * 100);
  const tags = [
    INTERVIEW_TYPE_LABELS[setup.interviewType] || 'Mock interview',
    LEVEL_LABELS[setup.level] || 'Entry-level',
    setup.company || ''
  ].filter(Boolean).map((text) => `<span class="tag">${escapeHtml(text)}</span>`).join('');

  const turnsHtml = transcript.map((turn, index) => interviewTurnHtml(turn, index + 1, index === transcript.length - 1)).join('');
  const currentHtml = state.interviewBusy
    ? `<div class="pending-answer"><span class="pending-label">Your answer</span>${escapeHtml(state.interviewDraft || '')}</div>
       <div class="coach-loading"><span class="spinner"></span><span>Assessing your answer and choosing the next question…</span></div>`
    : (active.voiceMode
      ? `<div class="voice-answer-panel">
          <p class="voice-hint">Speak your answer. Click “Done speaking” when you are finished.</p>
          ${state.interviewDraft ? `<div class="pending-answer"><span class="pending-label">Your answer</span>${escapeHtml(state.interviewDraft)}</div>` : ''}
          ${state.interviewError ? `<p class="form-error" role="alert">${escapeHtml(state.interviewError)}</p>` : ''}
        </div>`
      : `<form id="interviewAnswerForm" class="answer-form" novalidate>
        <textarea id="interviewAnswer" maxlength="5000" aria-label="Your answer" placeholder="Type your answer here. Use a real example when you can…">${escapeHtml(state.interviewDraft || '')}</textarea>
        <div class="answer-meta"><span id="interviewCharCount">${(state.interviewDraft || '').length.toLocaleString()} characters</span><span>Shift + Enter for a new line</span></div>
        ${state.interviewError ? `<p class="form-error" role="alert">${escapeHtml(state.interviewError)}</p>` : ''}
        <div class="answer-actions"><button class="btn btn-primary" id="interviewAnswerBtn" type="submit"><svg class="icon"><use href="#i-arrow-up"/></svg> Send answer</button></div>
      </form>`);

  return `<div class="interview-top">
      <div>
        <span class="eyebrow"><span class="eyebrow-dot"></span> Mock interview in progress</span>
        <h1 class="stage-title">${escapeHtml(String(setup.role || 'Interview'))}</h1>
        <div class="tag-row">${tags}</div>
      </div>
      <button class="btn btn-quiet small" id="interviewQuitBtn" type="button" ${state.interviewBusy ? 'disabled' : ''}>End interview</button>
    </div>
    <div class="progress-wrap">
      <div class="progress-meta"><span>Question ${questionNumber} of ${total}</span><span>${answered} answered</span></div>
      <div class="progress-track"><span style="width:${percent}%"></span></div>
    </div>
    ${turnsHtml ? `<div class="interview-transcript">${turnsHtml}</div>` : ''}
    <div class="current-question-card">
      <div class="cq-head">
        <span class="eyebrow"><span class="eyebrow-dot"></span> Question ${questionNumber} of ${total}</span>
        ${question.focus ? `<span class="focus-chip">${escapeHtml(question.focus)}</span>` : ''}
      </div>
      <h2>${escapeHtml(String(question.text || ''))}</h2>
      ${question.tip ? `<details class="hint-details"><summary>Need a hint?</summary><p>${escapeHtml(question.tip)}</p></details>` : ''}
      ${active.voiceMode ? `<div class="voice-bar" aria-live="polite">
        <button class="btn btn-quiet small" id="voiceSpeakBtn" type="button">Speak question</button>
        <button class="btn btn-quiet small" id="voiceListenBtn" type="button" ${state.voiceListening ? 'disabled' : ''}>${state.voiceListening ? 'Listening…' : 'Start listening'}</button>
        <button class="btn btn-quiet small" id="voiceStopBtn" type="button" ${state.voiceListening ? '' : 'disabled'}>Stop</button>
        <button class="btn btn-primary small" id="voiceDoneBtn" type="button" ${state.voiceListening ? '' : 'disabled'}>Done speaking</button>
        <span class="voice-status">${escapeHtml(state.voiceStatus || (state.voiceSupported ? 'Voice ready.' : 'Voice is not supported in this browser.'))}</span>
      </div>` : ''}
      ${currentHtml}
    </div>`;
}

function formatEmailTimestamp(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function reportEmailCardHtml(active) {
  const reportId = typeof active.reportId === 'string' ? active.reportId : '';
  if (!reportId) return '';
  const email = active.email && typeof active.email === 'object' ? active.email : null;
  const busy = Boolean(state.reportEmailBusy);
  const sent = Boolean(email?.sent);
  const to = String(email?.to || state.user?.email || 'your email');
  const sentAt = sent ? formatEmailTimestamp(email?.at) : '';
  const title = sent ? `Full report emailed to ${to}` : (email?.error ? 'Report email did not send' : 'Email this report to yourself');
  let copy = '';
  if (sent) {
    copy = `Every question, your answer, the scores, and the coaching tips were sent to your inbox${sentAt ? ` on ${sentAt}` : ''}.`;
  } else if (email?.error) {
    copy = `${email.error} You can try again.`;
  } else {
    copy = `Get the complete review, with every answer and feedback, in your inbox at ${to}.`;
  }
  return `<section class="report-email-card${sent ? '' : ' not-sent'}" aria-live="polite">
      <div class="report-email-card-main">
        <span class="report-email-icon"><svg class="icon"><use href="#${sent ? 'i-check' : 'i-mail'}"/></svg></span>
        <div class="report-email-copy">
          <strong>${escapeHtml(title)}</strong>
          <span>${escapeHtml(copy)}</span>
        </div>
      </div>
      <div class="report-email-actions">
        <button class="btn ${sent ? 'btn-quiet' : 'btn-dark'} small" id="reportEmailBtn" type="button" ${busy ? 'disabled' : ''}>
          ${busy ? '<span class="spinner"></span> Sending…' : (sent ? 'Email it again' : 'Send report email')}
        </button>
      </div>
    </section>`;
}

function interviewReportInner(active) {
  const report = active.report && typeof active.report === 'object' ? active.report : {};
  const setup = active.setup && typeof active.setup === 'object' ? active.setup : {};
  const score = clampPercent(report.overallScore);
  const dimensionDefs = [['Relevance', 'relevance'], ['Structure', 'structure'], ['Depth', 'depth'], ['Communication', 'communication']];
  const dimensionsHtml = dimensionDefs.map(([label, key]) => {
    const rawValue = Number(report.dimensions?.[key]);
    const value = Number.isFinite(rawValue) ? rawValue : 0;
    return `<div class="dim-row">
        <div class="dim-head"><span class="dim-name">${label}</span><span class="dim-score">${formatScore(value)}<small>/10</small></span></div>
        <div class="dim-track"><span style="width:${clampPercent(value * 10)}%"></span></div>
      </div>`;
  }).join('');

  const questionScores = (Array.isArray(report.questionScores) ? report.questionScores : []).map((item, index) => {
    const number = Number(item?.questionNumber) || index + 1;
    return `<div class="qscore-row">
        <div class="qscore-text"><span>Question ${number}</span>${escapeHtml(String(item?.question || ''))}</div>
        <span class="qscore-value">${formatScore(item?.score)}/10</span>
      </div>`;
  }).join('');

  const strengths = safeStrings(report.strengths, 6);
  const improvements = safeStrings(report.improvements, 6);
  const nextSteps = safeStrings(report.nextSteps, 6);
  const transcript = Array.isArray(active.transcript) ? active.transcript : [];
  const tags = [
    setup.role || '',
    INTERVIEW_TYPE_LABELS[setup.interviewType] || '',
    LEVEL_LABELS[setup.level] || '',
    setup.company || ''
  ].filter(Boolean).map((text) => `<span class="tag">${escapeHtml(text)}</span>`).join('');
  const listHtml = (items, tag = 'ul') => items.map((item) => `<li>${escapeHtml(item)}</li>`).join('');

  return `<div class="report-hero">
      <div class="score-ring tone-${scoreTone(score)}" style="--score:${score}">
        <div><strong>${Math.round(score)}</strong><span>/ 100</span></div>
      </div>
      <div class="report-hero-copy">
        <span class="eyebrow"><span class="eyebrow-dot"></span> Interview report</span>
        <h1>${escapeHtml(String(report.rating || 'Interview complete'))}</h1>
        ${report.headline ? `<p class="report-headline">${escapeHtml(String(report.headline))}</p>` : ''}
        ${tags ? `<div class="tag-row">${tags}</div>` : ''}
        ${report.summary ? `<p class="report-summary">${escapeHtml(String(report.summary))}</p>` : ''}
      </div>
    </div>
    ${reportEmailCardHtml(active)}
    <div class="report-grid">
      <section class="report-card">
        <h2>Skill breakdown</h2>
        ${dimensionsHtml}
        <p class="dim-note">Each skill is scored out of 10 and averaged across your answers. The overall score is a weighted total out of 100.</p>
      </section>
      <section class="report-card">
        <h2>Question scores</h2>
        ${questionScores || '<p class="empty-note">No question scores were saved.</p>'}
      </section>
    </div>
    <div class="report-columns">
      <section class="report-card">
        <h2>What you did well</h2>
        ${strengths.length ? `<ul>${listHtml(strengths)}</ul>` : '<p>Keep building specific examples for each answer.</p>'}
      </section>
      <section class="report-card">
        <h2>What to improve</h2>
        ${improvements.length ? `<ul>${listHtml(improvements)}</ul>` : '<p>No major gaps were listed. Keep practicing to make your answers sharper.</p>'}
      </section>
    </div>
    ${nextSteps.length ? `<section class="report-card"><h2>Your practice plan</h2><ol>${listHtml(nextSteps, 'ol')}</ol></section>` : ''}
    ${transcript.length ? `<details class="report-card transcript-review"><summary>Review questions and feedback</summary><div class="interview-transcript">${transcript.map((turn, index) => interviewTurnHtml(turn, index + 1, false)).join('')}</div></details>` : ''}
    <div class="report-actions">
      <button class="btn btn-primary" id="interviewRetakeBtn" type="button" ${state.interviewBusy ? 'disabled' : ''}><svg class="icon"><use href="#i-arrow-up-right"/></svg> Practice again</button>
      <button class="btn btn-quiet" id="interviewNewSetupBtn" type="button" ${state.interviewBusy ? 'disabled' : ''}>Change setup</button>
    </div>`;
}

function renderInterview() {
  const active = state.interview;
  els.interviewSetup.hidden = Boolean(active);
  els.interviewStage.hidden = !active;
  if (!active) {
    if (!els.interviewRole.value.trim() && state.profile.targetRole) els.interviewRole.value = state.profile.targetRole;
    return;
  }
  els.interviewStage.innerHTML = `<div class="coach-inner">${active.report ? interviewReportInner(active) : interviewActiveInner(active)}</div>`;
  if (active && !active.report && active.voiceMode && active.currentQuestion) {
    const q = String(active.currentQuestion.text || '');
    if (q && q !== state.lastSpokenQuestion) {
      state.lastSpokenQuestion = q;
      speakText(q, () => {
        if (active.voiceMode && !state.interviewBusy) startVoiceListening();
      });
    }
  }
}

function voiceSupported() {
  return state.voiceSupported;
}

function getSpeechRecognition() {
  const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Ctor) return null;
  const recognition = new Ctor();
  recognition.lang = 'en-US';
  recognition.interimResults = true;
  recognition.continuous = true;
  recognition.maxAlternatives = 1;
  return recognition;
}

function speakText(text, onEnd) {
  if (!('speechSynthesis' in window)) {
    state.voiceStatus = 'Speech is not supported in this browser.';
    renderInterview();
    if (typeof onEnd === 'function') onEnd();
    return;
  }
  try { window.speechSynthesis.cancel(); } catch (e) {}
  state.voiceSpeaking = true;
  state.voiceStatus = 'Speaking…';
  renderInterview();
  const utterance = new SpeechSynthesisUtterance(String(text || ''));
  utterance.rate = 1;
  utterance.pitch = 1;
  utterance.onend = () => {
    state.voiceSpeaking = false;
    state.voiceStatus = voiceSupported() ? 'Voice ready.' : 'Voice is not supported in this browser.';
    renderInterview();
    if (typeof onEnd === 'function') onEnd();
  };
  utterance.onerror = () => {
    state.voiceSpeaking = false;
    state.voiceStatus = 'Could not speak. You can still type your answer.';
    renderInterview();
    if (typeof onEnd === 'function') onEnd();
  };
  window.speechSynthesis.speak(utterance);
}

function speakCurrentQuestion() {
  const active = state.interview;
  if (!active || !active.currentQuestion) return;
  speakText(active.currentQuestion.text);
}

function startVoiceListening() {
  const active = state.interview;
  if (!active || state.interviewBusy) return;
  if (!voiceSupported()) {
    state.voiceStatus = 'Voice input is not supported in this browser. Use Chrome or Edge.';
    renderInterview();
    return;
  }
  if (state.voiceListening) return;
  const recognition = getSpeechRecognition();
  if (!recognition) {
    state.voiceStatus = 'Voice input is not supported in this browser.';
    renderInterview();
    return;
  }
  state.voiceRecognition = recognition;
  state.voiceListening = true;
  state.voiceStatus = 'Listening… speak your answer.';
  let finalTranscript = '';
  let interimTranscript = '';
  recognition.onresult = (event) => {
    interimTranscript = '';
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const result = event.results[i];
      if (result.isFinal) finalTranscript += result[0].transcript + ' ';
      else interimTranscript += result[0].transcript;
    }
    const textarea = document.getElementById('interviewAnswer');
    const combined = (finalTranscript + interimTranscript).trim();
    if (textarea) {
      textarea.value = combined;
      state.interviewDraft = combined;
      const counter = document.getElementById('interviewCharCount');
      if (counter) counter.textContent = `${combined.length.toLocaleString()} characters`;
    }
  };
  recognition.onerror = (event) => {
    state.voiceStatus = event.error === 'not-allowed'
      ? 'Microphone permission was denied.'
      : 'Voice input stopped. You can type instead.';
  };
  recognition.onend = async () => {
    state.voiceListening = false;
    const textarea = document.getElementById('interviewAnswer');
    const answer = String(textarea ? textarea.value : state.interviewDraft).trim();
    state.voiceRecognition = null;
    const shouldSubmit = state.voiceSubmitOnEnd;
    state.voiceSubmitOnEnd = false;
    if (shouldSubmit && answer && active.voiceMode && !state.interviewBusy) {
      state.voiceStatus = 'Sending your answer…';
      renderInterview();
      await submitInterviewAnswer();
    } else {
      state.voiceStatus = voiceSupported() ? 'Voice ready.' : 'Voice is not supported in this browser.';
      renderInterview();
    }
  };
  try {
    recognition.start();
  } catch (e) {
    state.voiceListening = false;
    state.voiceStatus = 'Could not start listening.';
    renderInterview();
  }
  renderInterview();
}

function stopVoiceListening() {
  state.voiceSubmitOnEnd = false;
  if (state.voiceRecognition) {
    try { state.voiceRecognition.stop(); } catch (e) {}
  }
  state.voiceListening = false;
  state.voiceStatus = 'Stopped listening.';
  renderInterview();
}

function doneSpeaking() {
  if (!state.voiceRecognition) return;
  state.voiceSubmitOnEnd = true;
  state.voiceStatus = 'Finishing…';
  renderInterview();
  try { state.voiceRecognition.stop(); } catch (e) {}
}

function buildInterviewState(data, fallbackSetup) {
  const q = data?.question;
  if (!q || typeof q.text !== 'string' || q.text.trim().length < 8) {
    throw new Error('The coach did not return a question. Try again.');
  }
  const returnedSetup = data?.setup && typeof data.setup === 'object' && typeof data.setup.role === 'string' ? data.setup : fallbackSetup;
  return {
    setup: returnedSetup,
    currentQuestion: {
      text: q.text.trim().slice(0, 600),
      focus: String(q.focus || '').trim().slice(0, 80),
      tip: String(q.tip || '').trim().slice(0, 320)
    },
    questionNumber: 1,
    transcript: [],
    report: null,
    reportId: '',
    email: null,
    createdAt: Date.now()
  };
}

async function startInterview(event) {
  event.preventDefault();
  if (state.interviewBusy) return;
  showInterviewError('');
  const setup = readInterviewForm();
  state.interviewVoiceMode = (els.interviewAnswerMode?.value === 'voice');
  if (state.interviewVoiceMode && !state.voiceSupported) {
    state.interviewVoiceMode = false;
    showToast('Voice is not supported in this browser. Using text answers instead.', 'warn');
  }
  if (setup.role.length < 2) {
    showInterviewError('Add the role or domain you want to practice for.');
    els.interviewRole.focus();
    return;
  }
  if (!state.status.configured) {
    showInterviewError(`The AI model is not connected yet. Add a real ${keyName()} to .env, restart the server, then try again.`);
    return;
  }

  readProfile();
  saveProfile();
  state.interviewBusy = true;
  setButtonBusy(els.interviewStartBtn, true, 'Preparing your first question…');

  try {
    const data = await api('/api/interview/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...setup, profile: state.profile })
    });
    state.interview = buildInterviewState(data, setup);
    if (state.interview) state.interview.voiceMode = state.interviewVoiceMode;
    state.interviewBusy = false;
    state.interviewDraft = '';
    state.interviewError = '';
    persistInterview();
    setButtonBusy(els.interviewStartBtn, false);
    renderInterview();
    scrollModeToBottom(els.interviewView);
    const input = $('#interviewAnswer', els.interviewStage);
    if (input && window.matchMedia('(min-width: 921px)').matches) input.focus();
  } catch (error) {
    state.interviewBusy = false;
    setButtonBusy(els.interviewStartBtn, false);
    if (error.code === 'NOT_CONFIGURED') await loadStatus();
    showInterviewError(friendlyError(error, 'Could not start the interview. Try again.'));
  }
}

async function submitInterviewAnswer(event = null) {
  if (event && typeof event.preventDefault === 'function') event.preventDefault();
  if (state.interviewBusy || !state.interview || !state.interview.currentQuestion) return;
  const active = state.interview;
  const textarea = $('#interviewAnswer', els.interviewStage);
  const answer = String(textarea ? textarea.value : state.interviewDraft).trim();
  if (!answer) {
    state.interviewDraft = '';
    state.interviewError = 'Please speak or type your answer before sending it.';
    renderInterview();
    scrollModeToBottom(els.interviewView);
    const input = $('#interviewAnswer', els.interviewStage);
    if (input) input.focus();
    return;
  }
  if (answer.length > 5000) {
    state.interviewDraft = answer.slice(0, 5000);
    state.interviewError = 'That answer is too long. Keep it under 5,000 characters.';
    renderInterview();
    return;
  }

  readProfile();
  saveProfile();
  state.interviewDraft = answer;
  state.interviewError = '';
  state.interviewBusy = true;
  renderInterview();
  scrollModeToBottom(els.interviewView);

  try {
    const data = await api('/api/interview/answer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        setup: active.setup,
        question: active.currentQuestion,
        answer,
        questionNumber: active.questionNumber,
        transcript: active.transcript,
        profile: state.profile
      })
    });

    const evaluation = data?.evaluation;
    if (!evaluation || typeof evaluation !== 'object') throw new Error('The coach did not return feedback. Try again.');
    if (data.complete) {
      if (!data.report || typeof data.report !== 'object') throw new Error('The coach did not return your final report. Try again.');
    } else {
      const next = data.nextQuestion;
      if (!next || typeof next.text !== 'string' || next.text.trim().length < 8) {
        throw new Error('The coach did not return the next question. Try again.');
      }
    }

    if (state.interview !== active) return;
    const currentQuestion = active.currentQuestion;
    active.transcript = [...(Array.isArray(active.transcript) ? active.transcript : []), { question: currentQuestion, answer, evaluation }];
    if (data.complete) {
      active.report = data.report;
      active.currentQuestion = null;
      active.reportId = typeof data.reportId === 'string' ? data.reportId : '';
      active.email = data.email && typeof data.email === 'object'
        ? {
            sent: Boolean(data.email.sent),
            to: String(data.email.to || ''),
            at: data.email.at || null,
            error: data.email.error || null
          }
        : null;
      state.reportEmailBusy = false;
    } else {
      const next = data.nextQuestion;
      active.currentQuestion = {
        text: next.text.trim().slice(0, 600),
        focus: String(next.focus || '').trim().slice(0, 80),
        tip: String(next.tip || '').trim().slice(0, 320)
      };
      active.questionNumber = Math.min(active.setup.questionCount, active.questionNumber + 1);
    }
    state.interviewBusy = false;
    state.interviewDraft = '';
    state.interviewError = '';
    persistInterview();
    renderInterview();
    if (active.report) {
      scrollModeTop(els.interviewView);
      showToast('Interview complete. Your report is ready.');
    } else {
      scrollModeToBottom(els.interviewView);
      const input = $('#interviewAnswer', els.interviewStage);
      if (input && window.matchMedia('(min-width: 921px)').matches) input.focus();
    }
  } catch (error) {
    if (state.interview !== active) return;
    state.interviewBusy = false;
    state.interviewError = friendlyError(error, 'Could not score that answer. Try again.');
    if (error.code === 'NOT_CONFIGURED') await loadStatus();
    renderInterview();
    scrollModeToBottom(els.interviewView);
    const input = $('#interviewAnswer', els.interviewStage);
    if (input) input.focus();
  }
}

async function practiceAgain() {
  const current = state.interview;
  state.interviewVoiceMode = Boolean(current?.voiceMode);
  if (!current || state.interviewBusy) return;
  const button = $('#interviewRetakeBtn', els.interviewStage);
  const setupButton = $('#interviewNewSetupBtn', els.interviewStage);
  state.interviewBusy = true;
  setButtonBusy(button, true, 'Starting…');
  if (setupButton) setupButton.disabled = true;

  try {
    const data = await api('/api/interview/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...current.setup, profile: state.profile })
    });
    const fresh = buildInterviewState(data, current.setup);
    if (state.interview !== current) return;
    state.interview = fresh;
    if (state.interview) state.interview.voiceMode = state.interviewVoiceMode;
    state.interviewBusy = false;
    state.interviewDraft = '';
    state.interviewError = '';
    persistInterview();
    renderInterview();
    scrollModeToBottom(els.interviewView);
  } catch (error) {
    state.interviewBusy = false;
    setButtonBusy(button, false);
    if (setupButton) setupButton.disabled = false;
    if (error.code === 'NOT_CONFIGURED') await loadStatus();
    showToast(friendlyError(error, 'Could not start another interview. Try again.'), 'warn');
  }
}

function stopVoiceActivity() {
  state.voiceSubmitOnEnd = false;
  if (state.voiceRecognition) { try { state.voiceRecognition.stop(); } catch (e) {} state.voiceRecognition = null; }
  state.voiceListening = false;
  if ('speechSynthesis' in window) { try { window.speechSynthesis.cancel(); } catch (e) {} }
  state.voiceSpeaking = false;
}

function quitInterview() {
  stopVoiceActivity();
  if (!state.interview || state.interviewBusy) return;
  const transcript = Array.isArray(state.interview.transcript) ? state.interview.transcript : [];
  if (transcript.length && !window.confirm('End this interview? Your current answers and feedback will be removed.')) return;
  const previousSetup = state.interview.setup;
  state.interview = null;
  state.interviewDraft = '';
  state.interviewError = '';
  persistInterview();
  prefillInterviewForm(previousSetup);
  renderInterview();
  scrollModeTop(els.interviewView);
}

function showInterviewSetupFromReport() {
  stopVoiceActivity();
  if (!state.interview || state.interviewBusy) return;
  const previousSetup = state.interview.setup;
  state.interview = null;
  state.interviewDraft = '';
  state.interviewError = '';
  state.reportEmailBusy = false;
  persistInterview();
  prefillInterviewForm(previousSetup);
  renderInterview();
  scrollModeTop(els.interviewView);
}

async function resendReportEmail() {
  const active = state.interview;
  if (!active || !active.report || !active.reportId || state.reportEmailBusy) return;
  state.reportEmailBusy = true;
  renderInterview();
  try {
    const data = await api(`/api/interview/report/${encodeURIComponent(active.reportId)}/email`, { method: 'POST' });
    if (state.interview !== active) return;
    const email = data?.email;
    active.email = email && typeof email === 'object'
      ? { sent: Boolean(email.sent), to: String(email.to || ''), at: email.at || null, error: email.error || null }
      : { sent: false, to: state.user?.email || '', at: null, error: 'The email service did not confirm the send. Try again.' };
    state.reportEmailBusy = false;
    persistInterview();
    renderInterview();
    if (active.email.sent) showToast(`Full report emailed to ${active.email.to || 'your inbox'}.`);
    else showToast(active.email.error || 'Could not email the report. Try again.', 'warn');
  } catch (error) {
    if (state.interview !== active) return;
    state.reportEmailBusy = false;
    const wasSent = Boolean(active.email?.sent);
    if (!wasSent) {
      active.email = {
        sent: false,
        to: state.user?.email || active.email?.to || '',
        at: null,
        error: friendlyError(error, 'Could not email the report. Try again.')
      };
      persistInterview();
      renderInterview();
    }
    showToast(error.message || 'Could not email the report. Try again.', 'warn');
  }
}

/* ---------- Resume review ---------- */

function prefillResumeForm() {
  if (!els.resumeRole.value.trim() && state.profile.targetRole) els.resumeRole.value = state.profile.targetRole;
}

function setResumeError(message) {
  els.resumeError.textContent = message || '';
  els.resumeError.hidden = !message;
}

function setResumeTab(tab) {
  state.resumeTab = tab === 'text' ? 'text' : 'file';
  $$('.mini-tab', els.resumeView).forEach((button) => {
    const active = button.dataset.resumeTab === state.resumeTab;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', String(active));
  });
  els.resumePanelFile.hidden = state.resumeTab !== 'file';
  els.resumePanelText.hidden = state.resumeTab !== 'text';
  setResumeError('');
}

function resetResumeDropzone() {
  els.resumeDropzone.classList.remove('has-file', 'dragover');
  els.resumeFileLabel.innerHTML = 'Drop your resume here, or <span>browse</span>';
  els.resumeFileHint.textContent = 'PDF · TXT · MD · up to 8 MB. We do not save your resume on the server.';
}

function setSelectedResumeFile(file) {
  if (!file) return;
  const extension = String(file.name || '').split('.').pop().toLowerCase();
  if (!ALLOWED_FILE_EXTENSIONS.includes(extension)) {
    state.resumeFile = null;
    els.resumeFile.value = '';
    resetResumeDropzone();
    setResumeError('That file type is not supported. Choose a PDF, TXT, or MD file.');
    return;
  }
  if (file.size > MAX_FILE_BYTES) {
    state.resumeFile = null;
    els.resumeFile.value = '';
    resetResumeDropzone();
    setResumeError('That file is too large. The limit is 8 MB.');
    return;
  }
  setResumeError('');
  state.resumeFile = file;
  els.resumeDropzone.classList.add('has-file');
  els.resumeFileLabel.textContent = file.name;
  els.resumeFileHint.textContent = `${formatBytes(file.size)} · click or drop to change`;
}

function resumeReportInner(review) {
  const target = review.target && typeof review.target === 'object' ? review.target : {};
  const score = clampPercent(review.atsScore);
  const breakdown = Array.isArray(review.breakdown) ? review.breakdown : [];
  const matched = safeStrings(review.matchedKeywords, 20);
  const missing = safeStrings(review.missingKeywords, 20);
  const issues = Array.isArray(review.issues) ? review.issues : [];
  const rewrites = Array.isArray(review.rewrites) ? review.rewrites : [];
  const sections = Array.isArray(review.sectionFeedback) ? review.sectionFeedback : [];
  const tags = [target.role || '', target.company || ''].filter(Boolean)
    .map((text) => `<span class="tag">${escapeHtml(String(text))}</span>`).join('');

  const breakdownHtml = breakdown.map((item) => {
    const value = clampPercent(item?.score);
    const weight = Math.round((Number(item?.weight) || 0) * 100);
    return `<div class="dim-row">
        <div class="dim-head"><span class="dim-name">${escapeHtml(String(item?.label || ''))}<small>${weight}% of score</small></span><span class="dim-score">${Math.round(value)}<small>/100</small></span></div>
        <div class="dim-track"><span style="width:${value}%"></span></div>
        ${item?.note ? `<p class="dim-note">${escapeHtml(String(item.note))}</p>` : ''}
      </div>`;
  }).join('');

  const chipsHtml = (list, kind) => list.map((keyword) => `<span class="keyword-chip ${kind}"><svg class="icon"><use href="#i-${kind === 'matched' ? 'check' : 'plus'}"/></svg>${escapeHtml(keyword)}</span>`).join('');

  const issuesHtml = issues.map((issue) => {
    const severity = ['high', 'medium', 'low'].includes(issue?.severity) ? issue.severity : 'medium';
    const severityLabel = severity === 'high' ? 'High priority' : severity === 'medium' ? 'Medium priority' : 'Low priority';
    const evidence = String(issue?.evidence || '').trim();
    const evidenceLabel = evidence.toLowerCase() === 'not found' ? 'Evidence' : 'In your resume';
    return `<article class="issue-card sev-${severity}">
        <div class="issue-head"><span class="sev-badge sev-${severity}">${severityLabel}</span><span class="area-badge">${escapeHtml(String(issue?.area || 'General'))}</span></div>
        <p class="issue-problem">${escapeHtml(String(issue?.problem || ''))}</p>
        ${issue?.fix ? `<p class="issue-fix"><strong>Fix:</strong> ${escapeHtml(String(issue.fix))}</p>` : ''}
        ${evidence ? `<div class="issue-evidence"><span>${evidenceLabel}</span>${escapeHtml(evidence)}</div>` : ''}
      </article>`;
  }).join('');

  const rewritesHtml = rewrites.map((item) => {
    const after = String(item?.after || '').trim();
    if (!after) return '';
    const before = String(item?.before || '').trim();
    return `<article class="rewrite-card">
        ${before ? `<div class="rewrite-block rewrite-before"><span>Before</span>${escapeHtml(before)}</div>` : ''}
        <div class="rewrite-block rewrite-after"><span>${before ? 'After' : 'Add this'}</span>${escapeHtml(after)}</div>
        ${item?.why ? `<p class="rewrite-why"><strong>Why:</strong> ${escapeHtml(String(item.why))}</p>` : ''}
      </article>`;
  }).join('');

  const sectionsHtml = sections.map((item) => {
    const rating = ['strong', 'ok', 'weak', 'missing'].includes(item?.rating) ? item.rating : 'ok';
    const ratingLabel = rating.charAt(0).toUpperCase() + rating.slice(1);
    return `<article class="section-feedback-item">
        <div class="section-feedback-top"><strong>${escapeHtml(String(item?.section || 'Section'))}</strong><span class="section-rating ${rating}">${ratingLabel}</span></div>
        <p>${escapeHtml(String(item?.feedback || ''))}</p>
      </article>`;
  }).join('');

  const hasJobDescription = Boolean(target.hasJobDescription);
  const targetNote = hasJobDescription
    ? 'Compared with the job description you provided. This is an estimate, not an official ATS result.'
    : 'No job description was added, so this review uses typical requirements for the role. Add a job description for a company-specific score.';

  return `<div class="report-hero">
      <div class="score-ring tone-${scoreTone(score)}" style="--score:${score}">
        <div><strong>${Math.round(score)}</strong><span>/ 100</span></div>
      </div>
      <div class="report-hero-copy">
        <span class="eyebrow"><span class="eyebrow-dot"></span> Estimated ATS match</span>
        <h1>${escapeHtml(String(review.verdict || 'Resume review'))}</h1>
        ${tags ? `<div class="tag-row">${tags}</div>` : ''}
        <p class="report-summary">${escapeHtml(String(review.summary || ''))}</p>
        <p class="score-note">${targetNote}</p>
      </div>
    </div>
    <div class="report-grid">
      <section class="report-card">
        <h2>How the score is built</h2>
        ${breakdownHtml || '<p class="empty-note">No breakdown was saved.</p>'}
      </section>
      <section class="report-card">
        <h2>Keywords</h2>
        <div class="keyword-group">
          <h3>Found in your resume (${matched.length})</h3>
          ${matched.length ? `<div class="keyword-chips">${chipsHtml(matched, 'matched')}</div>` : '<p class="empty-note">No matching keywords were listed.</p>'}
        </div>
        <div class="keyword-group">
          <h3>Missing or weak (${missing.length})</h3>
          ${missing.length ? `<div class="keyword-chips">${chipsHtml(missing, 'missing')}</div>` : '<p class="empty-note">No major keyword gaps were listed.</p>'}
        </div>
      </section>
    </div>
    ${issues.length ? `<section class="report-card"><h2>Priority fixes</h2><div class="issue-list">${issuesHtml}</div></section>` : ''}
    ${rewritesHtml ? `<section class="report-card"><h2>Stronger bullet rewrites</h2><div class="rewrite-list">${rewritesHtml}</div></section>` : ''}
    ${sectionsHtml ? `<section class="report-card"><h2>Section feedback</h2><div class="section-feedback-grid">${sectionsHtml}</div></section>` : ''}
    <section class="report-card advice-card">
      <h2>Final advice</h2>
      <p>${escapeHtml(String(review.finalAdvice || ''))}</p>
    </section>
    <div class="report-actions">
      <button class="btn btn-primary" id="resumeAgainBtn" type="button"><svg class="icon"><use href="#i-upload"/></svg> Review another resume</button>
    </div>`;
}

function renderResume() {
  const hasResult = Boolean(state.resume);
  els.resumeSetup.hidden = hasResult;
  els.resumeResult.hidden = !hasResult;
  if (!hasResult) {
    prefillResumeForm();
    return;
  }
  els.resumeResult.innerHTML = `<div class="coach-inner">${resumeReportInner(state.resume.review || {})}</div>`;
}

function resetResumeForNew() {
  const previousTarget = state.resume?.target || state.resume?.review?.target || null;
  state.resume = null;
  state.resumeFile = null;
  els.resumeFile.value = '';
  els.resumePaste.value = '';
  resetResumeDropzone();
  setResumeError('');
  if (previousTarget) {
    if (typeof previousTarget.role === 'string') els.resumeRole.value = previousTarget.role;
    if (typeof previousTarget.company === 'string') els.resumeCompany.value = previousTarget.company;
    if (typeof previousTarget.jobDescription === 'string') els.resumeJobDescription.value = previousTarget.jobDescription;
  }
  persistResume();
  renderResume();
  scrollModeTop(els.resumeView);
}

async function submitResumeForm(event) {
  event.preventDefault();
  if (state.resumeBusy) return;
  setResumeError('');

  const role = els.resumeRole.value.trim();
  if (role.length < 2) {
    setResumeError('Add the role or domain you are targeting.');
    els.resumeRole.focus();
    return;
  }
  const company = els.resumeCompany.value.trim();
  const jobDescription = els.resumeJobDescription.value.trim();
  let pastedResume = '';

  const formData = new FormData();
  formData.append('role', role);
  formData.append('company', company);
  formData.append('jobDescription', jobDescription);

  if (state.resumeTab === 'file') {
    if (!state.resumeFile) {
      setResumeError('Choose a PDF, TXT, or MD resume first, or switch to Paste text.');
      return;
    }
    formData.append('resume', state.resumeFile);
  } else {
    pastedResume = els.resumePaste.value.trim();
    if (pastedResume.length < 100) {
      setResumeError('Paste your full resume text (at least a few lines) so the review is useful.');
      els.resumePaste.focus();
      return;
    }
    if (pastedResume.length > MAX_RESUME_CHARS) {
      setResumeError(`That resume text is too long. The limit is ${MAX_RESUME_CHARS.toLocaleString()} characters.`);
      return;
    }
    formData.append('resumeText', pastedResume);
  }

  if (!state.status.configured) {
    setResumeError(`The AI model is not connected yet. Add a real ${keyName()} to .env, restart the server, then try again.`);
    return;
  }

  readProfile();
  saveProfile();
  formData.append('profile', JSON.stringify(state.profile));
  state.resumeBusy = true;
  setButtonBusy(els.resumeSubmitBtn, true, 'Reading resume and checking fit…');

  try {
    const data = await api('/api/resume/review', { method: 'POST', body: formData });
    const review = data?.review;
    if (!review || typeof review !== 'object') throw new Error('The resume review did not come back. Try again.');
    state.resume = {
      review,
      target: { role, company, jobDescription },
      savedAt: Date.now()
    };
    state.resumeBusy = false;
    state.resumeFile = null;
    els.resumeFile.value = '';
    els.resumePaste.value = '';
    resetResumeDropzone();
    setButtonBusy(els.resumeSubmitBtn, false);
    persistResume();
    renderResume();
    scrollModeTop(els.resumeView);
  } catch (error) {
    state.resumeBusy = false;
    setButtonBusy(els.resumeSubmitBtn, false);
    if (error.code === 'NOT_CONFIGURED') await loadStatus();
    setResumeError(friendlyError(error, 'Could not review that resume. Try again.'));
  }
}

/* ---------- Event wiring ---------- */

function bindEvents() {
  // Account
  if (els.logoutBtn) els.logoutBtn.addEventListener('click', logout);

  // Profile
  els.profileForm.addEventListener('submit', (event) => event.preventDefault());
  for (const id of Object.values(PROFILE_FIELDS)) {
    const el = document.getElementById(id);
    if (!el) continue;
    el.addEventListener('input', scheduleProfileSave);
    el.addEventListener('change', scheduleProfileSave);
  }

  // Navigation and drawers
  els.menuBtn.addEventListener('click', () => openDrawer('sidebar'));
  els.sidebarCloseBtn.addEventListener('click', closeDrawers);
  els.libraryBtn.addEventListener('click', () => openDrawer('library'));
  els.closeLibraryBtn.addEventListener('click', closeDrawers);
  els.scrim.addEventListener('click', closeDrawers);
  els.sidebarAddBtn.addEventListener('click', () => { closeDrawers(); openSourceModal(); });
  els.addSourceBtn.addEventListener('click', openSourceModal);
  els.newChatBtn.addEventListener('click', newChat);

  // Tool modes
  els.modeTabs.forEach((tab) => {
    tab.addEventListener('click', () => setMode(tab.dataset.mode));
  });

  // Interview practice
  els.interviewForm.addEventListener('submit', startInterview);
  els.interviewForm.addEventListener('input', () => { if (!els.interviewError.hidden) showInterviewError(''); });
  els.interviewStage.addEventListener('submit', (event) => {
    if (event.target.id === 'interviewAnswerForm') submitInterviewAnswer(event);
  });
  els.interviewStage.addEventListener('input', (event) => {
    if (event.target.id !== 'interviewAnswer') return;
    state.interviewDraft = event.target.value;
    const counter = $('#interviewCharCount', els.interviewStage);
    if (counter) counter.textContent = `${event.target.value.length.toLocaleString()} characters`;
  });
  els.interviewStage.addEventListener('click', (event) => {
    if (event.target.closest('#voiceSpeakBtn')) { speakCurrentQuestion(); return; }
    if (event.target.closest('#voiceListenBtn')) { startVoiceListening(); return; }
    if (event.target.closest('#voiceStopBtn')) { stopVoiceListening(); return; }
    if (event.target.closest('#voiceDoneBtn')) { doneSpeaking(); return; }
    if (event.target.closest('#interviewQuitBtn')) { quitInterview(); return; }
    if (event.target.closest('#reportEmailBtn')) { resendReportEmail(); return; }
    if (event.target.closest('#interviewRetakeBtn')) { practiceAgain(); return; }
    if (event.target.closest('#interviewNewSetupBtn')) showInterviewSetupFromReport();
  });

  // Resume review
  els.resumeForm.addEventListener('submit', submitResumeForm);
  els.resumeForm.addEventListener('input', () => { if (!els.resumeError.hidden) setResumeError(''); });
  els.resumeView.addEventListener('click', (event) => {
    const tab = event.target.closest('.mini-tab[data-resume-tab]');
    if (tab) { setResumeTab(tab.dataset.resumeTab); return; }
    if (event.target.closest('#resumeAgainBtn')) resetResumeForNew();
  });
  els.resumeView.addEventListener('change', (event) => {
    if (event.target.id !== 'resumeFile') return;
    const file = event.target.files?.[0];
    if (file) setSelectedResumeFile(file);
  });
  for (const name of ['dragenter', 'dragover']) {
    els.resumeDropzone.addEventListener(name, (event) => {
      event.preventDefault();
      els.resumeDropzone.classList.add('dragover');
    });
  }
  for (const name of ['dragleave', 'dragend']) {
    els.resumeDropzone.addEventListener(name, () => els.resumeDropzone.classList.remove('dragover'));
  }
  els.resumeDropzone.addEventListener('drop', (event) => {
    event.preventDefault();
    els.resumeDropzone.classList.remove('dragover');
    const file = event.dataTransfer?.files?.[0];
    if (file) setSelectedResumeFile(file);
  });

  window.addEventListener('resize', () => {
    if (window.innerWidth > 1240) closeDrawers();
    else if (window.innerWidth > 920) {
      els.body.classList.remove('sidebar-open');
      updateScrim();
    }
  });

  // Chat
  els.composer.addEventListener('submit', (event) => {
    event.preventDefault();
    sendMessage(els.promptInput.value);
  });
  els.promptInput.addEventListener('input', syncTextarea);
  els.promptInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      if (!state.busy) els.composer.requestSubmit();
    }
  });
  els.starters.addEventListener('click', (event) => {
    const card = event.target.closest('.starter-card');
    if (!card || card.disabled) return;
    if (card.dataset.openMode) {
      setMode(card.dataset.openMode);
      return;
    }
    sendMessage(card.dataset.prompt || '');
  });
  els.messages.addEventListener('click', handleMessageClick);
  els.recheckBtn.addEventListener('click', recheckConnection);

  // Library
  els.docList.addEventListener('click', (event) => {
    const deleteButton = event.target.closest('[data-delete-doc]');
    if (deleteButton) {
      deleteDocument(deleteButton.dataset.deleteDoc);
      return;
    }
    const restoreButton = event.target.closest('#restoreBtn');
    if (restoreButton) {
      restoreStarterDocs(restoreButton);
      return;
    }
    if (event.target.closest('#retryDocsBtn')) loadDocuments();
  });

  // Source modal
  els.closeSourceModalBtn.addEventListener('click', closeSourceModal);
  els.cancelSourceModalBtn.addEventListener('click', closeSourceModal);
  els.sourceModal.addEventListener('mousedown', (event) => {
    if (event.target === els.sourceModal) closeSourceModal();
  });
  $$('.tab', els.sourceModal).forEach((button) => {
    button.addEventListener('click', () => setActiveTab(button.dataset.tab));
  });
  els.sourceForm.addEventListener('submit', submitSourceForm);
  els.fileInput.addEventListener('change', () => {
    const file = els.fileInput.files?.[0];
    if (file) setSelectedFile(file);
  });
  for (const name of ['dragenter', 'dragover']) {
    els.dropzone.addEventListener(name, (event) => {
      event.preventDefault();
      els.dropzone.classList.add('dragover');
    });
  }
  for (const name of ['dragleave', 'dragend']) {
    els.dropzone.addEventListener(name, () => els.dropzone.classList.remove('dragover'));
  }
  els.dropzone.addEventListener('drop', (event) => {
    event.preventDefault();
    els.dropzone.classList.remove('dragover');
    const file = event.dataTransfer?.files?.[0];
    if (file) setSelectedFile(file);
  });

  // Cite modal
  els.closeCiteModalBtn.addEventListener('click', closeCiteModal);
  els.citeModal.addEventListener('mousedown', (event) => {
    if (event.target === els.citeModal) closeCiteModal();
  });

  // Keyboard
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (!els.citeModal.hidden) {
      closeCiteModal();
      return;
    }
    if (!els.sourceModal.hidden) {
      closeSourceModal();
      return;
    }
    closeDrawers();
  });
}

/* ---------- Start ---------- */

async function init() {
  bindEvents();
  const ready = await initAccount();
  if (!ready) return;

  loadProfileUI();
  loadStoredMessages();
  renderStoredMessages();
  updateEmptyState();
  syncTextarea();
  state.interview = loadStoredInterview();
  if (window.CC_SMART_INTERVIEW) {
    state.interviewVoiceMode = Boolean(state.voiceSupported);
  } else if (state.interview) {
    state.interviewVoiceMode = Boolean(state.interview.voiceMode);
  } else {
    state.interviewVoiceMode = Boolean(state.voiceSupported);
  }
  state.interviewBusy = false;
  state.reportEmailBusy = false;
  state.resume = loadStoredResume();
  state.mode = window.CC_SMART_INTERVIEW ? 'interview' : loadStoredMode();
  prefillInterviewForm();
  prefillResumeForm();
  renderInterview();
  renderResume();
  setMode(state.mode, { persist: false });

  await loadStatus();
  await loadDocuments();

  if (state.mode === 'chat' && state.messages.length) scrollToBottom(true);
  else if (state.mode === 'interview' && state.interview) {
    if (state.interview.report) scrollModeTop(els.interviewView);
    else scrollModeToBottom(els.interviewView, true);
  }
}

init();
