// In-memory stand-in for the PostgREST client. Filters are really applied, including on embedded
// relations, so a test sees what a missing filter would leak. Rows are returned whole:
// check calls[].select when the selected columns matter.
const MAX_ROWS = 1000;

function applyPath(row, path, accept) {
  const [head, ...rest] = path.split('.');
  const value = row?.[head];
  if (rest.length === 0) return accept(value);
  if (Array.isArray(value)) {
    row[head] = value.filter((child) => applyPath(child, rest.join('.'), accept));
    return true;
  }
  return value !== undefined && value !== null && applyPath(value, rest.join('.'), accept);
}

function likePattern(pattern, flags) {
  const source = pattern.replace(/\\(.)|([%_])|([.*+?^${}()|[\]])/gs, (_match, escaped, wildcard, special) => {
    if (escaped) return `\\${escaped}`;
    if (wildcard) return wildcard === '%' ? '[\\s\\S]*' : '[\\s\\S]';
    return `\\${special}`;
  });
  return new RegExp(`^${source}$`, flags);
}

function createFakeSupabase({ tables = {}, rpc = {}, roles = {} } = {}) {
  const calls = [];
  const store = { profiles: Object.entries(roles).map(([id, role]) => ({ id, role, username: `${id}-name` })), ...tables };

  function from(table) {
    const state = { table, select: null, options: {}, filters: [], orders: [], range: null, limit: null, single: null, write: null };
    calls.push(state);
    const filter = (operator, path, value, accept) => {
      state.filters.push([operator, path, value]);
      state.checks = [...(state.checks || []), (row) => applyPath(row, path, accept)];
      return query;
    };

    function run() {
      const source = store[table];
      if (source instanceof Error) return { data: null, count: null, error: source };
      if (state.write?.type === 'insert') {
        store[table] = [...(source || []), ...[state.write.values].flat()];
        return { data: null, error: null };
      }
      let rows = (source || []).filter((row) => {
        const copy = structuredClone(row);
        return (state.checks || []).every((check) => check(copy));
      });
      if (state.write?.type === 'update') rows.forEach((row) => Object.assign(row, state.write.values));
      if (state.write?.type === 'update' && !state.select) return { data: null, error: null };
      rows = rows.map((row) => {
        const copy = structuredClone(row);
        (state.checks || []).forEach((check) => check(copy));
        return copy;
      });
      for (const [column, ascending] of [...state.orders].reverse()) {
        rows.sort((a, b) => (a[column] > b[column] ? 1 : a[column] < b[column] ? -1 : 0) * (ascending ? 1 : -1));
      }
      const count = state.options.count ? rows.length : null;
      if (state.options.head) return { data: null, count, error: null };
      if (state.range) {
        const [start, end] = state.range;
        if (start > rows.length) return { data: null, count: null, error: { code: 'PGRST103', message: 'Requested range not satisfiable' } };
        rows = rows.slice(start, end + 1);
      }
      rows = rows.slice(0, Math.min(state.limit ?? MAX_ROWS, MAX_ROWS));
      if (state.single) {
        if (rows.length > 1) return { data: null, error: { code: 'PGRST116', message: 'multiple rows' } };
        return { data: rows[0] ?? null, error: null };
      }
      return { data: rows, count, error: null };
    }

    const query = {
      select(columns, options = {}) { state.select = columns; state.options = options; return query; },
      insert(values) { state.write = { type: 'insert', values }; return query; },
      update(values) { state.write = { type: 'update', values }; return query; },
      eq: (path, value) => filter('eq', path, value, (actual) => actual === value),
      neq: (path, value) => filter('neq', path, value, (actual) => actual !== null && actual !== value),
      gt: (path, value) => filter('gt', path, value, (actual) => actual > value),
      in: (path, values) => filter('in', path, values, (actual) => values.includes(actual)),
      not: (path, operator, value) => filter('not', path, value, (actual) => (actual ?? null) !== value),
      like: (path, value) => filter('like', path, value, (actual) => likePattern(value, '').test(actual)),
      ilike(path, value) {
        if (path.includes('->')) { state.filters.push(['ilike', path, value]); return query; }
        return filter('ilike', path, value, (actual) => likePattern(value, 'i').test(actual));
      },
      or(expression, options) { state.filters.push(['or', expression, options]); return query; },
      order(column, { ascending = true, referencedTable } = {}) {
        if (!referencedTable) state.orders.push([column, ascending]);
        return query;
      },
      range(start, end) { state.range = [start, end]; return query; },
      limit(value, { referencedTable } = {}) { if (!referencedTable) state.limit = value; return query; },
      abortSignal() { return query; },
      maybeSingle() { state.single = true; return query; },
      then(resolve, reject) { return Promise.resolve().then(run).then(resolve, reject); },
    };
    return query;
  }

  return {
    calls,
    store,
    client: {
      auth: { getUser: async (token) => (roles[token]
        ? { data: { user: { id: token, role: 'authenticated' } }, error: null }
        : { data: { user: null }, error: { status: 401 } }) },
      from,
      rpc(name, params) {
        calls.push({ rpc: name, params });
        const result = Promise.resolve().then(() => (rpc[name]
          ? rpc[name](params)
          : { data: null, error: { code: 'PGRST202', message: `Could not find the function public.${name}` } }));
        return Object.assign(result, { abortSignal: () => result });
      },
    },
  };
}

// Nested relations shared by the fixtures below: manga 1 is published, manga 2 is hidden.
const MANGAS = [
  { id: 1, slug: 'one-piece', titre: 'One Piece', enabled: true },
  { id: 2, slug: 'secret', titre: 'Secret', enabled: false },
];

function inChapter(manga, { tome = 1, chapitre = 1 } = {}) {
  return { chapitres: { numero: chapitre, tomes: { numero: tome, mangas: { ...manga } } } };
}

module.exports = { MANGAS, createFakeSupabase, inChapter };
