const Layer = require('express/lib/router/layer');

let installed = false;

/**
 * Express 4 ignores the promise returned by a handler: a rejection became an unhandledRejection
 * and killed the process. Same behaviour as Express 5: a rejection goes to the error handler.
 */
function forwardAsyncErrors() {
  if (installed) return;
  installed = true;
  Layer.prototype.handle_request = function handleRequest(req, res, next) {
    const handler = this.handle;
    if (handler.length > 3) return next();
    try {
      const result = handler(req, res, next);
      if (typeof result?.then === 'function') {
        result.then(undefined, (error) => next(error || new Error('Handler rejected without a reason')));
      }
    } catch (error) {
      next(error);
    }
  };
}

module.exports = { forwardAsyncErrors };
