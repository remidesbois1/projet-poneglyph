const assert = require('node:assert/strict');
const test = require('node:test');
const express = require('express');
const { forwardAsyncErrors } = require('../src/middleware/asyncErrors');
const { errorHandler } = require('../src/middleware/errorHandler');
const { serve } = require('./helpers/routeHarness');

forwardAsyncErrors();

function failingApp(handler) {
  const router = express.Router();
  router.get('/:id', handler);
  return express().use('/items', router).use(errorHandler);
}

test('rejections and exceptions of nested async handlers reach the error handler', async (t) => {
  t.mock.method(console, 'error', () => {});
  for (const handler of [
    async () => { throw new Error('rejected'); },
    async () => { throw undefined; },
    () => { throw new Error('thrown'); },
  ]) {
    await serve(failingApp(handler), async (origin) => {
      const response = await fetch(`${origin}/items/1`);
      assert.equal(response.status, 500);
      assert.equal((await response.json()).code, 'INTERNAL_ERROR');
    });
  }
});

test('client errors keep their status without exposing their message', async (t) => {
  t.mock.method(console, 'warn', () => {});
  for (const [error, status] of [
    [Object.assign(new Error('internal detail'), { status: 415 }), 415],
    [Object.assign(new Error('internal detail'), { statusCode: 422 }), 422],
    [Object.assign(new Error('internal detail'), { name: 'MulterError', code: 'LIMIT_FILE_SIZE' }), 413],
    [Object.assign(new Error('internal detail'), { name: 'MulterError', code: 'LIMIT_UNEXPECTED_FILE' }), 400],
  ]) {
    await serve(failingApp(async () => { throw error; }), async (origin) => {
      const response = await fetch(`${origin}/items/1`);
      assert.equal(response.status, status);
      assert.doesNotMatch(await response.text(), /internal detail/);
    });
  }
  await serve(failingApp(() => {}), async (origin) => {
    assert.equal((await fetch(`${origin}/items/%E0%A4%A`)).status, 400);
  });
});

test('a failure after the start of the response closes the connection and keeps the server alive', async (t) => {
  t.mock.method(console, 'error', () => {});
  const app = failingApp(async (req, res) => {
    if (req.params.id === 'ok') return res.sendStatus(200);
    res.write('partial');
    throw new Error('storage lost');
  });
  await serve(app, async (origin) => {
    await assert.rejects(fetch(`${origin}/items/1`).then((response) => response.text()));
    assert.equal((await fetch(`${origin}/items/ok`)).status, 200);
  });
});
