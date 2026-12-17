const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'been', 'being', 'but', 'by', 'can',
  'could', 'did', 'do', 'does', 'doing', 'for', 'from', 'had', 'has', 'have',
  'having', 'he', 'her', 'here', 'hers', 'him', 'his', 'how', 'i', 'if', 'in',
  'into', 'is', 'it', 'its', 'itself', 'just', 'me', 'more', 'most', 'my', 'no',
  'nor', 'not', 'of', 'on', 'once', 'only', 'or', 'other', 'our', 'ours', 'out',
  'over', 'own', 'same', 'she', 'should', 'so', 'some', 'such', 'than', 'that',
  'the', 'their', 'theirs', 'them', 'then', 'there', 'these', 'they', 'this',
  'those', 'through', 'to', 'too', 'under', 'until', 'up', 'very', 'was', 'we',
  'were', 'what', 'when', 'where', 'which', 'while', 'who', 'whom', 'why', 'will',
  'with', 'would', 'you', 'your', 'yours', 'about', 'also', 'all', 'any', 'am'
]);

/**
 * Convert text into useful search terms. A small stemmer lets "internships"
 * match "internship" without pulling in a heavy NLP library.
 */
export function tokenize(text) {
  const raw = String(text || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .split(/[^a-z0-9+#.]+/)
    .map((word) => word.replace(/^\.+|\.+$/g, ''))
    .filter(Boolean);

  const tokens = [];
  for (const word of raw) {
    if (word.length < 2 || STOP_WORDS.has(word)) continue;
    tokens.push(word);
    if (word.length > 4) {
      const stem = word.replace(/(?:ing|edly|ed|es|s)$/, '');
      if (stem.length >= 3 && stem !== word) tokens.push(stem);
    }
  }
  return tokens;
}

function takeTail(text, maxChars) {
  if (maxChars <= 0 || text.length <= maxChars) return text.trim();
  const sliced = text.slice(-maxChars);
  const firstSpace = sliced.search(/\s/);
  return firstSpace === -1 ? sliced.trim() : sliced.slice(firstSpace + 1).trim();
}

function splitLongParagraph(paragraph, maxChars) {
  if (paragraph.length <= maxChars) return [paragraph];
  const sentences = paragraph.split(/(?<=[.!?])\s+/);
  const pieces = [];
  let current = '';
  for (const sentence of sentences) {
    if (sentence.length > maxChars) {
      if (current) {
        pieces.push(current.trim());
        current = '';
      }
      let rest = sentence;
      while (rest.length > maxChars) {
        let cut = rest.lastIndexOf(' ', maxChars);
        if (cut < maxChars * 0.5) cut = maxChars;
        pieces.push(rest.slice(0, cut).trim());
        rest = rest.slice(cut).trim();
      }
      if (rest) current = rest;
      continue;
    }
    const next = current ? `${current} ${sentence}` : sentence;
    if (next.length > maxChars) {
      if (current) pieces.push(current.trim());
      current = sentence;
    } else {
      current = next;
    }
  }
  if (current.trim()) pieces.push(current.trim());
  return pieces;
}

/**
 * Split a document into overlapping passages that keep whole paragraphs
 * together when possible.
 */
export function chunkText(text, { maxChars = 950, overlap = 140 } = {}) {
  const clean = String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/\u0000/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (!clean) return [];

  const units = clean
    .split(/\n\s*\n/)
    .map((part) => part.replace(/\n+/g, ' ').trim())
    .filter(Boolean)
    .flatMap((part) => splitLongParagraph(part, maxChars));

  const chunks = [];
  let current = '';

  for (const unit of units) {
    if (!current) {
      current = unit;
      continue;
    }
    if (current.length + unit.length + 2 <= maxChars) {
      current += `\n\n${unit}`;
      continue;
    }
    chunks.push(current.trim());
    const tail = takeTail(current, overlap);
    current = tail && tail.length + unit.length + 2 <= maxChars ? `${tail}\n\n${unit}` : unit;
  }
  if (current.trim()) chunks.push(current.trim());

  return chunks.filter((chunk) => chunk.length >= 20);
}

export function cosineSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length === 0 || a.length !== b.length) {
    return 0;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/**
 * Rank chunks with BM25. Returns normalized scores in insertion order.
 */
export function lexicalScores(chunks, query) {
  const queryTokens = tokenize(query);
  const terms = [...new Set(queryTokens)];
  if (!terms.length || !chunks.length) return new Map();

  const k1 = 1.5;
  const b = 0.75;
  const documents = chunks.map((chunk) => {
    const tokens = tokenize(chunk.text);
    const frequencies = new Map();
    for (const token of tokens) frequencies.set(token, (frequencies.get(token) || 0) + 1);
    return { frequencies, length: tokens.length };
  });

  const totalLength = documents.reduce((sum, doc) => sum + doc.length, 0);
  const averageLength = totalLength / documents.length || 1;
  const documentFrequency = new Map();
  for (const term of terms) {
    documentFrequency.set(term, documents.filter((doc) => doc.frequencies.has(term)).length);
  }

  const queryCounts = new Map();
  for (const token of queryTokens) queryCounts.set(token, (queryCounts.get(token) || 0) + 1);

  const rawScores = documents.map((doc) => {
    let score = 0;
    for (const term of terms) {
      const frequency = doc.frequencies.get(term) || 0;
      if (!frequency) continue;
      const df = documentFrequency.get(term) || 0;
      const idf = Math.log(1 + (documents.length - df + 0.5) / (df + 0.5));
      const weight = 1 + Math.log(queryCounts.get(term) || 1);
      const numerator = frequency * (k1 + 1);
      const denominator = frequency + k1 * (1 - b + b * (doc.length / averageLength || 1));
      score += weight * idf * (numerator / denominator);
    }
    return score;
  });

  const maxScore = Math.max(...rawScores, 0);
  const scores = new Map();
  if (maxScore <= 0) return scores;
  chunks.forEach((chunk, index) => scores.set(chunk.id, rawScores[index] / maxScore));
  return scores;
}

/**
 * Retrieve the best passages, then group them by document so the answer can
 * cite a clean list of sources.
 */
export function retrieveContext(docs, query, queryEmbedding, options = {}) {
  const { topChunks = 8, maxDocs = 4, maxContextChars = 8000 } = options;
  const allChunks = [];
  for (const doc of docs) {
    for (const chunk of doc.chunks || []) {
      allChunks.push({ ...chunk, documentId: doc.id, documentTitle: doc.title });
    }
  }
  if (!allChunks.length) return { sources: [], contextBlocks: [], mode: 'none' };

  const keywordScores = lexicalScores(allChunks, query);
  const hasQueryEmbedding = Array.isArray(queryEmbedding) && queryEmbedding.length > 0;
  let semanticAvailable = false;

  const queryTerms = new Set(tokenize(query));
  const titleBoostCache = new Map();
  const titleBoostFor = (title) => {
    if (titleBoostCache.has(title)) return titleBoostCache.get(title);
    let overlap = 0;
    for (const term of new Set(tokenize(title))) {
      if (queryTerms.has(term)) overlap += 1;
    }
    const boost = Math.min(0.18, 0.1 * overlap);
    titleBoostCache.set(title, boost);
    return boost;
  };

  const scored = [];
  for (const chunk of allChunks) {
    const keyword = keywordScores.get(chunk.id) || 0;
    const hasEmbedding = hasQueryEmbedding && Array.isArray(chunk.embedding) && chunk.embedding.length > 0;
    const semantic = hasEmbedding ? Math.max(0, cosineSimilarity(queryEmbedding, chunk.embedding)) : 0;
    if (hasEmbedding) semanticAvailable = true;
    const titleBoost = titleBoostFor(chunk.documentTitle || '');

    let score;
    let keep;
    if (hasEmbedding) {
      score = 0.58 * semantic + 0.42 * keyword + titleBoost;
      // Give the strongest exact-term match an anchor so noisy semantic scores
      // cannot push the most relevant source out of the result set.
      if (keyword >= 0.85) score += 0.12;
      keep = semantic >= 0.28 || keyword >= 0.12 || titleBoost > 0;
    } else {
      score = keyword + titleBoost;
      keep = keyword >= 0.08 || titleBoost > 0;
    }
    if (keep && score > 0) scored.push({ ...chunk, keyword, semantic, score });
  }

  scored.sort((a, b) => b.score - a.score);

  const grouped = new Map();
  for (const chunk of scored) {
    if (!grouped.has(chunk.documentId)) {
      if (grouped.size >= maxDocs) continue;
      grouped.set(chunk.documentId, { documentId: chunk.documentId, title: chunk.documentTitle, chunks: [], bestScore: chunk.score });
    }
    const group = grouped.get(chunk.documentId);
    group.chunks.push(chunk);
  }

  const sources = [];
  const contextBlocks = [];
  let contextChars = 0;

  for (const group of grouped.values()) {
    const selected = [];
    for (const chunk of group.chunks) {
      if (selected.length >= 2) break;
      if (contextChars + chunk.text.length > maxContextChars && selected.length > 0) break;
      selected.push(chunk);
      contextChars += chunk.text.length;
    }
    if (!selected.length) continue;

    const index = sources.length + 1;
    const snippet = selected[0].text.replace(/\s+/g, ' ').trim().slice(0, 280);
    sources.push({
      index,
      documentId: group.documentId,
      title: group.title,
      snippet: snippet.length === 280 ? `${snippet.slice(0, 277)}...` : snippet,
      score: Number(group.bestScore.toFixed(3))
    });
    contextBlocks.push({
      index,
      title: group.title,
      text: selected.map((chunk) => chunk.text).join('\n\n')
    });
  }

  return {
    sources,
    contextBlocks,
    mode: semanticAvailable ? (scored.some((chunk) => chunk.keyword > 0) ? 'hybrid' : 'semantic') : 'keyword'
  };
}
