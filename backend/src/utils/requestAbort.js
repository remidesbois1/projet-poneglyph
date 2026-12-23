function abortError(message = 'The client closed the request.') {
  return Object.assign(new Error(message), { name: 'AbortError' });
}

// Aborts when the client disconnects before the response is sent, or after timeoutMs.
// The request's own "aborted" event does not fire once its body has been read.
function createRequestAbort(res, { timeoutMs } = {}) {
  const controller = new AbortController();
  let timedOut = false;
  const timeout = timeoutMs && setTimeout(() => {
    timedOut = true;
    controller.abort(abortError('The request exceeded its time budget.'));
  }, timeoutMs);
  const onClose = () => {
    if (!res.writableFinished) controller.abort(abortError());
  };
  res.once('close', onClose);
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    clientGone: () => controller.signal.aborted && !timedOut,
    cleanup() {
      clearTimeout(timeout);
      res.removeListener('close', onClose);
    },
  };
}

// Stops waiting on abort. The shared work behind the promise keeps running for other callers.
function raceAbort(promise, signal) {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

module.exports = { createRequestAbort, raceAbort };
