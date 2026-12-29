import { coverage, iou, matchBoxes } from '../geometry.js';
import { findCutLetters } from '../ocr/ink.js';
import { isAgreed } from './drafts.js';
import { lintText } from './text.js';

const SAME_PLACE_IOU = 0.5;
const quote = (text) => `"${text}"`;

/** Draft items by saved bubble index: `{ bubbleOf: Map(ref → index), itemOf: Map(index → item) }`. */
export function linkDraft(draft, bubbles) {
  const items = draft?.items ?? [];
  const pairs = matchBoxes(items.map(({ box }) => box), bubbles, SAME_PLACE_IOU);
  return {
    bubbleOf: new Map(pairs.map(([item, bubble]) => [items[item].ref, bubble])),
    itemOf: new Map(pairs.map(([item, bubble]) => [bubble, items[item]])),
  };
}

/** Draft items that still need a decision: no saved bubble is at their place and nobody discarded them. */
export function findOpenItems(draft, bubbles) {
  // A candidate is often a single letter of a bubble that is already framed: being inside it is enough.
  const overlap = { bubble: iou, possible: coverage };
  return (draft?.items ?? []).filter(({ ref, kind, box }) => !draft.discarded.includes(ref)
    && (kind === 'bubble' || !draft.reviewedAt)
    && !bubbles.some((bubble) => overlap[kind](bubble, box) >= SAME_PLACE_IOU));
}

function findOrderChanges(bubbles, itemOf) {
  const ranks = bubbles.map((_, index) => itemOf.get(index)).map((item) => (item?.kind === 'bubble' ? Number(item.ref.slice(1)) : null));
  const known = ranks.flatMap((rank, index) => (rank === null ? [] : [{ rank, index }]));
  return known.slice(1).flatMap(({ rank, index }, i) => (rank < known[i].rank ? [`#${known[i].index + 1} before #${index + 1}`] : []));
}

/**
 * Problems of a page: `{ level, message, ref? }`. An `error` blocks the submission, a `warning` has to
 * be looked at, an `info` is only worth a glance. `ref` is the draft item waiting for a decision.
 */
export function checkPage({ bubbles, draft, page, gray = null, knownNames = [], isSubmitted = false }) {
  const problems = [];
  const report = (level, message, ref) => problems.push({ level, message, ref });
  const { itemOf } = linkDraft(draft, bubbles);

  if (!bubbles.length && !draft?.reviewedAt && !isSubmitted) report('error', 'no bubble is saved: annotate the page, or confirm that it has no text with save_page and an empty list');
  for (const { ref, kind, source, falcon } of findOpenItems(draft, bubbles)) {
    if (kind === 'possible') report('info', `${ref} (${source}, ${quote(falcon)}) may be a missed bubble`, ref);
    else if (bubbles.length || draft.reviewedAt) report('error', `detected bubble ${ref} (${quote(falcon)}) is neither saved nor discarded`, ref);
  }

  bubbles.forEach((bubble, index) => {
    const name = `#${index + 1}`;
    if (bubble.x + bubble.w > page.width || bubble.y + bubble.h > page.height) report('error', `${name} leaves the page (${page.width}×${page.height})`);
    const twin = bubbles.findIndex((other, position) => position > index && iou(bubble, other) > 0.6);
    if (twin !== -1) report('error', `${name} and #${twin + 1} frame the same place`);
    for (const problem of lintText(bubble.texte_propose, knownNames)) report('warning', `${name} ${quote(bubble.texte_propose)}: ${problem}`);
    const item = itemOf.get(index);
    if (item && isAgreed(item) && item.falcon !== bubble.texte_propose) report('info', `${name} ${quote(bubble.texte_propose)}: both models read ${quote(item.falcon)}`);
    const wider = gray && findCutLetters(gray, bubble);
    if (wider) report('warning', `${name} ${quote(bubble.texte_propose)}: the frame seems to cut a letter, [${[wider.x, wider.y, wider.w, wider.h].join(', ')}] would hold it`);
  });

  const changes = findOrderChanges(bubbles, itemOf);
  if (changes.length) report('info', `the order differs from the reading-order model: ${changes.join(', ')}`);
  return problems;
}
