const { parsePageDescription } = require('@poneglyph/shared/page-description');
const { logger } = require('./logger');
const { VALIDATED_BUBBLE_STATUS } = require('./publicMedia');

// Bump when buildPageEmbeddingText changes: pages.embedding_text_version records which text
// produced the Voyage and Gemini vectors. Version 1 is every vector older than the validated dialogues.
const EMBEDDING_TEXT_VERSION = 2;

function normalizeText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

// Reads a stored description: an object, a legacy JSON string or a legacy plain text.
function parseDescription(description) {
  if (!description) return {};
  if (typeof description === 'object') return description;
  const text = String(description);
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object') return parsed;
  } catch {
    if (text.trimStart().startsWith('{')) logger.warn('page_description_malformed', { length: text.length });
  }
  return { content: text };
}

// Validates a description received from a client before it is stored as a jsonb object.
function normalizePageDescription(value) {
  let description = value;
  if (typeof value === 'string') {
    try {
      description = JSON.parse(value);
    } catch {
      throw new Error('Description invalide : JSON attendu.');
    }
  }
  return parsePageDescription({
    content: description?.content,
    metadata: {
      arc: description?.metadata?.arc ?? '',
      characters: description?.metadata?.characters ?? [],
    },
  });
}

function buildPageEmbeddingText({ description, bulles } = {}) {
  const { content, metadata } = parseDescription(description);
  const parts = [];

  if (content) parts.push(content);
  if (metadata?.arc) parts.push(`Arc: ${metadata.arc}`);
  if (Array.isArray(metadata?.characters) && metadata.characters.length) {
    parts.push(`Personnages: ${metadata.characters.join(', ')}`);
  }

  const dialogues = (bulles || [])
    .filter((bubble) => bubble.texte_propose && bubble.statut === VALIDATED_BUBBLE_STATUS)
    .sort((left, right) => (left.order ?? Infinity) - (right.order ?? Infinity) || 0)
    .map((bubble) => bubble.texte_propose)
    .join(' ');
  if (dialogues) parts.push(`Dialogues: ${dialogues}`);

  return normalizeText(parts.join(' '));
}

module.exports = {
  EMBEDDING_TEXT_VERSION,
  buildPageEmbeddingText,
  normalizePageDescription,
  parseDescription,
};
