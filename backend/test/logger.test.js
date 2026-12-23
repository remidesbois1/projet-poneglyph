const assert = require('node:assert/strict');
const test = require('node:test');

const { captureConsole, createLogger, redactString, sanitizeLogValue } = require('../src/utils/logger');
const { requestContext } = require('../src/utils/requestContext');

test('structured logger recursively redacts credentials, personal data and query text', () => {
  const nested = {
    authorization: 'Bearer top-secret',
    payload: {
      email: 'reader@example.com',
      raw_query: 'a private search',
      query_length: 16,
      query_fingerprint: 'a'.repeat(64),
    },
  };
  nested.circular = nested;

  const sanitized = sanitizeLogValue(nested);
  assert.equal(sanitized.authorization, '[REDACTED]');
  assert.equal(sanitized.payload.email, '[REDACTED]');
  assert.equal(sanitized.payload.raw_query, '[REDACTED]');
  assert.equal(sanitized.payload.query_length, 16);
  assert.equal(sanitized.payload.query_fingerprint, 'a'.repeat(64));
  assert.equal(sanitized.circular, '[CIRCULAR]');
});

test('structured logger removes bearer tokens, URL secrets and emails from error strings', () => {
  const output = [];
  const sink = {
    log: (line) => output.push(line),
    warn: (line) => output.push(line),
    error: (line) => output.push(line),
  };
  const logger = createLogger({ sink });
  logger.error('upstream_failure', {
    detail: 'Bearer abc.def.ghi failed at https://example.test/path?key=secret for me@example.com',
    error: Object.assign(new Error('upstream refused me@example.com', { cause: new Error('token=x&key=secret') }), { code: 'UPSTREAM_FAILED' }),
  });

  assert.equal(output.length, 1);
  const record = JSON.parse(output[0]);
  assert.equal(record.error.code, 'UPSTREAM_FAILED');
  assert.equal(record.error.message, 'upstream refused [REDACTED_EMAIL]');
  assert.match(record.error.stack, /logger\.test\.js/);
  assert.equal(record.error.cause.message, 'token=x&key=[REDACTED]');
  assert.doesNotMatch(output[0], /abc\.def|secret|me@example\.com/);
});

test('configured secrets and known key formats never reach a line, even across the length limit', () => {
  const jwt = `eyJhbGciOiJIUzI1NiJ9.${'a'.repeat(200)}.signature`;
  for (const secret of [
    process.env.SUPABASE_SERVICE_ROLE_KEY, process.env.R2_SECRET_ACCESS_KEY,
    jwt, `AIza${'B'.repeat(35)}`, `pa-${'c'.repeat(40)}`, `sk-proj-${'d'.repeat(40)}`,
  ]) {
    for (const padding of [0, 500]) {
      const line = redactString(`${'x'.repeat(padding)} call failed with ${secret} at 10:00`);
      assert.doesNotMatch(line, new RegExp(secret.slice(0, 12)), `${secret.slice(0, 6)} after ${padding}`);
    }
  }
  assert.match(redactString('https://r2.test/k?X-Amz-Signature=abcdef&x=1'), /X-Amz-Signature=\[REDACTED\]&x=1/);
  assert.equal(redactString('page 12 is missing'), 'page 12 is missing');
});

test('captured console calls become structured lines tied to their request', () => {
  const lines = [];
  const original = { log: console.log, info: console.info, warn: console.warn, error: console.error };
  Object.assign(console, { log: (line) => lines.push(line), warn: (line) => lines.push(line), error: (line) => lines.push(line) });
  try {
    captureConsole();
    requestContext.run({ requestId: 'request-1' }, () => {
      console.error('Erreur upload:', new Error('bucket missing'), { email: 'a@b.test', page: 4 });
    });
  } finally {
    Object.assign(console, original);
  }
  assert.equal(lines.length, 1);
  const record = JSON.parse(lines[0]);
  assert.equal(record.level, 'error');
  assert.equal(record.request_id, 'request-1');
  assert.equal(record.error.message, 'bucket missing');
  assert.match(record.message, /^Erreur upload: .*page: 4/);
  assert.doesNotMatch(lines[0], /a@b\.test/);
});
