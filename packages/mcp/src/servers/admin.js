import { openAsBlob, readFileSync } from 'node:fs';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { createDraftStore, isAgreed } from '../annotation/drafts.js';
import { findOpenItems } from '../annotation/checks.js';
import { createOcrJobs } from '../annotation/ocrJobs.js';
import { buildReport } from '../annotation/report.js';
import { createWorkspace } from '../annotation/workspace.js';
import { createApi } from '../api.js';
import { growBox, toArray } from '../geometry.js';
import { drawMarks, drawSheet, toJpeg } from '../images.js';
import { createLibrary, describeChapter, mapLimit } from '../library.js';
import { createOcrEngine } from '../ocr/engine.js';
import { createSession, createSessionStore } from '../session.js';
import { VERSION } from '../version.js';
import { READ_ONLY, addReadingTools, addTool, chapterField, jpeg, pageField, pagesField, seriesField, statusName, text } from './tools.js';

const CONVENTIONS = readFileSync(new URL('../../conventions.md', import.meta.url), 'utf8');
const INSTRUCTIONS = `Poneglyph indexes manga in French, bubble by bubble. These tools transcribe chapters with the account of an administrator, on the live site.

To transcribe a chapter:
1. library_status finds the next chapter; run_ocr detects and reads its bubbles (call it again until every page is read).
2. For each page: open_page, look at the image panel by panel, inspect_areas on every doubt, then save_page with all the bubbles in reading order.
3. review_sheet to look at the saved pages again, check_pages for the remaining problems, edit_bubbles to fix them.
4. submit_pages sends the pages to human validation. Approving them (review_pages) publishes them: only do it when the user asks for it.

References: "#3" is the saved bubble at position 3, "d3" a bubble detected by the OCR, "p1" a place where the detector may have missed one. Frames are [x, y, width, height] in pixels of the page.

${CONVENTIONS}`;

const MAX_WAIT_S = 50;
const boxField = z.array(z.number().finite()).length(4).describe('[x, y, width, height] in page pixels');
const referenceField = z.string().describe('"#3" for the saved bubble at position 3, or its id');
const returnImageField = z.boolean().default(true).describe('false returns the text only, when review_sheet will show the page anyway');
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const DESTRUCTIVE = { ...WRITE, destructiveHint: true };

const quote = (value) => `"${value}"`;
const frame = (box) => `[${toArray(box).join(', ')}]`;
const list = (items) => items.join('\n');

function describeItem({ ref, kind, source, box, indra, falcon }) {
  const reading = isAgreed({ indra, falcon }) ? `both read ${quote(falcon)}` : `DISAGREE: Indra ${quote(indra)}, Falcon ${quote(falcon)}`;
  return `${ref} ${frame(box)} ${kind === 'possible' ? `${source}, ` : ''}${reading}`;
}

const describeProblems = (problems) => (problems.length
  ? list(['Checks:', ...problems.map(({ level, message }) => `- ${level}: ${message}`)])
  : 'Checks: nothing to report.');

const markPage = (state) => drawMarks(state.canvas, [
  ...state.bubbles.map((bubble, index) => ({ label: String(index + 1), box: bubble, kind: 'saved' })),
  ...findOpenItems(state.draft, state.bubbles).map(({ ref, kind, box }) => ({ label: ref, box, kind: kind === 'bubble' ? 'draft' : 'possible' })),
]);

