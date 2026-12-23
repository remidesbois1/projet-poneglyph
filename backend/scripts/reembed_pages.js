const path = require('node:path');
const { parseArgs } = require('node:util');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const { supabaseAdmin } = require('../src/config/supabaseClient');
const { embedPages, selectPages } = require('../src/jobs/embeddingBackfill');
const { EMBEDDING_PROVIDERS, isMissingTextVersionColumn } = require('../src/services/pageEmbeddings');
const { iterateById } = require('../src/utils/keysetPagination');
const { EMBEDDING_TEXT_VERSION, buildPageEmbeddingText } = require('../src/utils/pageEmbeddingText');

// List prices in USD, read on 2026-12-23. Free allowances are ignored.
const VOYAGE_PER_MILLION_TOKENS = 0.12;
const GEMINI_PER_MILLION_TOKENS = 0.20;
const GEMINI_PER_IMAGE = 0.00012;
// French text averages a little under four characters per token.
const CHARACTERS_PER_TOKEN = 3.5;
const PROVIDERS = ['voyage', 'gemini'];

const HELP = `Recomputes the Voyage and Gemini vectors built from an older embedding text (version < ${EMBEDDING_TEXT_VERSION}).

  node scripts/reembed_pages.js                 count the pages and estimate the cost (default, nothing is written)
  node scripts/reembed_pages.js --apply         recompute and save the vectors
  --limit 50        stop after 50 pages
  --manga one-piece only this manga

Safe to interrupt and run again: a page is marked in the same update as its two vectors.`;

function parseOptions(args) {
  const { values } = parseArgs({
    args,
    options: {
      apply: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
      limit: { type: 'string' },
      manga: { type: 'string' },
    },
  });
  if (values.apply && values['dry-run']) throw new Error('Choose either --apply or --dry-run.');
  const limit = values.limit === undefined ? Infinity : Number(values.limit);
  if (values.limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) throw new Error('--limit expects a positive integer.');
  return { apply: values.apply, help: values.help, limit, manga: values.manga };
}

const isIndexed = (query) => query.or('description.not.is.null,embedding_voyage.not.is.null,embedding_gemini.not.is.null');
const isOutdated = (query) => isIndexed(query)
  .or(`embedding_text_version.is.null,embedding_text_version.lt.${EMBEDDING_TEXT_VERSION}`);

async function hasTextVersionColumn(db) {
  const { error } = await db.from('pages').select('embedding_text_version').limit(1);
  if (!error) return true;
  if (isMissingTextVersionColumn(error)) return false;
  throw error;
}

async function estimate(db, { manga, limit, where }) {
  const totals = { pages: 0, withoutText: 0, images: 0, characters: 0 };
  const pages = iterateById(() => selectPages(
    db, 'id, description, url_image, bulles(texte_propose, statut, order)', { mangaSlug: manga, where }
  ), { batchSize: 200 });
  for await (const page of pages) {
    if (totals.pages >= limit) break;
    const text = buildPageEmbeddingText(page);
    if (!text) {
      totals.withoutText += 1;
      continue;
    }
    totals.pages += 1;
    totals.characters += text.length;
    if (page.url_image) totals.images += 1;
  }
  const tokens = Math.ceil(totals.characters / CHARACTERS_PER_TOKEN);
  const voyageUsd = (tokens / 1e6) * VOYAGE_PER_MILLION_TOKENS;
  const geminiUsd = (tokens / 1e6) * GEMINI_PER_MILLION_TOKENS + totals.images * GEMINI_PER_IMAGE;
  return { ...totals, tokens, voyageUsd, geminiUsd, totalUsd: voyageUsd + geminiUsd };
}

async function reembedPages(args, { db = supabaseAdmin, embed = embedPages, log = console.log, signal } = {}) {
  const options = parseOptions(args);
  if (options.help) {
    log(HELP);
    return null;
  }
  const hasVersion = await hasTextVersionColumn(db);

  if (!options.apply) {
    const result = await estimate(db, { ...options, where: hasVersion ? isOutdated : isIndexed });
    log(`Pages to recompute: ${result.pages} (${result.withoutText} without text are ignored)`);
    log(`Estimated text tokens: ${result.tokens} for each provider, ${result.images} image(s) for Gemini`);
    log(`Estimated cost: $${result.totalUsd.toFixed(2)} (Voyage $${result.voyageUsd.toFixed(2)}, Gemini $${result.geminiUsd.toFixed(2)})`);
    log(hasVersion
      ? 'Nothing was written. Add --apply to recompute.'
      : 'Nothing was written. Apply 2026-12-23_04_integrity.sql before using --apply.');
    return result;
  }

  // Without the column, a second run could not tell which pages are already paid for.
  if (!hasVersion) throw new Error('Apply 2026-12-23_04_integrity.sql first: it adds pages.embedding_text_version.');
  for (const provider of PROVIDERS) {
    const { label, isAvailable } = EMBEDDING_PROVIDERS[provider];
    if (!isAvailable()) throw new Error(`${label} API key is missing in backend/.env.`);
  }
  const counts = await embed({
    db,
    providers: PROVIDERS,
    where: isOutdated,
    mangaSlug: options.manga,
    limit: options.limit,
    signal,
    onProgress: ({ processed, skipped, failed }) => {
      if ((processed + skipped + failed) % 10 === 0) log(`processed=${processed} skipped=${skipped} failed=${failed}`);
    },
  });
  log(`${signal?.aborted ? 'Stopped' : 'Done'}. processed=${counts.processed} skipped=${counts.skipped} failed=${counts.failed}`);
  return counts;
}

if (require.main === module) {
  const controller = new AbortController();
  process.once('SIGINT', () => {
    console.log('Stopping after the current page...');
    controller.abort();
  });
  reembedPages(process.argv.slice(2), { signal: controller.signal }).then((result) => {
    if (result?.failed > 0) process.exitCode = 1;
  }).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { reembedPages };
