const TREE_TTL_MS = 10 * 60_000;
const ADMIN_TREE_TTL_MS = 15_000;

/** Runs `task` on every item, a few at a time, and keeps the order of the results. */
export async function mapLimit(items, limit, task) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await task(items[index], index);
    }
  }));
  return results;
}

function createCache(ttlMs) {
  const entries = new Map();
  return {
    clear: () => entries.clear(),
    get(key, load) {
      const entry = entries.get(key);
      if (entry && entry.expires > Date.now()) return entry.value;
      const value = load();
      entries.set(key, { value, expires: Date.now() + ttlMs });
      value.catch(() => { if (entries.get(key)?.value === value) entries.delete(key); });
      return value;
    },
  };
}

const toPage = ({ id, numero_page: number, statut: status, bulles }) => ({ id, number, status, bubbles: bulles?.[0]?.count ?? 0 });

async function readPublicTree(api, slug) {
  const volumes = await api.get('/api/tomes', { query: { manga: slug } });
  return mapLimit(volumes, 4, async (volume) => ({
    id: volume.id,
    number: volume.numero,
    title: volume.titre,
    chapters: (await api.get(`/api/chapitres/tome/${volume.id}`)).map((chapter) => ({
      id: chapter.id, number: chapter.numero, title: chapter.titre, status: chapter.global_status,
    })),
  }));
}

async function readAdminTree(api, slug) {
  const volumes = await api.get('/api/admin/hierarchy', { query: { manga: slug } });
  return volumes.map((volume) => ({
    id: volume.id,
    number: volume.numero,
    title: volume.titre,
    chapters: volume.chapitres.map((chapter) => ({
      id: chapter.id, number: chapter.numero, title: chapter.titre, pages: chapter.pages.map(toPage),
    })),
  }));
}

/** Finds series, chapters and pages by the numbers printed in the books. */
export function createLibrary({ api, defaultSeries = null, isAdmin = false }) {
  const series = createCache(TREE_TTL_MS);
  const trees = createCache(isAdmin ? ADMIN_TREE_TTL_MS : TREE_TTL_MS);

  const listSeries = () => series.get('all', async () => (await api.get('/api/mangas'))
    .map(({ slug, titre, description }) => ({ slug, title: titre, description })));

  async function findSeries(name) {
    const all = await listSeries();
    const wanted = (name ?? defaultSeries)?.trim().toLowerCase();
    if (!wanted && all.length === 1) return all[0];
    const found = all.find(({ slug, title }) => slug === wanted || title.toLowerCase() === wanted);
    if (found) return found;
    const choices = all.map(({ slug }) => slug).join(', ') || 'none';
    throw new Error(wanted ? `Unknown series "${name ?? defaultSeries}". Available: ${choices}.` : `Several series exist: set "series" to one of ${choices}.`);
  }

  const tree = (slug) => trees.get(slug, () => (isAdmin ? readAdminTree : readPublicTree)(api, slug));

  async function findChapter({ series: name, chapter: number }) {
    const manga = await findSeries(name);
    const found = (await tree(manga.slug)).flatMap((volume) => volume.chapters
      .filter((chapter) => chapter.number === number)
      .map((chapter) => ({ ...chapter, volume: { id: volume.id, number: volume.number, title: volume.title }, series: manga })));
    if (found.length > 1) throw new Error(`Chapter ${number} exists in volumes ${found.map(({ volume }) => volume.number).join(' and ')} of ${manga.title}: renumber one of them.`);
    if (!found.length) throw new Error(`Chapter ${number} of ${manga.title} is not in the library.`);
    const [chapter] = found;
    const pages = chapter.pages ?? (await api.get('/api/pages', { query: { id_chapitre: chapter.id } })).map(toPage);
    return { ...chapter, pages: pages.sort((a, b) => a.number - b.number) };
  }

  async function findPages({ pages: numbers, ...where }) {
    const chapter = await findChapter(where);
    if (!numbers) return { chapter, pages: chapter.pages };
    const byNumber = new Map(chapter.pages.map((page) => [page.number, page]));
    const missing = numbers.filter((number) => !byNumber.has(number));
    if (missing.length) throw new Error(`Chapter ${chapter.number} has no page ${missing.join(', ')} (pages ${chapter.pages[0]?.number} to ${chapter.pages.at(-1)?.number}).`);
    return { chapter, pages: [...new Set(numbers)].map((number) => byNumber.get(number)) };
  }

  return {
    listSeries,
    findSeries,
    tree,
    findChapter,
    findPages,
    async findPage({ page, ...where }) {
      const { chapter, pages } = await findPages({ ...where, pages: [page] });
      return { ...pages[0], chapter };
    },
    /** To call after any write: page statuses and bubble counts come from the tree. */
    refresh: () => trees.clear(),
  };
}

export const describeChapter = ({ series, volume, number, title }) => `${series.title}, volume ${volume.number}, chapter ${number} "${title}"`;
