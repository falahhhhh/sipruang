// Membaca konfigurasi dari environment variable.
// Saat dijalankan di laptop, nilai diambil dari file .env (tanpa library tambahan).
// Di Vercel, nilai diisi lewat Settings → Environment Variables.
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

function loadEnv() {
  const file = path.join(ROOT, '.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (line.trim().startsWith('#')) continue;
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let val = m[2];
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[m[1]] === undefined) process.env[m[1]] = val;
  }
}
loadEnv();

const env = process.env;

module.exports = {
  ROOT,
  PORT: Number(env.PORT || 3000),
  TIMEZONE: env.TIMEZONE || 'Asia/Makassar',

  // Supabase (database)
  SUPABASE_URL: (env.SUPABASE_URL || '').replace(/\/+$/, ''),
  // Secret key (sb_secret_...) atau service_role key — HANYA dipakai di server
  SUPABASE_SECRET_KEY: env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY || '',

  // Google Calendar
  GOOGLE_CALENDAR_ID: env.GOOGLE_CALENDAR_ID || '',
  // Isi file JSON service account: boleh JSON mentah atau base64 (disarankan base64 di Vercel)
  GOOGLE_SERVICE_ACCOUNT_JSON: env.GOOGLE_SERVICE_ACCOUNT_JSON || '',
  // Alternatif untuk di laptop: lokasi file JSON
  GOOGLE_SERVICE_ACCOUNT_FILE: env.GOOGLE_SERVICE_ACCOUNT_FILE
    ? path.resolve(ROOT, env.GOOGLE_SERVICE_ACCOUNT_FILE)
    : '',
  // Bisa diganti untuk pengujian (server tiruan). Biarkan default saat dipakai sungguhan.
  GOOGLE_TOKEN_URL: env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token',
  GOOGLE_API_BASE: env.GOOGLE_API_BASE || 'https://www.googleapis.com/calendar/v3',

  // Akun admin awal (dibuat otomatis saat aplikasi pertama kali diakses)
  ADMIN_EMAIL: env.ADMIN_EMAIL || 'admin@kampus.ac.id',
  ADMIN_PASSWORD: env.ADMIN_PASSWORD || 'admin123',

  // Jam operasional ruangan
  OPEN_HOUR: env.OPEN_HOUR || '07:00',
  CLOSE_HOUR: env.CLOSE_HOUR || '21:00',
};
