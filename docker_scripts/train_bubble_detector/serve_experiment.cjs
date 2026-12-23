// A loopback viewer for generated reports, without serving data or credentials.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const root = fs.realpathSync(process.argv[2]);
const port = Number(process.argv[3] || 8771);
http.createServer((req, res) => {
  try {
    if (!['GET', 'HEAD'].includes(req.method)) return res.writeHead(405).end();
    let route = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    if (route === '/') route = fs.existsSync(path.join(root, 'report.html')) ? '/report.html' : '/dashboard.html';
    if (!/^\/(dashboard\.html|report\.html|assets\/[a-zA-Z0-9_-]+\.(png|svg))$/.test(route)) return res.writeHead(404).end();
    const file = fs.realpathSync(path.resolve(root, '.' + route));
    if (!file.startsWith(root + path.sep) || !fs.statSync(file).isFile()) return res.writeHead(403).end();
    const mime = {'.html': 'text/html; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml'};
    res.writeHead(200, {'Content-Type': mime[path.extname(file)], 'Cache-Control': 'no-store'});
    if (req.method === 'HEAD') res.end(); else fs.createReadStream(file).pipe(res);
  } catch { res.writeHead(404).end(); }
}).listen(port, '127.0.0.1', () => console.log(`One Piece experiment: http://127.0.0.1:${port}`));
