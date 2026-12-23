const { supabaseAdmin } = require('../config/supabaseClient');
const { VALIDATED_BUBBLE_STATUS } = require('../utils/publicMedia');
const { MAX_ROWS, escapeLike } = require('../utils/supabaseQueries');

const MAX_KEYWORD_ROWS = 10_000;

const BUBBLE_SELECT = `
  id, texte_propose, x, y, w, h,
  pages!inner(id, numero_page, chapitres!inner(numero, tomes!inner(numero, mangas!inner(slug))))
`;

// Values of an "or" filter are quoted, so the LIKE escapes must be escaped once more.
function quotedContains(value) {
  return `"%${escapeLike(value).replace(/["\\]/g, '\\$&')}%"`;
}

function compareReadingOrder(left, right) {
  const a = left.pages;
  const b = right.pages;
  return a.chapitres.tomes.numero - b.chapitres.tomes.numero
    || a.chapitres.numero - b.chapitres.numero
    || a.numero_page - b.numero_page
    || left.id - right.id;
}

// Every filter runs in the database. PostgREST cannot order by volume and chapter through
// two relations, so the matching rows are sorted here before the page is cut.
async function searchValidatedBubbles({
  query, manga, tome, characters, arc, includeHidden = false, from, to, signal,
}, client = supabaseAdmin) {
  const build = (options) => {
    let request = client
      .from('bulles')
      .select(BUBBLE_SELECT, options)
      .eq('statut', VALIDATED_BUBBLE_STATUS)
      .ilike('texte_propose', `%${escapeLike(query)}%`);
    if (!includeHidden) request = request.eq('pages.chapitres.tomes.mangas.enabled', true);
    if (manga) request = request.eq('pages.chapitres.tomes.mangas.slug', manga);
    if (tome) request = request.eq('pages.chapitres.tomes.numero', tome);
    if (arc) request = request.ilike('pages.description->metadata->>arc', `%${escapeLike(arc)}%`);
    if (characters?.length) {
      request = request.or(
        characters.map((name) => `description->metadata->>characters.ilike.${quotedContains(name)}`).join(','),
        { referencedTable: 'pages' }
      );
    }
    request = request.order('id', { ascending: true });
    return signal ? request.abortSignal(signal) : request;
  };

  const first = await build({ count: 'exact' }).range(0, MAX_ROWS - 1);
  if (first.error) throw first.error;
  const total = Math.min(first.count || 0, MAX_KEYWORD_ROWS);
  const starts = [];
  for (let start = MAX_ROWS; start < total; start += MAX_ROWS) starts.push(start);
  const others = await Promise.all(starts.map(async (start) => {
    const { data, error } = await build().range(start, start + MAX_ROWS - 1);
    if (error) throw error;
    return data || [];
  }));

  const rows = [first.data || [], ...others].flat().sort(compareReadingOrder);
  return { rows: rows.slice(from, to + 1), total };
}

module.exports = { searchValidatedBubbles };
