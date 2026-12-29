/**
 * Reads pages in the background, one at a time: a chapter takes longer than most clients wait for a tool.
 * Calling `start` again only adds the pages that have no draft yet.
 */
export function createOcrJobs({ engine, drafts, workspace }) {
  const states = new Map();
  const queue = [];
  let running = null;

  async function drain() {
    while (queue.length) {
      const page = queue.shift();
      states.set(page.id, { status: 'reading' });
      // The next image downloads while this page is being read.
      if (queue.length) workspace.image(queue[0].id).catch(() => {});
      try {
        await drafts.create(page.id, await engine.readPage(await workspace.image(page.id)));
        states.delete(page.id);
      } catch (error) {
        states.set(page.id, { status: 'failed', error: error.message });
      }
    }
  }

  return {
    async start(pages, { force = false } = {}) {
      for (const page of pages) {
        const isWaiting = ['queued', 'reading'].includes(states.get(page.id)?.status);
        if (isWaiting || (!force && await drafts.read(page.id))) continue;
        states.set(page.id, { status: 'queued' });
        queue.push(page);
      }
      running ??= drain().finally(() => { running = null; });
    },
    /** Resolves when every queued page is read, or after `timeoutMs`. */
    async wait(timeoutMs) {
      if (!running) return;
      let timer;
      await Promise.race([running, new Promise((resolve) => { timer = setTimeout(resolve, timeoutMs); })]);
      clearTimeout(timer);
    },
    stateOf: (pageId) => states.get(pageId) ?? null,
  };
}
