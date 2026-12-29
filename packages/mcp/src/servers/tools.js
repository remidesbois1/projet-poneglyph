import { z } from 'zod';
import { describeChapter, mapLimit } from '../library.js';

export const text = (value) => ({ type: 'text', text: value });
export const jpeg = (buffer) => ({ type: 'image', data: buffer.toString('base64'), mimeType: 'image/jpeg' });

export const seriesField = z.string().optional().describe('Series slug or title, e.g. "one-piece". Optional when only one series is published.');
export const chapterField = z.number().int().positive().describe('Chapter number, as printed in the book');
export const pageField = z.number().int().positive().describe('Page number inside the chapter, starting at 1');
export const pagesField = z.array(z.number().int().positive()).min(1).optional().describe('Page numbers inside the chapter. Default: every page.');

export const READ_ONLY = { readOnlyHint: true, openWorldHint: false };

/** Registers a tool whose failures reach the model as text it can act on. */
export function addTool(server, name, { title, description, input = {}, annotations = {} }, handler) {
  server.registerTool(name, { title, description, inputSchema: input, annotations: { title, ...annotations } }, async (args, extra) => {
    try {
      const result = await handler(args, extra);
      return { content: typeof result === 'string' ? [text(result)] : result };
    } catch (error) {
      return { isError: true, content: [text(error.message)] };
    }
  });
}

const STATUS_NAMES = { empty: 'not started', not_started: 'not started', in_progress: 'in progress', pending_review: 'waiting for validation', completed: 'validated' };
export const statusName = (status) => STATUS_NAMES[status] ?? status ?? 'unknown';

const SEARCH_MODES = {
  keyword: 'text found in the bubbles, even inside a word ("han" also finds "Shanks")',
  semantic: 'meaning of the scene, page by page',
};

/** Tools that only read published text. The account of the admin server also sees unpublished bubbles. */
export function addReadingTools(server, { api, library, isAdmin }) {
  addTool(server, 'read_chapter', {
    title: 'Read a chapter',
    description: `Dialogues of a chapter, page by page, one line per bubble in reading order.${isAdmin ? ' Includes the bubbles that are not validated yet.' : ' Only validated text is returned.'}`,
    input: {
      series: seriesField,
      chapter: chapterField,
      first_page: pageField.optional(),
      last_page: pageField.optional(),
    },
    annotations: READ_ONLY,
  }, async ({ series, chapter: number, first_page: first = 1, last_page: last = Infinity }) => {
    const chapter = await library.findChapter({ series, chapter: number });
    const pages = chapter.pages.filter((page) => page.number >= first && page.number <= last);
    if (!pages.length) throw new Error(`Chapter ${number} has no page in this range.`);
    const contents = await mapLimit(pages, 6, async (page) => {
      const bubbles = await api.get(`/api/pages/${page.id}/bulles`);
      return bubbles.sort((a, b) => a.order - b.order).map((bubble) => bubble.texte_propose);
    });
    const empty = pages.filter((_, index) => !contents[index].length).map((page) => page.number);
    const isPartial = pages.some(({ status }) => status !== 'completed');
    return [
      `${describeChapter(chapter)}, ${chapter.pages.length} pages.`,
      isPartial && !isAdmin ? 'The transcription of this chapter is not finished: some text may be missing.' : null,
      ...pages.flatMap((page, index) => (contents[index].length ? [`\n## Page ${page.number}`, ...contents[index]] : [])),
      empty.length ? `\nPages without ${isAdmin ? '' : 'published '}text: ${empty.join(', ')}.` : null,
    ].filter((line) => line !== null).join('\n');
  });

  addTool(server, 'search', {
    title: 'Search the dialogues',
    description: 'Finds validated bubbles by their words, or pages by the meaning of the scene (characters, events, places). Write the query in French.',
    input: {
      query: z.string().trim().min(2).max(500),
      mode: z.enum(['keyword', 'semantic']).default('keyword').describe(Object.entries(SEARCH_MODES).map(([mode, meaning]) => `${mode}: ${meaning}`).join('; ')),
      series: seriesField,
      volume: z.number().int().positive().optional(),
      characters: z.array(z.string()).max(32).optional().describe('Keep the pages where these characters appear. Exact names: see list_characters.'),
      arc: z.string().optional().describe('Story arc. Exact name: see list_characters.'),
      limit: z.number().int().min(1).max(50).default(10),
      page: z.number().int().min(1).default(1).describe('Page of results'),
    },
    annotations: READ_ONLY,
  }, async ({ query, mode, series, volume, characters, arc, limit, page }) => {
    const manga = await library.findSeries(series);
    const { results, totalCount } = await api.get('/api/search', {
      query: { q: query, mode, manga: manga.slug, tome: volume, arc, characters: characters?.length ? JSON.stringify(characters) : undefined, limit, page },
    });
    if (!results.length) return `No result for "${query}" (${SEARCH_MODES[mode]}).`;
    const lines = results.map(({ context, content }) => `- ${context}: ${String(content ?? '').replace(/\s+/g, ' ').slice(0, 400)}`);
    return [`${totalCount} result(s) for "${query}", page ${page}:`, ...lines].join('\n');
  });

  addTool(server, 'list_characters', {
    title: 'List characters and arcs',
    description: 'Names of the characters and story arcs found in the page descriptions, with the spelling expected by the search filters.',
    input: { series: seriesField },
    annotations: READ_ONLY,
  }, async ({ series }) => {
    const manga = await library.findSeries(series);
    const { characters, arcs } = await api.get('/api/analyse/metadata-suggestions', { query: { manga: manga.slug } });
    return `Characters: ${characters.join(', ') || 'none'}\n\nArcs: ${arcs.join(', ') || 'none'}`;
  });
}
