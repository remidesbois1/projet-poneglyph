import { createCanvas } from '@napi-rs/canvas';
import requestSchemas from '../../../../backend/src/validation/requestSchemas.js';

const { bubbleCreateSchema, bubbleUpdateSchema, reorderBubblesSchema, moderationCommentSchema, searchQuerySchema } = requestSchemas;

export const API_URL = 'https://api.test';
export const PAGE = { width: 400, height: 600 };

function blankPage() {
  const canvas = createCanvas(PAGE.width, PAGE.height);
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, PAGE.width, PAGE.height);
  return canvas.toBuffer('image/png');
}

/**
 * The site in memory: one series, one chapter, three pages. Bodies go through the validation schemas
 * of the backend, so a payload the real API would refuse is refused here too.
 */
export function createFakeSite({ bubbles = [] } = {}) {
  const state = {
    pages: [101, 102, 103].map((id, index) => ({ id, numero_page: index + 1, statut: 'not_started', commentaire_moderation: null })),
    bubbles: bubbles.map((bubble, index) => ({ id: 1001 + index, id_page: 101, order: index + 1, statut: 'Proposé', ...bubble })),
    nextId: 2000,
  };
  const calls = [];
  const failures = [];
  const image = blankPage();

  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const invalid = (error) => json({ error: 'Données invalides.', details: error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })) }, 400);
  const ofPage = (id) => state.bubbles.filter((bubble) => bubble.id_page === id);
  const chapter = { id: 11, numero: 5, titre: 'Pour qui sonne le glas' };

  const routes = [
    ['GET', /^\/api\/mangas$/, () => json([{ id: 1, slug: 'one-piece', titre: 'One Piece', description: '' }])],
    ['GET', /^\/api\/tomes$/, () => json([{ id: 7, numero: 1, titre: 'Romance Dawn' }])],
    ['GET', /^\/api\/chapitres\/tome\/7$/, () => json([{ ...chapter, global_status: 'in_progress' }])],
    ['GET', /^\/api\/pages$/, () => json(state.pages)],
    ['GET', /^\/api\/admin\/hierarchy$/, () => json([{
      id: 7,
      numero: 1,
      titre: 'Romance Dawn',
      chapitres: [{ ...chapter, pages: state.pages.map((page) => ({ ...page, bulles: [{ count: ofPage(page.id).length }] })) }],
    }])],
    ['GET', /^\/api\/analyse\/metadata-suggestions$/, () => json({ characters: ['Arlong', 'Monkey D. Luffy'], arcs: ['Baratie'] })],
    ['GET', /^\/v2\/series\/one-piece\/chapters\/5\/pages\/\d+$/, () => json({ data: { metadata: { arc: 'Baratie', characters: ['Nami'] } } })],
    ['GET', /^\/api\/search$/, (_, { query }) => {
      const parsed = searchQuerySchema.safeParse(query);
      return parsed.success ? json({ results: [{ context: 'Tome 1 - Chap. 5 - Page 1', content: 'Nami !' }], totalCount: 1 }) : invalid(parsed.error);
    }],
    ['GET', /^\/api\/pages\/(\d+)$/, ([id]) => json(state.pages.find((page) => page.id === id))],
    ['GET', /^\/api\/pages\/(\d+)\/bulles$/, ([id], { isAuthenticated }) => json(ofPage(id).filter(({ statut }) => isAuthenticated || statut === 'Validé'))],
    ['GET', /^\/api\/pages\/(\d+)\/image(?:\/original)?$/, () => new Response(image)],
    ['POST', /^\/api\/bulles$/, (_, { body }) => {
      const parsed = bubbleCreateSchema.safeParse(body);
      if (!parsed.success) return invalid(parsed.error);
      const bubble = { id: state.nextId, statut: 'Proposé', ...parsed.data, order: ofPage(parsed.data.id_page).length + 1 };
      state.nextId += 1;
      state.bubbles.push(bubble);
      return json(bubble, 201);
    }],
    ['PUT', /^\/api\/bulles\/reorder$/, (_, { body }) => {
      const parsed = reorderBubblesSchema.safeParse(body);
      if (!parsed.success) return invalid(parsed.error);
      const { pageId, orderedBubbles } = parsed.data;
      if (orderedBubbles.length !== ofPage(pageId).length) return json({ error: 'La liste des bulles a changé.' }, 409);
      for (const { id, order } of orderedBubbles) state.bubbles.find((bubble) => bubble.id === id).order = order;
      return json({ message: 'Ordre mis à jour.' });
    }],
    ['PUT', /^\/api\/bulles\/(\d+)$/, ([id], { body }) => {
      const parsed = bubbleUpdateSchema.safeParse(body);
      if (!parsed.success) return invalid(parsed.error);
      return json(Object.assign(state.bubbles.find((bubble) => bubble.id === id), parsed.data));
    }],
    ['DELETE', /^\/api\/bulles\/(\d+)$/, ([id]) => {
      state.bubbles = state.bubbles.filter((bubble) => bubble.id !== id);
      return new Response(null, { status: 204 });
    }],
    ['PUT', /^\/api\/pages\/(\d+)\/submit-review$/, ([id]) => json(Object.assign(state.pages.find((page) => page.id === id), { statut: 'pending_review' }))],
    ['PUT', /^\/api\/moderation\/pages\/(\d+)\/approve$/, ([id]) => {
      state.pages.find((page) => page.id === id).statut = 'completed';
      return json({ id, statut: 'completed', publishedBubbles: ofPage(id).length });
    }],
    ['PUT', /^\/api\/moderation\/pages\/(\d+)\/reject$/, ([id], { body }) => {
      const parsed = moderationCommentSchema.safeParse(body);
      if (!parsed.success) return invalid(parsed.error);
      return json(Object.assign(state.pages.find((page) => page.id === id), { statut: 'in_progress', commentaire_moderation: parsed.data.comment }));
    }],
  ];

  async function fetchImpl(input, { method = 'GET', headers = {}, body } = {}) {
    const url = new URL(input);
    const request = { method, path: url.pathname, authorization: headers.Authorization ?? null, body: body ? JSON.parse(body) : undefined };
    calls.push(request);
    const failure = failures.findIndex((candidate) => candidate.method === method && candidate.path.test(url.pathname));
    if (failure !== -1) return failures.splice(failure, 1)[0].respond();
    for (const [verb, pattern, handle] of routes) {
      const match = verb === method && url.pathname.match(pattern);
      if (match) return handle(match.slice(1).map(Number), { query: Object.fromEntries(url.searchParams), body: request.body, isAuthenticated: Boolean(request.authorization) });
    }
    return json({ error: `No route ${method} ${url.pathname}` }, 404);
  }

  return {
    state,
    calls,
    fetchImpl,
    writes: () => calls.filter(({ method }) => method !== 'GET'),
    page: (id) => state.bubbles.filter((bubble) => bubble.id_page === id).sort((a, b) => a.order - b.order),
    /** The next matching request gets this answer instead. */
    failOnce: (method, path, respond) => failures.push({ method, path, respond }),
    json,
  };
}
