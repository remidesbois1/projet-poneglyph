import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { createPublicApi } from '../api.js';
import { decodeImage, toJpeg } from '../images.js';
import { createLibrary, describeChapter } from '../library.js';
import { READ_ONLY, addReadingTools, addTool, chapterField, jpeg, pageField, seriesField, statusName, text } from './tools.js';
import { VERSION } from '../version.js';

const INSTRUCTIONS = `Poneglyph indexes manga in French, bubble by bubble. These tools read the published text: no account, nothing can be modified.
Find a chapter with list_chapters, read it with read_chapter, look for a line or a scene with search.
Page images are blurred outside the text on purpose: they show where a line is said, not the artwork. Quote the chapter and page of what you cite.`;

/** Shared by every connection: the caches live here, never a session. */
export function createUserContext(config, options = {}) {
  const api = createPublicApi({ apiUrl: config.apiUrl, ...options });
  return { api, library: createLibrary({ api, defaultSeries: config.defaultSeries }), isAdmin: false };
}

/** Public server: anonymous, read-only, validated text and blurred images. */
export function createUserServer({ api, library }) {
  const server = new McpServer({ name: 'poneglyph', version: VERSION }, { instructions: INSTRUCTIONS });

  addTool(server, 'list_chapters', {
    title: 'List series, volumes and chapters',
    description: 'Series of the library, with the volumes and chapters of one of them and how far each chapter is transcribed.',
    input: { series: seriesField },
    annotations: READ_ONLY,
  }, async ({ series }) => {
    const all = await library.listSeries();
    const manga = await library.findSeries(series);
    const volumes = await library.tree(manga.slug);
    return [
      `Series: ${all.map(({ slug, title }) => `${title} (${slug})`).join(', ')}`,
      ...volumes.flatMap((volume) => [
        `\n## ${manga.title}, volume ${volume.number} "${volume.title}"`,
        ...volume.chapters.map((chapter) => `- ${chapter.number} "${chapter.title}"${chapter.status === 'completed' ? '' : ` (${statusName(chapter.status)})`}`),
      ]),
    ].join('\n');
  });

  addReadingTools(server, { api, library, isAdmin: false });

  addTool(server, 'view_page', {
    title: 'View a page',
    description: 'Image of a page, blurred outside the validated bubbles, with its text, story arc and characters.',
    input: { series: seriesField, chapter: chapterField, page: pageField },
    annotations: READ_ONLY,
  }, async ({ series, chapter, page: number }) => {
    const page = await library.findPage({ series, chapter, page: number });
    const [image, bubbles, { data }] = await Promise.all([
      api.get(`/api/pages/${page.id}/image`, { as: 'buffer' }),
      api.get(`/api/pages/${page.id}/bulles`),
      api.get(`/v2/series/${page.chapter.series.slug}/chapters/${chapter}/pages/${number}`),
    ]);
    const { arc, characters } = data.metadata;
    const lines = bubbles.sort((a, b) => a.order - b.order).map((bubble) => bubble.texte_propose);
    return [
      jpeg(await toJpeg(await decodeImage(image), { maxWidth: 1200, quality: 82 })),
      text([
        `${describeChapter(page.chapter)}, page ${number}.`,
        arc ? `Arc: ${arc}` : null,
        characters.length ? `Characters: ${characters.join(', ')}` : null,
        lines.length ? `\n${lines.join('\n')}` : 'This page has no published text.',
      ].filter(Boolean).join('\n')),
    ];
  });

  return server;
}
