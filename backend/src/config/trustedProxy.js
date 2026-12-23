const net = require('node:net');
const express = require('express');

const MAX_TRUSTED_PROXY_RANGES = 64;

// Production chain: visitor -> Cloudflare -> Coolify proxy (Docker network) -> API.
const PRIVATE_PROXIES = ['loopback', 'linklocal', 'uniquelocal'];
// https://www.cloudflare.com/ips-v4 and https://www.cloudflare.com/ips-v6
const CLOUDFLARE_RANGES = [
  '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18',
  '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17',
  '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
  '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32',
  '2a06:98c0::/29', '2c0f:f248::/32',
];

function parseTrustedProxyCidrs(value) {
  if (typeof value !== 'string' || value.trim() === '') return false;
  const ranges = value.split(',').map((entry) => entry.trim()).filter(Boolean);
  if (ranges.length === 0) return false;
  if (ranges.length > MAX_TRUSTED_PROXY_RANGES) {
    throw new Error('TRUSTED_PROXY_CIDRS contains too many ranges.');
  }

  for (const range of ranges) {
    const parts = range.split('/');
    if (parts.length > 2) throw new Error(`Invalid trusted proxy range: ${range}`);
    const family = net.isIP(parts[0]);
    if (!family) throw new Error(`Invalid trusted proxy address: ${range}`);
    if (parts.length === 1) continue;

    if (!/^\d+$/.test(parts[1])) throw new Error(`Invalid trusted proxy prefix: ${range}`);
    const prefix = Number(parts[1]);
    const maximum = family === 4 ? 32 : 128;
    if (prefix < 1 || prefix > maximum) {
      throw new Error(`Unsafe trusted proxy prefix: ${range}`);
    }
  }
  return ranges;
}

/**
 * Makes req.ip the visitor address for every limiter, ban and log line.
 * `trustedProxies` (TRUSTED_PROXY_CIDRS) replaces the private ranges trusted by default.
 */
function configureClientIp(app, trustedProxies) {
  app.set('trust proxy', [...(trustedProxies || PRIVATE_PROXIES), ...CLOUDFLARE_RANGES]);
  const isTrusted = app.get('trust proxy fn');
  const { get: forwardedIp } = Object.getOwnPropertyDescriptor(express.request, 'ip');
  Object.defineProperty(app.request, 'ip', {
    configurable: true,
    enumerable: true,
    get() {
      const ip = forwardedIp.call(this);
      const visitor = this.headers['cf-connecting-ip'];
      // The Coolify proxy drops Cloudflare's X-Forwarded-For, so the whole chain can be our own
      // infrastructure. Only then is CF-Connecting-IP believed: a direct client keeps its own address.
      return net.isIP(visitor) && isTrusted(ip, 0) ? visitor : ip;
    },
  });
}

module.exports = { configureClientIp, parseTrustedProxyCidrs };
