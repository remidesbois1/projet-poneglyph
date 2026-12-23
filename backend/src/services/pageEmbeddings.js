const { EMBEDDING_TEXT_VERSION } = require('../utils/pageEmbeddingText');
const { generateF2llmEmbedding, isF2llmInstalled } = require('../utils/f2llmClient');
const { generateGeminiEmbedding } = require('../utils/geminiClient');
const { generateVoyageEmbedding } = require('../utils/voyageClient');
const { logger } = require('../utils/logger');

const EMBEDDING_PROVIDERS = {
  voyage: {
    label: 'Voyage',
    column: 'embedding_voyage',
    dimension: 1024,
    delayMs: 500,
    isAvailable: () => Boolean(process.env.VOYAGE_API_KEY),
    generate: (text, _imageRef, signal) => generateVoyageEmbedding(text, 'document', { signal }),
  },
  gemini: {
    label: 'Gemini',
    column: 'embedding_gemini',
    dimension: 3072,
    delayMs: 1_000,
    isAvailable: () => Boolean(process.env.GOOGLE_API_KEY),
    // Without the image, a text-only vector would silently replace a multimodal one.
    generate: (text, imageRef, signal) => generateGeminiEmbedding(text, 'RETRIEVAL_DOCUMENT', imageRef || null, {
      requireImage: Boolean(imageRef),
      signal,
    }),
  },
  f2llm: {
    label: 'F2LLM',
    column: 'embedding_f2llm',
    dimension: 640,
    delayMs: 0,
    isAvailable: isF2llmInstalled,
    generate: (text) => generateF2llmEmbedding(text, 'document'),
  },
};

// pages.embedding_text_version describes these two vectors. F2LLM is optional and not tracked.
const VERSIONED_COLUMNS = [EMBEDDING_PROVIDERS.voyage.column, EMBEDDING_PROVIDERS.gemini.column];

function isValidEmbedding(embedding, dimension) {
  return Array.isArray(embedding) && embedding.length === dimension
    && embedding.every((value) => typeof value === 'number' && Number.isFinite(value))
    && embedding.some((value) => value !== 0);
}

async function generatePageVector(providerName, text, imageRef, { signal } = {}) {
  const provider = EMBEDDING_PROVIDERS[providerName];
  const embedding = await provider.generate(text, imageRef, signal);
  if (!isValidEmbedding(embedding, provider.dimension)) {
    const error = new Error(`Invalid ${provider.label} embedding.`);
    error.code = 'INVALID_EMBEDDING';
    throw error;
  }
  return embedding;
}

function isMissingTextVersionColumn(error) {
  return ['42703', 'PGRST204'].includes(error?.code) && /embedding_text_version/.test(error.message || '');
}

// Runs an update of `pages`, and runs it again without the version when the column is absent.
// Removable once 2026-12-23_04_integrity.sql is applied.
async function updateWithTextVersion(values, run) {
  const result = await run(values);
  if (!isMissingTextVersionColumn(result.error)) return result;
  const { embedding_text_version: _version, ...supported } = values;
  return run(supported);
}

// Publishes vectors, and optionally the description they come from, in one UPDATE.
// Returns false when the page no longer matches `where`. A missing vector is never written as null.
async function savePageVectors(db, pageId, vectors, { description, provenance, where = (query) => query } = {}) {
  const written = VERSIONED_COLUMNS.filter((column) => vectors[column]);
  const values = { ...(description ? { description } : {}), ...vectors, ...provenance };
  if (written.length === VERSIONED_COLUMNS.length) values.embedding_text_version = EMBEDDING_TEXT_VERSION;
  // The vector that could not be recomputed describes the old text: hand the page to reembed_pages.js.
  else if (description) values.embedding_text_version = null;

  const { data, error } = await updateWithTextVersion(values, (payload) => (
    where(db.from('pages').update(payload).eq('id', pageId)).select('id').maybeSingle()
  ));
  if (error) throw error;
  if (!data) return false;

  if (!description && written.length === 1) {
    // One new vector makes the page current only when no older vector stays beside it.
    const otherColumn = VERSIONED_COLUMNS.find((column) => column !== written[0]);
    const { error: versionError } = await db.from('pages')
      .update({ embedding_text_version: EMBEDDING_TEXT_VERSION })
      .eq('id', pageId)
      .is(otherColumn, null);
    if (versionError && !isMissingTextVersionColumn(versionError)) {
      logger.warn('embedding_text_version_write_failed', { page_id: pageId, error_code: versionError.code });
    }
  }
  return true;
}

module.exports = {
  EMBEDDING_PROVIDERS,
  generatePageVector,
  isMissingTextVersionColumn,
  isValidEmbedding,
  savePageVectors,
  updateWithTextVersion,
};
