import { createHash } from 'node:crypto';

export const CHUNK_VERSION = 'paragraph-window-v1';
export const DEFAULT_CHUNK_CHARS = 350;
export const DEFAULT_OVERLAP_CHARS = 50;
export const hash = value => createHash('sha256').update(value).digest('hex');

// Offsets are JavaScript UTF-16 offsets in the *sanitized* source. Never split a
// surrogate pair; retaining the exact substring makes provenance reproducible.
function boundary(source, offset) {
  if (offset > 0 && offset < source.length && /[\uDC00-\uDFFF]/u.test(source[offset]) && /[\uD800-\uDBFF]/u.test(source[offset - 1])) return offset - 1;
  return offset;
}

export function chunkText(source, { maxChars = DEFAULT_CHUNK_CHARS, overlapChars = DEFAULT_OVERLAP_CHARS } = {}) {
  if (typeof source !== 'string') throw new TypeError('Chunk source must be text');
  if (!Number.isInteger(maxChars) || maxChars < 32 || maxChars > 4000 || !Number.isInteger(overlapChars) || overlapChars < 0 || overlapChars >= maxChars / 2) throw new RangeError('Invalid chunk budget');
  const result = [];
  let start = 0;
  while (start < source.length) {
    const hardEnd = boundary(source, Math.min(source.length, start + maxChars));
    let end = hardEnd;
    if (hardEnd < source.length) {
      const minimum = start + Math.floor(maxChars * 0.6);
      // Prefer paragraph/line boundaries, then sentences, within the latter part
      // of a window. Long code lines still use the hard character budget.
      const lineEnd = source.lastIndexOf('\n', hardEnd - 1) + 1;
      if (lineEnd >= minimum) end = lineEnd;
      else {
        for (let offset = hardEnd - 1; offset >= minimum; offset--) {
          if (/[。！？.!?；;]/u.test(source[offset])) { end = offset + 1; break; }
        }
      }
    }
    const content = source.slice(start, end);
    if (content.trim()) result.push({ ordinal: result.length, start, end, text: content });
    if (end === source.length) break;
    start = Math.max(start + 1, boundary(source, end - overlapChars));
  }
  return result;
}

export function makeChunks(note, { sanitize = value => value, policyVersion = 'none' } = {}) {
  // Redact whole sources before chunking. Redacting each chunk independently
  // would leak a credential/private key split across a chunk boundary.
  const title = sanitize(note.title);
  const content = sanitize(note.content);
  const sourceField = content.trim() ? 'content' : 'title';
  const source = sourceField === 'content' ? content : title;
  const chunks = chunkText(source).map(chunk => {
    const input = title.slice(0, boundary(title, 80)) + '\n' + chunk.text;
    const contentHash = hash(chunk.text);
    return {
      ...chunk, sourceField, contentHash, input, inputHash: hash(input),
      id: 'chunk_' + hash(JSON.stringify([note.id, note.version, policyVersion, CHUNK_VERSION, chunk.ordinal, contentHash, hash(input)])),
    };
  });
  return { title, chunks, contentHash: hash(JSON.stringify([title, content, CHUNK_VERSION, policyVersion])) };
}

const stopWords = new Set(['的', '了', '是', '我', '你', '请', '如何', '什么', '一下', '解释', '为什么', '怎么', '怎样', '这个', '一个', '关于', '可以', '笔记', '内容', 'the', 'and', 'for', 'with', 'what', 'how', 'are']);
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });

export function keywords(value) {
  return [...new Set([...segmenter.segment(value.toLowerCase())]
    .filter(part => part.isWordLike && part.segment.length > 1 && !stopWords.has(part.segment))
    .map(part => part.segment))].slice(0, 32);
}

export function keywordScore(title, content, tokens) {
  const lowerTitle = title.toLowerCase();
  const lowerContent = content.toLowerCase();
  let score = 0;
  for (const token of tokens) {
    if (lowerTitle.includes(token)) score += 4;
    let from = 0;
    for (let matches = 0; matches < 3; matches++) {
      const index = lowerContent.indexOf(token, from);
      if (index < 0) break;
      score += 1;
      from = index + token.length;
    }
  }
  return score;
}
