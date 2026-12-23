const HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  // The API only serves JSON and images, never a page.
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  // The site is isolated with COEP require-corp and shows images from this origin.
  'Cross-Origin-Resource-Policy': 'cross-origin',
};

function createSecurityHeaders({ https = false } = {}) {
  const headers = https ? { ...HEADERS, 'Strict-Transport-Security': 'max-age=31536000' } : HEADERS;
  return function securityHeaders(req, res, next) {
    res.set(headers);
    next();
  };
}

module.exports = { createSecurityHeaders };
