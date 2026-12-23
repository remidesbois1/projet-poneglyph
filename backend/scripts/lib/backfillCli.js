const path = require('node:path');
const { parseArgs } = require('node:util');
require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });

const { countPages, embedPages } = require('../../src/jobs/embeddingBackfill');
const { EMBEDDING_PROVIDERS } = require('../../src/services/pageEmbeddings');

// Fills the missing vectors of one provider, in increasing id order. `--force` recomputes them all.
async function runBackfill(provider, args, { embed = embedPages, count = countPages } = {}) {
  const { values } = parseArgs({
    args,
    options: {
      manga: { type: 'string' },
      force: { type: 'boolean', default: false },
      limit: { type: 'string' },
    },
  });
  const limit = values.limit === undefined ? Infinity : Number(values.limit);
  if (values.limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) throw new Error('--limit expects a positive integer.');
  const { label, column, delayMs, isAvailable } = EMBEDDING_PROVIDERS[provider];
  if (!isAvailable()) throw new Error(`${label} is not configured: check its API key or its model directory.`);

  const where = (query) => (values.force ? query.not('description', 'is', null) : query.is(column, null));
  const total = await count(undefined, { mangaSlug: values.manga, where });
  console.log(`${label} backfill: ${total} page(s) to read.`);
  const counts = await embed({
    providers: [provider],
    where,
    mangaSlug: values.manga,
    limit,
    delayMs,
    onProgress: ({ processed, skipped, failed }) => {
      if ((processed + skipped + failed) % 25 === 0) console.log(`processed=${processed} skipped=${skipped} failed=${failed}`);
    },
  });
  console.log(`${label} backfill done. processed=${counts.processed} skipped=${counts.skipped} failed=${counts.failed}`);
  return counts;
}

function main(provider) {
  runBackfill(provider, process.argv.slice(2)).then((counts) => {
    if (counts.failed > 0) process.exitCode = 1;
  }).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { main, runBackfill };
