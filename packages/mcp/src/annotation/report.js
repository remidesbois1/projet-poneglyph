import { linkDraft } from './checks.js';
import { isAgreed } from './drafts.js';

const cell = (text) => String(text).replaceAll('|', '\\|');

/** What the models read against what was finally kept, in the format of the chapter notes (French). */
export function buildReport({ chapter, pages }) {
  const totals = { bubbles: 0, read: 0, indra: 0, falcon: 0, agreed: 0, onlyIndra: 0, onlyFalcon: 0, neither: 0 };
  const rows = [];
  const added = [];
  const discarded = [];
  const agreedErrors = [];
  const unread = [];

  for (const { page, bubbles, draft } of pages) {
    totals.bubbles += bubbles.length;
    if (!draft) {
      unread.push(page.number);
      continue;
    }
    const { bubbleOf, itemOf } = linkDraft(draft, bubbles);
    bubbles.forEach(({ texte_propose: text }, index) => {
      if (itemOf.get(index)?.kind !== 'bubble') added.push(`« ${text} » (p. ${page.number})`);
    });
    for (const item of draft.items) {
      const { ref, kind, indra, falcon } = item;
      if (kind !== 'bubble') continue;
      const bubble = bubbles[bubbleOf.get(ref)];
      if (!bubble) {
        discarded.push(`p. ${page.number} (« ${falcon} »)`);
        rows.push([page.number, indra, falcon, '*écarté*']);
        continue;
      }
      const text = bubble.texte_propose;
      const isIndraRight = indra === text;
      const isFalconRight = falcon === text;
      totals.read += 1;
      totals.indra += isIndraRight;
      totals.falcon += isFalconRight;
      if (isAgreed(item)) {
        totals.agreed += 1;
        if (!isFalconRight) agreedErrors.push(`p. ${page.number} : « ${falcon} » corrigé en « ${text} »`);
        continue;
      }
      if (isIndraRight) totals.onlyIndra += 1;
      else if (isFalconRight) totals.onlyFalcon += 1;
      else totals.neither += 1;
      rows.push([page.number, indra, falcon, text]);
    }
  }

  const list = (items) => (items.length ? items.join(', ') : 'aucun');
  return [
    `# Chapitre ${chapter.number} — ${chapter.title} (tome ${chapter.volume.number})`,
    '',
    `${pages.length} pages, ${totals.bubbles} bulles enregistrées.${unread.length ? ` Pages sans lecture OCR : ${unread.join(', ')}.` : ''}`,
    '',
    '## Corrections',
    '',
    `- Bulles ajoutées, non proposées par le détecteur : ${list(added)}.`,
    `- Détections écartées : ${list(discarded)}.`,
    `- Erreurs communes aux deux modèles : ${list(agreedErrors)}.`,
    '',
    '## Modèles',
    '',
    `Sur les ${totals.read} bulles détectées et conservées, texte strictement identique au texte final :`,
    '',
    '| | Bulles exactes |',
    '| --- | --- |',
    `| Indra OCR | ${totals.indra} |`,
    `| Falcon OCR | ${totals.falcon} |`,
    '',
    `Les modèles sont d'accord sur ${totals.agreed} bulles. Sur les ${totals.read - totals.agreed} désaccords conservés, Falcon seul a raison ${totals.onlyFalcon} fois, Indra seul ${totals.onlyIndra} fois, aucun des deux ${totals.neither} fois.`,
    '',
    '## Désaccords',
    '',
    '| Page | Indra | Falcon | Retenu |',
    '| --- | --- | --- | --- |',
    ...rows.map((row) => `| ${row.map(cell).join(' | ')} |`),
    '',
  ].join('\n');
}
