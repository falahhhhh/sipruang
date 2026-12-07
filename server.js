// =====================================================================
// SIPRUANG — server lokal untuk dijalankan di laptop (npm start)
// Di Vercel file ini TIDAK dipakai: tampilan disajikan dari folder public/
// dan API dijalankan oleh api/index.js.
// =====================================================================
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const config = require('./src/config');
const db = require('./src/db');
const gcal = require('./src/gcal');
const { handle } = require('./src/app');

const PUBLIC_DIR = path.join(__dirname, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json',
};

function serveStatic(pathname, res) {
  const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  const file = path.join(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); return res.end('Forbidden'); }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Halaman tidak ditemukan');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  });
}

const server = http.createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  if (pathname.startsWith('/api/')) return handle(req, res);
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
  return serveStatic(pathname, res);
});

server.listen(config.PORT, () => {
  const g = gcal.status();
  console.log(`\nSIPRUANG berjalan di http://localhost:${config.PORT}`);
  console.log(db.isConfigured()
    ? `Database: Supabase (${config.SUPABASE_URL})`
    : 'Database: BELUM DIKONFIGURASI — isi SUPABASE_URL dan SUPABASE_SECRET_KEY di .env');
  console.log(g.configured
    ? `Google Calendar: TERHUBUNG (kalender ${g.calendarId}, service account ${g.serviceAccountEmail})`
    : 'Google Calendar: BELUM DIKONFIGURASI — berjalan dalam mode offline');
});
