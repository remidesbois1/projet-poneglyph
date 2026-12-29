import fs from 'node:fs/promises';
import path from 'node:path';

const VERSION = 1;

/**
 * OCR results waiting for a decision, one file per page, so that a chapter survives a restart.
 * Items: `{ ref: 'd1' | 'p1', kind: 'bubble' | 'possible', source, score, box, indra, falcon }`.
 */
export function createDraftStore(directory) {
  const fileOf = (pageId) => path.join(directory, `${Number(pageId)}.json`);

  async function write(pageId, draft) {
    await fs.mkdir(directory, { recursive: true });
    const temporary = `${fileOf(pageId)}.${process.pid}.tmp`;
    await fs.writeFile(temporary, JSON.stringify(draft));
    await fs.rename(temporary, fileOf(pageId));
    return draft;
  }

  return {
    async read(pageId) {
      try {
        const draft = JSON.parse(await fs.readFile(fileOf(pageId), 'utf8'));
        return draft.version === VERSION ? draft : null;
      } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
      }
    },
    /** Replaces the reading of a page. Earlier decisions pointed to the old references. */
    create(pageId, { width, height, items }) {
      const counters = { bubble: 0, possible: 0 };
      return write(pageId, {
        version: VERSION,
        width,
        height,
        readAt: new Date().toISOString(),
        reviewedAt: null,
        discarded: [],
        items: items.map((item) => {
          counters[item.kind] += 1;
          return { ref: `${item.kind === 'bubble' ? 'd' : 'p'}${counters[item.kind]}`, ...item };
        }),
      });
    },
    async markReviewed(pageId, discarded) {
      const draft = await this.read(pageId);
      if (!draft) return null;
      return write(pageId, {
        ...draft,
        reviewedAt: new Date().toISOString(),
        discarded: [...new Set([...draft.discarded, ...discarded])],
      });
    },
  };
}

export const isAgreed = ({ indra, falcon }) => Boolean(indra) && indra === falcon;
