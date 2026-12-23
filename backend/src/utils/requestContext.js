const { AsyncLocalStorage } = require('node:async_hooks');

// Holds { requestId } for everything a request triggers, so log lines can be tied to it.
const requestContext = new AsyncLocalStorage();

module.exports = { requestContext };