function describePage(state) {
  const { page, bubbles, draft, details, canvas, problems } = state;
  const waiting = findOpenItems(draft, bubbles);
  const detected = waiting.filter(({ kind }) => kind === 'bubble');
  const possible = waiting.filter(({ kind }) => kind === 'possible');
  return [
    `${describeChapter(page.chapter)}, page ${page.number} of ${page.chapter.pages.length}: ${statusName(page.status)}, ${canvas.width}×${canvas.height} px.`,
    details.commentaire_moderation ? `Comment of the moderator: ${details.commentaire_moderation}` : null,
    bubbles.length
      ? list(['\nSaved bubbles:', ...bubbles.map((bubble, index) => `#${index + 1} ${frame(bubble)} ${quote(bubble.texte_propose)}`)])
      : '\nNo bubble is saved.',
    draft ? null : '\nThis page was not read by the OCR: call run_ocr.',
    detected.length ? list(['\nDetected, not saved (in reading order):', ...detected.map(describeItem)]) : null,
    possible.length ? list([
      '\nPossible missed bubbles ("enlarged view" is usually right, "dark bubble" often, "weak detection" is mostly artwork):',
      ...possible.map(describeItem),
    ]) : null,
    // The draft items waiting for a decision are already listed above.
    bubbles.length || draft?.reviewedAt ? `\n${describeProblems(problems.filter(({ ref }) => !ref))}` : null,
  ].filter((line) => line !== null).join('\n');
}

function countStatuses(pages) {
  const counts = new Map();
  for (const { status } of pages) counts.set(status, (counts.get(status) ?? 0) + 1);
  return [...counts].map(([status, count]) => `${count} ${statusName(status)}`).join(', ');
}

export function createAdminContext(config, { fetchImpl = fetch, engine = createOcrEngine({ modelsDir: config.modelsDir }) } = {}) {
  const session = createSession({ store: createSessionStore(config.sessionFile), fetchImpl });
  const api = createApi({ apiUrl: config.apiUrl, session, fetchImpl });
  const library = createLibrary({ api, defaultSeries: config.defaultSeries, isAdmin: true });
  const drafts = createDraftStore(config.draftsDir);
  const workspace = createWorkspace({ api, library, drafts, engine });
  return { api, session, library, drafts, workspace, engine, jobs: createOcrJobs({ engine, drafts, workspace }) };
}

