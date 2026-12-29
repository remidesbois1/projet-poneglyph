import { clipBox, iou, toArray, toBox } from '../geometry.js';
import { decodeImage, toGray } from '../images.js';
import { checkPage, findOpenItems } from './checks.js';
import { isAgreed } from './drafts.js';
import { nameWords, normalizeText } from './text.js';

const SAME_BUBBLE_IOU = 0.9;
const CACHED_IMAGES = 24;
const LOCKED_STATUSES = { pending_review: 'already waits for validation', completed: 'is already validated' };

const byOrder = (a, b) => a.order - b.order || a.id - b.id;
const sameBox = (a, b) => ['x', 'y', 'w', 'h'].every((side) => a[side] === b[side]);

/** Reads and writes the bubbles of a page with the account of the session. */
export function createWorkspace({ api, library, drafts, engine }) {
  const images = new Map();
  const names = new Map();

  function image(pageId) {
    if (!images.has(pageId)) {
      const loading = api.get(`/api/pages/${pageId}/image/original`, { as: 'buffer' });
      loading.catch(() => images.delete(pageId));
      images.set(pageId, loading);
      if (images.size > CACHED_IMAGES) images.delete(images.keys().next().value);
    }
    return images.get(pageId);
  }

  function knownNames(slug) {
    if (!names.has(slug)) {
      const loading = api.get('/api/analyse/metadata-suggestions', { query: { manga: slug } }).then(({ characters }) => nameWords(characters));
      loading.catch(() => names.delete(slug));
      names.set(slug, loading);
    }
    return names.get(slug);
  }

  const readBubbles = async (pageId) => (await api.get(`/api/pages/${pageId}/bulles`)).sort(byOrder);

  /** Everything known about a page. `page` comes from the library. */
  async function open(page) {
    const [details, bubbles, draft, canvas, characters] = await Promise.all([
      api.get(`/api/pages/${page.id}`),
      readBubbles(page.id),
      drafts.read(page.id),
      image(page.id).then(decodeImage),
      knownNames(page.chapter.series.slug),
    ]);
    const isSubmitted = details.statut in LOCKED_STATUSES;
    const problems = checkPage({ bubbles, draft, page: canvas, gray: toGray(canvas), knownNames: characters, isSubmitted });
    return { page: { ...page, status: details.statut }, details, bubbles, draft, canvas, problems };
  }

  /** Resolves "#3" (position), "15519" (id), "d3" or "p1" (OCR draft). */
  function resolve(reference, { bubbles, draft }) {
    const text = String(reference).trim();
    if (/^#\d+$/.test(text)) {
      const bubble = bubbles[Number(text.slice(1)) - 1];
      if (bubble) return { bubble };
      throw new Error(`There is no bubble ${text}: the page has ${bubbles.length}.`);
    }
    if (/^\d+$/.test(text)) {
      const bubble = bubbles.find(({ id }) => id === Number(text));
      if (bubble) return { bubble };
      throw new Error(`Bubble ${text} is not on this page. Use "#${text}" for a position.`);
    }
    const item = draft?.items.find(({ ref }) => ref === text);
    if (!item) throw new Error(`Unknown reference "${text}". Use "#3" for a saved bubble, "d3" or "p1" for the OCR draft.`);
    return { item };
  }

  function readBox(box, canvas) {
    const clipped = clipBox(toBox(box), canvas);
    if (!clipped) throw new Error(`The frame [${box.join(', ')}] is outside the page (${canvas.width}×${canvas.height}).`);
    return clipped;
  }

  function readText(text) {
    const normalized = normalizeText(text);
    if (!normalized) throw new Error('A bubble cannot have an empty text: discard it instead.');
    return normalized;
  }

  /** Turns one entry of save_page into the wanted bubble: `{ id?, text, box }`. */
  function plan(entry, state, claimed) {
    const target = entry.ref === undefined ? {} : resolve(entry.ref, state);
    const { item } = target;
    const box = entry.box ? readBox(entry.box, state.canvas) : (target.bubble ?? item?.box);
    if (!box) throw new Error('A bubble without "ref" needs a "box".');
    // A bubble saved by an interrupted call is taken back instead of being created twice.
    const bubble = target.bubble ?? state.bubbles.find((saved) => !claimed.has(saved.id) && iou(saved, box) >= SAME_BUBBLE_IOU);
    if (bubble && claimed.has(bubble.id)) throw new Error(`Bubble ${entry.ref} is listed twice.`);
    if (bubble) claimed.add(bubble.id);

    let text = entry.text;
    if (text === undefined) {
      if (target.bubble) text = bubble.texte_propose;
      else if (item && isAgreed(item)) text = item.falcon;
      else if (item) throw new Error(`${item.ref} needs a "text": Indra reads "${item.indra}", Falcon reads "${item.falcon}".`);
      else throw new Error('A bubble without "ref" needs a "text".');
    }
    return { id: bubble?.id ?? null, ref: item?.ref ?? null, text: readText(text), box: toBox(toArray(box)) };
  }

  /** Applies the difference between the saved page and the wanted one, then checks what the server kept. */
  async function apply(page, saved, wanted, removed) {
    const done = { created: 0, updated: 0, deleted: 0, reordered: false };
    const savedById = new Map(saved.map((bubble) => [bubble.id, bubble]));
    try {
      const ids = [];
      for (const { id, text, box } of wanted) {
        if (id === null) {
          const { id: createdId } = await api.post('/api/bulles', { id_page: page.id, ...box, texte_propose: text });
          done.created += 1;
          ids.push(createdId);
          continue;
        }
        ids.push(id);
        const before = savedById.get(id);
        const patch = { ...(sameBox(before, box) ? {} : box), ...(before.texte_propose === text ? {} : { texte_propose: text }) };
        if (Object.keys(patch).length) {
          await api.put(`/api/bulles/${id}`, patch);
          done.updated += 1;
        }
      }
      for (const { id } of removed) {
        await api.delete(`/api/bulles/${id}`);
        done.deleted += 1;
      }
      const current = await readBubbles(page.id);
      const isOrdered = current.length === ids.length && current.every(({ id, order }, index) => id === ids[index] && order === index + 1);
      if (ids.length && !isOrdered) {
        const others = current.filter(({ id }) => !ids.includes(id));
        if (others.length) throw new Error(`someone else added ${others.length} bubble(s) to this page: open it again.`);
        await api.put('/api/bulles/reorder', { pageId: page.id, orderedBubbles: ids.map((id, index) => ({ id, order: index + 1 })) });
        done.reordered = true;
      }
      const final = await readBubbles(page.id);
      const isExact = final.length === wanted.length
        && final.every((bubble, index) => bubble.id === ids[index] && bubble.texte_propose === wanted[index].text && sameBox(bubble, wanted[index].box));
      if (!isExact) throw new Error('the server did not keep the page as sent: open it again.');
      return done;
    } catch (error) {
      const progress = `${done.created} created, ${done.updated} updated, ${done.deleted} deleted`;
      throw new Error(`The page was only partly saved (${progress}): ${error.message} Open the page again to see what is saved.`, { cause: error });
    } finally {
      library.refresh();
    }
  }

  async function readState(page) {
    const [bubbles, draft, canvas] = await Promise.all([readBubbles(page.id), drafts.read(page.id), image(page.id).then(decodeImage)]);
    return { bubbles, draft, canvas };
  }

  /** The page becomes exactly `bubbles`, in this order. Whatever is left out must be in `discard`. */
  async function save(page, { bubbles: entries, discard = [] }) {
    const state = await readState(page);
    const dropped = discard.map((reference) => resolve(reference, state));
    const removed = dropped.flatMap(({ bubble }) => (bubble ? [bubble] : []));
    const claimed = new Set();
    const errors = [];
    const wanted = entries.flatMap((entry) => {
      try {
        return [plan(entry, state, claimed)];
      } catch (error) {
        errors.push(error.message);
        return [];
      }
    });
    const contradictions = removed.filter(({ id }) => claimed.has(id));
    if (contradictions.length) errors.push('A bubble is both listed and discarded.');

    const settled = new Set([...claimed, ...removed.map(({ id }) => id)]);
    const leftBubbles = state.bubbles.flatMap((bubble, index) => (settled.has(bubble.id) ? [] : [`#${index + 1} "${bubble.texte_propose}"`]));
    const settledRefs = new Set([...wanted.map(({ ref }) => ref), ...dropped.map(({ item }) => item?.ref)]);
    const leftItems = findOpenItems(state.draft, [...wanted.map(({ box }) => box), ...removed])
      .filter(({ ref, kind }) => kind === 'bubble' && !settledRefs.has(ref));
    if (!errors.length && (leftBubbles.length || leftItems.length)) {
      errors.push(`Nothing may be forgotten: list or discard ${[...leftBubbles, ...leftItems.map(({ ref, falcon }) => `${ref} "${falcon}"`)].join(', ')}.`);
    }
    if (errors.length) throw new Error(`Nothing was saved.\n- ${errors.join('\n- ')}`);

    const done = await apply(page, state.bubbles, wanted, removed);
    await drafts.markReviewed(page.id, dropped.flatMap(({ item }) => (item ? [item.ref] : [])));
    return done;
  }

  /** Changes a few bubbles and leaves the others as they are. */
  async function edit(page, { update = [], add = [], remove = [], order }) {
    const state = await readState(page);
    const bubbleOf = (reference) => {
      const { bubble } = resolve(reference, state);
      if (!bubble) throw new Error(`${reference} is not saved yet: add it with "add".`);
      return bubble;
    };
    const wanted = new Map(state.bubbles.map((bubble) => [bubble.id, { id: bubble.id, text: bubble.texte_propose, box: toBox(toArray(bubble)) }]));
    for (const { ref, text, box } of update) {
      const target = wanted.get(bubbleOf(ref).id);
      if (text !== undefined) target.text = readText(text);
      if (box) target.box = readBox(box, state.canvas);
    }
    const removed = remove.map(bubbleOf);
    for (const { id } of removed) wanted.delete(id);

    let list = [...wanted.values()];
    if (order) {
      list = order.map((reference) => {
        const { id } = bubbleOf(reference);
        const target = wanted.get(id);
        if (!target) throw new Error(`${reference} is removed or listed twice in "order".`);
        wanted.delete(id);
        return target;
      });
      if (wanted.size) throw new Error(`"order" must list every bubble left on the page: ${wanted.size} missing.`);
    }
    const claimed = new Set(state.bubbles.map(({ id }) => id));
    for (const { after, ...entry } of add) {
      const bubble = plan(entry, state, claimed);
      const twin = list.findIndex(({ box }) => iou(box, bubble.box) >= SAME_BUBBLE_IOU);
      if (twin !== -1) throw new Error(`"${bubble.text}" is already saved as "${list[twin].text}" at the same place: use "update".`);
      const position = after === undefined ? list.length
        : (after === 'start' ? 0 : list.findIndex(({ id }) => id === bubbleOf(after).id) + 1);
      list.splice(position, 0, bubble);
    }
    return apply(page, state.bubbles, list, removed);
  }

  return {
    image,
    open,
    save,
    edit,
    resolve,
    readBox,
    readAreas: async (page, areas) => engine.readAreas(await image(page.id), areas),
    /** Sends pages to validation. Resolves with what happened to each one. */
    async submit(page, { acceptWarnings }) {
      const { page: { status }, problems, bubbles } = await open(page);
      if (LOCKED_STATUSES[status]) return { submitted: false, reason: LOCKED_STATUSES[status] };
      const blocking = problems.filter(({ level }) => level === 'error' || (level === 'warning' && !acceptWarnings));
      if (blocking.length) return { submitted: false, reason: blocking.map(({ level, message }) => `${level}: ${message}`).join('; ') };
      await api.put(`/api/pages/${page.id}/submit-review`);
      library.refresh();
      return { submitted: true, bubbles: bubbles.length };
    },
  };
}
