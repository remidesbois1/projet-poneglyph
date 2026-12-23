// PostgREST returns at most 1000 rows per request, silently.
const MAX_ROWS = 1000;
const RANGE_NOT_SATISFIABLE = 'PGRST103';
const FUNCTION_NOT_FOUND = 'PGRST202';

function chunkArray(items, size) {
  const chunks = [];
  for (let start = 0; start < items.length; start += size) chunks.push(items.slice(start, start + size));
  return chunks;
}

// One page plus the exact total. A page past the end is empty, not an error.
async function fetchPage(buildQuery, { from, to }) {
  const { data, error, count } = await buildQuery({ count: 'exact' }).range(from, to);
  if (!error) return { rows: data || [], total: count || 0 };
  if (error.code !== RANGE_NOT_SATISFIABLE) throw error;
  const { count: total, error: countError } = await buildQuery({ count: 'exact', head: true });
  if (countError) throw countError;
  return { rows: [], total: total || 0 };
}

function isMissingFunction(error) {
  return error?.code === FUNCTION_NOT_FOUND;
}

function escapeLike(value) {
  return String(value).replace(/[\\%_]/g, '\\$&');
}

module.exports = { MAX_ROWS, chunkArray, escapeLike, fetchPage, isMissingFunction };