/** Annotation, moderation and catalogue, with the rights of the logged-in account. */
export function createAdminServer({ api, session, library, drafts, workspace, engine, jobs }) {
  const server = new McpServer({ name: 'poneglyph-admin', version: VERSION }, { instructions: INSTRUCTIONS });
  const where = { series: seriesField, chapter: chapterField };
  const onePage = { ...where, page: pageField };
  const somePages = { ...where, pages: pagesField };

  /** Image and description of a page after a change, so that the result is always looked at. */
  async function showPage(target, { summary = null, withImage = true } = {}) {
    const state = await workspace.open(await library.findPage(target));
    const description = text([summary, describePage(state)].filter(Boolean).join('\n\n'));
    return withImage ? [jpeg(await toJpeg(markPage(state))), description] : [description];
  }

  server.registerResource('conventions', 'poneglyph://conventions', {
    title: 'Conventions d’annotation', description: 'What to transcribe and how to write it', mimeType: 'text/markdown',
  }, (uri) => ({ contents: [{ uri: uri.href, mimeType: 'text/markdown', text: CONVENTIONS }] }));

  server.registerPrompt('annotate_chapter', {
    title: 'Transcrire un chapitre',
    description: 'OCR, relecture page par page, contrôle et envoi en validation d’un chapitre',
    argsSchema: { chapter: z.string().describe('Numéro du chapitre'), series: z.string().optional() },
  }, ({ chapter, series }) => ({
    messages: [{
      role: 'user',
      content: {
        type: 'text',
        text: `Transcris le chapitre ${chapter}${series ? ` de ${series}` : ''} de bout en bout : lance l’OCR, relis chaque page sur l’image, tranche chaque désaccord, cherche les bulles oubliées, enregistre, contrôle avec review_sheet et check_pages, puis envoie les pages en validation. N’approuve rien. Termine par chapter_report et la liste des points dont tu n’es pas sûr.`,
      },
    }],
  }));

  addTool(server, 'library_status', {
    title: 'Progress of the library',
    description: 'Account in use, series, and the progress of every chapter. Names the next chapter to transcribe.',
    input: { series: seriesField, volume: z.number().int().positive().optional() },
    annotations: READ_ONLY,
  }, async ({ series, volume: onlyVolume }) => {
    const all = await library.listSeries();
    const manga = await library.findSeries(series);
    const volumes = (await library.tree(manga.slug)).filter(({ number }) => !onlyVolume || number === onlyVolume);
    if (!volumes.length) throw new Error(`${manga.title} has no volume ${onlyVolume}.`);
    const chapters = volumes.flatMap((volume) => volume.chapters);
    const next = chapters.find(({ pages }) => pages.some(({ status }) => status === 'not_started' || status === 'in_progress'));
    return [
      `Account: ${await session.email()}. Series: ${all.map(({ slug, title }) => `${title} (${slug})`).join(', ')}.`,
      next ? `Next chapter to transcribe: ${next.number} "${next.title}".` : 'Every chapter is transcribed.',
      ...volumes.flatMap((volume) => [
        `\n## ${manga.title}, volume ${volume.number} "${volume.title}" (volume id ${volume.id})`,
        ...volume.chapters.map(({ number, title, pages }) => `- ${number} "${title}": ${countStatuses(pages) || 'no page'}`),
      ]),
    ].join('\n');
  });

  addTool(server, 'chapter_status', {
    title: 'Progress of a chapter',
    description: 'Status, number of bubbles and OCR state of every page of a chapter.',
    input: where,
    annotations: READ_ONLY,
  }, async (target) => {
    const chapter = await library.findChapter(target);
    const lines = await Promise.all(chapter.pages.map(async (page) => {
      const draft = await drafts.read(page.id);
      const job = jobs.stateOf(page.id);
      const ocr = job ? `OCR ${job.status}${job.error ? ` (${job.error})` : ''}`
        : (draft ? `OCR read, ${draft.reviewedAt ? 'reviewed' : 'to review'}` : 'no OCR');
      return `- page ${page.number}: ${statusName(page.status)}, ${page.bubbles} bubble(s), ${ocr}`;
    }));
    return [`${describeChapter(chapter)}: ${countStatuses(chapter.pages)}.`, ...lines].join('\n');
  });

  addTool(server, 'run_ocr', {
    title: 'Run the OCR',
    description: `Detects the bubbles of the pages, their reading order, and reads each one with two models (Indra and Falcon) on this computer. Runs in the background: the tool waits up to ${MAX_WAIT_S} s, call it again with the same arguments until every page is read. Nothing is saved on the site. By default, skips the pages already waiting for validation or validated.`,
    input: {
      ...somePages,
      force: z.boolean().default(false).describe('Read again the pages that already have a draft. Their references change.'),
    },
    annotations: { ...WRITE, idempotentHint: true },
  }, async ({ force, pages: numbers, ...target }, extra) => {
    const { chapter, pages } = await library.findPages({ ...target, pages: numbers });
    const wanted = numbers ? pages : pages.filter(({ status }) => status === 'not_started' || status === 'in_progress');
    if (!wanted.length) return `Every page of chapter ${chapter.number} is already submitted. Give page numbers to read them anyway.`;
    await jobs.start(wanted, { force });

    const isBusy = ({ id }) => ['queued', 'reading'].includes(jobs.stateOf(id)?.status);
    const deadline = Date.now() + MAX_WAIT_S * 1000;
    const progressToken = extra?._meta?.progressToken;
    while (wanted.some(isBusy) && Date.now() < deadline) {
      await jobs.wait(Math.min(5000, deadline - Date.now()));
      if (progressToken === undefined) continue;
      const progress = wanted.filter((page) => !isBusy(page)).length;
      await extra.sendNotification({
        method: 'notifications/progress',
        params: { progressToken, progress, total: wanted.length, message: engine.preparation() ?? `${progress} of ${wanted.length} pages read` },
      });
    }

    const lines = await Promise.all(wanted.map(async (page) => {
      const job = jobs.stateOf(page.id);
      if (job) return `- page ${page.number}: ${job.status}${job.error ? `, ${job.error}` : ''}`;
      const { items } = await drafts.read(page.id);
      const bubbles = items.filter(({ kind }) => kind === 'bubble');
      return `- page ${page.number}: ${bubbles.length} bubble(s), ${bubbles.filter((item) => !isAgreed(item)).length} disagreement(s), ${items.length - bubbles.length} possible miss(es)`;
    }));
    const left = wanted.filter(isBusy).length;
    return [
      `${describeChapter(chapter)}: ${left ? `${left} page(s) still to read, call run_ocr again. ${engine.preparation() ?? ''}` : 'every page is read. Continue with open_page.'}`,
      ...lines,
    ].join('\n');
  });

  addTool(server, 'open_page', {
    title: 'Open a page',
    description: 'Original image of a page with numbered frames (green: saved, orange: detected, dashed purple: possible miss), the saved bubbles, what both OCR models read, and the problems found.',
    input: { ...onePage, image: z.boolean().default(true).describe('false returns the text only') },
    annotations: READ_ONLY,
  }, ({ image, ...target }) => showPage(target, { withImage: image }));

  addTool(server, 'inspect_areas', {
    title: 'Zoom on areas',
    description: 'Enlarged views of bubbles or free areas, with a new OCR reading of each free area. Use it for every disagreement, shout, gray text or doubtful frame.',
    input: {
      ...onePage,
      areas: z.array(z.union([z.string(), boxField])).min(1).max(12).describe('References ("#3", "d3", "p1") or frames [x, y, width, height]'),
    },
    annotations: READ_ONLY,
  }, async ({ areas, ...target }) => {
    const page = await library.findPage(target);
    const state = await workspace.open(page);
    const targets = areas.map((area) => {
      if (Array.isArray(area)) return { name: 'area', box: workspace.readBox(area, state.canvas) };
      const { bubble, item } = workspace.resolve(area, state);
      return { name: area, box: bubble ?? item.box, item, saved: bubble?.texte_propose };
    });
    const free = targets.filter(({ item, saved }) => !item && saved === undefined);
    const readings = free.length ? await workspace.readAreas(page, free.map(({ box }) => box)) : [];
    free.forEach((entry, index) => { entry.item = readings[index]; });
    const cells = targets.map(({ name, box }) => ({
      caption: `${name} ${frame(box)}`,
      image: state.canvas,
      area: growBox(box, Math.max(12, Math.round(Math.min(box.w, box.h) * 0.3)), state.canvas),
      frame: box,
    }));
    // A shout written from top to bottom is never shown smaller than on the page.
    const tallest = Math.max(...cells.map(({ area }) => area.h));
    const sheet = drawSheet(cells, {
      columns: Math.min(4, Math.ceil(Math.sqrt(cells.length))), cellWidth: 380, cellHeight: Math.min(720, Math.max(340, tallest)),
    });
    return [
      jpeg(await toJpeg(sheet)),
      text(list(targets.map(({ name, box, item, saved }) => [
        `${name} ${frame(box)}`,
        saved === undefined ? null : `saved ${quote(saved)}`,
        item ? `Indra ${quote(item.indra)}, Falcon ${quote(item.falcon)}` : null,
      ].filter(Boolean).join(' — ')))),
    ];
  });

  addTool(server, 'review_sheet', {
    title: 'Look at several pages',
    description: 'Up to 6 pages side by side with their numbered frames, to check the frames, the order and the missing bubbles after saving.',
    input: { ...where, pages: z.array(z.number().int().positive()).min(1).max(6) },
    annotations: READ_ONLY,
  }, async (target) => {
    const { chapter, pages } = await library.findPages(target);
    const states = await mapLimit(pages, 3, (page) => workspace.open({ ...page, chapter }));
    const sheet = drawSheet(states.map((state) => ({ caption: `Page ${state.page.number}`, image: markPage(state) })), { columns: 3, cellWidth: 508, cellHeight: 796 });
    return [
      jpeg(await toJpeg(sheet)),
      text(list(states.map(({ page, bubbles }) => `Page ${page.number}: ${bubbles.map(({ texte_propose: value }, index) => `#${index + 1} ${value}`).join(' / ') || 'no bubble'}`))),
    ];
  });

  addTool(server, 'save_page', {
    title: 'Save a page',
    description: 'Saves the whole page: it becomes exactly this list, in this order. Every saved or detected bubble must be listed or discarded, otherwise nothing is written. An empty list confirms that the page has no text. Returns the saved page to look at.',
    input: {
      ...onePage,
      bubbles: z.array(z.object({
        ref: z.string().optional().describe('"d3", "p1" or "#3". Leave out for a bubble found on the image only.'),
        text: z.string().optional().describe('Final text. Required without "ref" and when the two models disagree; otherwise the text already read is kept.'),
        box: boxField.optional().describe('Frame around the text. Required without "ref"; otherwise corrects the frame.'),
      }).strict()).max(200).describe('All the bubbles of the page, in reading order'),
      discard: z.array(z.string()).default([]).describe('References that are not bubbles ("d4"), or saved bubbles to delete ("#3")'),
      image: returnImageField,
    },
    annotations: DESTRUCTIVE,
  }, async ({ bubbles, discard, image, ...target }) => {
    const { created, updated, deleted } = await workspace.save(await library.findPage(target), { bubbles, discard });
    return showPage(target, { summary: `Saved: ${bubbles.length} bubble(s) (${created} created, ${updated} updated, ${deleted} deleted).`, withImage: image });
  });

  addTool(server, 'edit_bubbles', {
    title: 'Correct saved bubbles',
    description: 'Changes, adds, removes or reorders a few saved bubbles without listing the whole page. References are positions before the call. Returns the page to look at.',
    input: {
      ...onePage,
      update: z.array(z.object({ ref: referenceField, text: z.string().optional(), box: boxField.optional() }).strict()).optional(),
      add: z.array(z.object({
        ref: z.string().optional().describe('"d3" or "p1" to take the frame of the OCR draft'),
        text: z.string().optional(),
        box: boxField.optional(),
        after: z.string().optional().describe('"#3" to place it after this bubble, "start" for the first place. Default: last.'),
      }).strict()).optional(),
      remove: z.array(referenceField).optional(),
      order: z.array(referenceField).optional().describe('Every bubble left on the page, in the new reading order, before the additions'),
      image: returnImageField,
    },
    annotations: DESTRUCTIVE,
  }, async ({ update, add, remove, order, image, ...target }) => {
    if (![update, add, remove, order].some((change) => change?.length)) throw new Error('Nothing to change: give "update", "add", "remove" or "order".');
    const { created, updated, deleted, reordered } = await workspace.edit(await library.findPage(target), { update, add, remove, order });
    return showPage(target, { summary: `Saved: ${updated} updated, ${created} added, ${deleted} deleted${reordered ? ', order changed' : ''}.`, withImage: image });
  });

  addTool(server, 'check_pages', {
    title: 'Check pages',
    description: 'Looks for forgotten detections, duplicates, frames that cut a letter, unusual writing and order changes. Errors block submit_pages. A clean result does not replace looking at the page.',
    input: somePages,
    annotations: READ_ONLY,
  }, async (target) => {
    const { chapter, pages } = await library.findPages(target);
    const states = await mapLimit(pages, 3, (page) => workspace.open({ ...page, chapter }));
    const total = (level) => states.reduce((sum, { problems }) => sum + problems.filter((problem) => problem.level === level).length, 0);
    return [
      `${describeChapter(chapter)}: ${states.reduce((sum, { bubbles }) => sum + bubbles.length, 0)} bubbles on ${states.length} pages, ${total('error')} error(s), ${total('warning')} warning(s).`,
      ...states.filter(({ problems }) => problems.length).map(({ page, problems }) => `\nPage ${page.number}\n${list(problems.map(({ level, message }) => `- ${level}: ${message}`))}`),
    ].join('\n');
  });

  addTool(server, 'submit_pages', {
    title: 'Send pages to validation',
    description: 'Sends finished pages to human validation. A page with an error, or with a warning that is not accepted, stays where it is.',
    input: {
      ...somePages,
      accept_warnings: z.boolean().default(false).describe('true once every warning of check_pages was looked at on the image and is a false alarm'),
    },
    annotations: WRITE,
  }, async ({ accept_warnings: acceptWarnings, ...target }) => {
    const { chapter, pages } = await library.findPages(target);
    const lines = [];
    let sent = 0;
    for (const page of pages) {
      const { submitted, reason } = await workspace.submit({ ...page, chapter }, { acceptWarnings });
      if (submitted) sent += 1;
      else lines.push(`- page ${page.number} not sent: ${reason}`);
    }
    return [`${describeChapter(chapter)}: ${sent} page(s) sent to validation.`, ...lines].join('\n');
  });

  addTool(server, 'chapter_report', {
    title: 'Report on a chapter',
    description: 'Markdown report in French: bubbles added by hand, discarded detections, score of each OCR model and table of the disagreements with the text finally kept.',
    input: where,
    annotations: READ_ONLY,
  }, async (target) => {
    const chapter = await library.findChapter(target);
    const pages = await mapLimit(chapter.pages, 6, async (page) => ({
      page,
      bubbles: (await api.get(`/api/pages/${page.id}/bulles`)).sort((a, b) => a.order - b.order),
      draft: await drafts.read(page.id),
    }));
    return buildReport({ chapter, pages });
  });

  addTool(server, 'pending_pages', {
    title: 'Pages waiting for validation',
    description: 'Queue of the pages submitted by the contributors, with their number of bubbles to validate.',
    input: { series: seriesField },
    annotations: READ_ONLY,
  }, async ({ series }) => {
    const manga = await library.findSeries(series);
    const pages = await api.get('/api/moderation/pages', { query: { manga: manga.slug } });
    const chapters = Map.groupBy(pages, ({ chapitres }) => chapitres.numero);
    if (!pages.length) return `No page of ${manga.title} is waiting for validation.`;
    return [
      `${pages.length} page(s) of ${manga.title} are waiting for validation:`,
      ...[...chapters].sort(([a], [b]) => a - b).map(([number, items]) => `- chapter ${number} "${items[0].chapitres.titre}": pages ${items.map((page) => page.numero_page).sort((a, b) => a - b).join(', ')} (${items.reduce((sum, page) => sum + page.pending_bubbles, 0)} bubbles)`),
    ].join('\n');
  });

  addTool(server, 'review_pages', {
    title: 'Approve or send back pages',
    description: 'Decision of a moderator on submitted pages. "approve" PUBLISHES the page and its bubbles: only when the user explicitly asks for it. "send_back" returns the page to the contributor with a comment.',
    input: {
      ...where,
      pages: z.array(z.number().int().positive()).min(1),
      decision: z.enum(['approve', 'send_back']),
      comment: z.string().max(2000).optional().describe('Reason shown to the contributor, for "send_back"'),
    },
    annotations: DESTRUCTIVE,
  }, async ({ decision, comment, ...target }) => {
    if (decision === 'send_back' && !comment?.trim()) throw new Error('Give the contributor a reason in "comment".');
    const { chapter, pages } = await library.findPages(target);
    const lines = [];
    for (const page of pages) {
      try {
        if (decision === 'approve') {
          const { publishedBubbles } = await api.put(`/api/moderation/pages/${page.id}/approve`);
          lines.push(`- page ${page.number}: published, ${publishedBubbles} bubble(s)`);
        } else {
          await api.put(`/api/moderation/pages/${page.id}/reject`, { comment });
          lines.push(`- page ${page.number}: sent back`);
        }
      } catch (error) {
        lines.push(`- page ${page.number}: unchanged, ${error.message}`);
      }
    }
    library.refresh();
    return [describeChapter(chapter), ...lines].join('\n');
  });

  addTool(server, 'bubble_history', {
    title: 'History of a bubble',
    description: 'Who created, changed, validated or refused a bubble, and when.',
    input: { ...onePage, bubble: referenceField },
    annotations: READ_ONLY,
  }, async ({ bubble: reference, ...target }) => {
    const { bubble } = workspace.resolve(reference, await workspace.open(await library.findPage(target)));
    if (!bubble) throw new Error('Only a saved bubble has a history.');
    const entries = await api.get(`/api/bulles/${bubble.id}/history`);
    return [
      `Bubble ${bubble.id} ${quote(bubble.texte_propose)}, times in UTC`,
      ...entries.map(({ created_at: date, author, action, old_data: before, new_data: after, comment }) => [
        `- ${date.slice(0, 16).replace('T', ' ')} ${author?.username ?? 'unknown'}: ${action}`,
        before?.texte_propose && after?.texte_propose && before.texte_propose !== after.texte_propose ? `${quote(before.texte_propose)} → ${quote(after.texte_propose)}` : null,
        comment ? `(${comment})` : null,
      ].filter(Boolean).join(' ')),
    ].join('\n');
  });

  addTool(server, 'save_page_description', {
    title: 'Describe a page',
    description: 'Saves the description, story arc and characters used by the semantic search, then recomputes the vectors of the page with paid providers (Voyage AI, Gemini). Use the names of list_characters.',
    input: {
      ...onePage,
      description: z.string().trim().min(1).max(20_000).describe('What happens on the page, in French, for the search'),
      arc: z.string().max(300),
      characters: z.array(z.string().trim().min(1).max(200)).max(100),
    },
    annotations: { ...DESTRUCTIVE, openWorldHint: true },
  }, async ({ description, arc, characters, ...target }) => {
    const page = await library.findPage(target);
    const { message } = await api.post('/api/analyse/page-description', { id_page: page.id, description: { content: description, metadata: { arc, characters } } });
    return `Page ${page.number}: ${message}`;
  });

  addTool(server, 'create_volume', {
    title: 'Create a volume',
    description: 'Adds an empty volume to a series.',
    input: { series: seriesField, number: z.number().int().positive(), title: z.string().trim().min(1).max(255) },
    annotations: WRITE,
  }, async ({ series, number, title }) => {
    const manga = await library.findSeries(series);
    const { id } = await api.post('/api/admin/tomes', { numero: number, titre: title }, { query: { manga: manga.slug } });
    library.refresh();
    return `Volume ${number} "${title}" of ${manga.title} created (volume id ${id}).`;
  });

  addTool(server, 'import_chapter', {
    title: 'Import a chapter',
    description: 'Creates a chapter from a .cbz or .zip file of this computer, one image per page in the order of the file names. The site finishes the import in the background: follow it with import_status.',
    input: {
      series: seriesField,
      volume: z.number().int().positive(),
      number: z.number().int().positive(),
      title: z.string().trim().min(1).max(255),
      file: z.string().describe('Absolute path of the archive'),
    },
    annotations: WRITE,
  }, async ({ series, volume: volumeNumber, number, title, file }) => {
    if (!path.isAbsolute(file) || !/\.(?:cbz|zip)$/i.test(file)) throw new Error('"file" must be the absolute path of a .cbz or .zip file.');
    const manga = await library.findSeries(series);
    const volume = (await library.tree(manga.slug)).find((candidate) => candidate.number === volumeNumber);
    if (!volume) throw new Error(`${manga.title} has no volume ${volumeNumber}: create it first with create_volume.`);
    const form = new FormData();
    form.set('tome_id', String(volume.id));
    form.set('numero', String(number));
    form.set('titre', title);
    form.set('cbzFile', await openAsBlob(file), path.basename(file));
    const { job } = await api.upload('/api/admin/chapitres/upload', form);
    library.refresh();
    return `Import ${job.id}: ${job.status}, ${job.progress.processed} of ${job.progress.total} pages.`;
  });

  addTool(server, 'import_status', {
    title: 'Follow an import',
    description: 'Progress of an import started by import_chapter.',
    input: { import_id: z.uuid() },
    annotations: READ_ONLY,
  }, async ({ import_id: id }) => {
    const { job } = await api.get(`/api/admin/chapter-imports/${id}`);
    library.refresh();
    return `Import ${job.id}: ${job.status}, ${job.progress.processed} of ${job.progress.total} pages.${job.error ? ` ${job.error.message}` : ''}`;
  });

  addReadingTools(server, { api, library, isAdmin: true });
  return server;
}
