const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const express = require('express');

const { configureClientIp, parseTrustedProxyCidrs } = require('../src/config/trustedProxy');

test('trusted proxy configuration fails closed and accepts explicit IP ranges only', () => {
  assert.equal(parseTrustedProxyCidrs(undefined), false);
  assert.equal(parseTrustedProxyCidrs('   '), false);
  assert.deepEqual(
    parseTrustedProxyCidrs('203.0.113.10/32, 2001:db8:1234::/48'),
    ['203.0.113.10/32', '2001:db8:1234::/48']
  );
  assert.deepEqual(parseTrustedProxyCidrs('203.0.113.10'), ['203.0.113.10']);

  for (const unsafe of [
    '0.0.0.0/0',
    '::/0',
    'proxy.example.test',
    '203.0.113.10/not-a-prefix',
    '203.0.113.10/33',
    '2001:db8::/129',
  ]) {
    assert.throws(() => parseTrustedProxyCidrs(unsafe));
  }
});

async function readRequestIp(headers, trustedProxies = null) {
  const app = express();
  configureClientIp(app, trustedProxies);
  app.get('/', (req, res) => res.json({ ip: req.ip }));
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const response = await fetch(`http://127.0.0.1:${port}`, { headers });
    return (await response.json()).ip;
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

const VISITOR = '198.51.100.25';
const CLOUDFLARE_NODE = '172.71.10.20';
const DOCKER_GATEWAY = '172.18.0.1';

test('the visitor address survives every form of the Cloudflare and Coolify chain', async () => {
  for (const forwarded of [
    // The proxy only reports its own peer: a Cloudflare node, or the Docker gateway that hides it.
    CLOUDFLARE_NODE,
    DOCKER_GATEWAY,
    // The proxy keeps the chain received from Cloudflare.
    `${VISITOR}, ${CLOUDFLARE_NODE}`,
    `6.6.6.6, ${VISITOR}, ${CLOUDFLARE_NODE}, ${DOCKER_GATEWAY}`,
  ]) {
    assert.equal(await readRequestIp({ 'x-forwarded-for': forwarded, 'cf-connecting-ip': VISITOR }), VISITOR, forwarded);
  }
});

test('a client reaching the origin without Cloudflare cannot choose its address', async () => {
  assert.equal(await readRequestIp({ 'x-forwarded-for': VISITOR, 'cf-connecting-ip': '6.6.6.6' }), VISITOR);
  assert.equal(await readRequestIp({ 'x-forwarded-for': `6.6.6.6, ${VISITOR}`, 'cf-connecting-ip': '6.6.6.6' }), VISITOR);
});

test('explicit ranges replace the private networks trusted by default', async () => {
  const spoofed = { 'x-forwarded-for': VISITOR, 'cf-connecting-ip': VISITOR };
  assert.equal(await readRequestIp(spoofed, ['203.0.113.10/32']), '127.0.0.1');
  assert.equal(await readRequestIp(spoofed, ['127.0.0.1/32']), VISITOR);
});

test('an invalid Cloudflare header is ignored', async () => {
  assert.equal(await readRequestIp({ 'cf-connecting-ip': 'not-an-address' }), '127.0.0.1');
});
