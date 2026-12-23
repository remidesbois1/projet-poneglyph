// Reads every row in increasing id order. PostgREST silently truncates unpaginated reads to 1000 rows.
// buildQuery must return a new query that selects `id`.
async function* iterateById(buildQuery, { batchSize = 500 } = {}) {
  let afterId = 0;
  for (;;) {
    const { data, error } = await buildQuery().gt('id', afterId).order('id', { ascending: true }).limit(batchSize);
    if (error) throw error;
    if (!data?.length) return;
    yield* data;
    afterId = data[data.length - 1].id;
  }
}

module.exports = { iterateById };
