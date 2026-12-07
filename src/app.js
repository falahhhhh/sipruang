// =====================================================================
// SIPRUANG — logika REST API
// Dipakai oleh dua "pintu masuk":
//   - api/index.js  → Vercel Function (online)
//   - server.js     → server lokal di laptop (npm start)
// =====================================================================
const config = require('./config');
const db = require('./db');
const gcal = require('./gcal');
const { hashPassword, verifyPassword, newToken } = require('./auth');

const SESSION_DAYS = 7;

// ---------------------------------------------------------------------
// Utilitas
// ---------------------------------------------------------------------
class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function send(res, status, data) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(data));
}

function readBody(req) {
  // Vercel kadang sudah membaca & mem-parse body ke req.body
  if (req.body !== undefined) {
    if (typeof req.body === 'string') {
      try { return Promise.resolve(req.body ? JSON.parse(req.body) : {}); }
      catch { return Promise.reject(new HttpError(400, 'Format JSON tidak valid')); }
    }
    if (Buffer.isBuffer(req.body)) {
      try { return Promise.resolve(req.body.length ? JSON.parse(req.body.toString('utf8')) : {}); }
      catch { return Promise.reject(new HttpError(400, 'Format JSON tidak valid')); }
    }
    return Promise.resolve(req.body || {});
  }
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 100 * 1024) { reject(new HttpError(413, 'Data terlalu besar')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new HttpError(400, 'Format JSON tidak valid')); }
    });
    req.on('error', reject);
  });
}

function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function todayInTz() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: config.TIMEZONE }).format(new Date());
}

const nowIso = () => new Date().toISOString();
const str = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const isTime = (v) => /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
const toId = (v) => { const n = Number(v); if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, 'ID tidak valid'); return n; };

function publicUser(u) {
  return u && { id: u.id, name: u.name, email: u.email, nim: u.nim, organization: u.organization, role: u.role };
}

// ---------------------------------------------------------------------
// Akun admin awal (dibuat sekali, saat request pertama)
// ---------------------------------------------------------------------
let adminReady = null;
function ensureAdmin() {
  if (!adminReady) {
    adminReady = (async () => {
      const admin = await db.one('users', { select: 'id', filters: { role: 'admin' } });
      if (!admin) {
        await db.insert('users', {
          name: 'Administrator',
          email: config.ADMIN_EMAIL.toLowerCase(),
          password_hash: hashPassword(config.ADMIN_PASSWORD),
          role: 'admin',
        }, { ignoreDuplicates: true, onConflict: 'email' });
        console.log(`[seed] Akun admin dibuat: ${config.ADMIN_EMAIL}`);
      }
    })().catch((err) => { adminReady = null; throw err; });
  }
  return adminReady;
}

// ---------------------------------------------------------------------
// Sesi login (disimpan di tabel sessions, jadi tetap jalan di serverless)
// ---------------------------------------------------------------------
async function getSessionUser(req) {
  const token = parseCookies(req).sid;
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  const s = await db.one('sessions', {
    select: 'user:users(*)',
    filters: { token, expires_at: ['gt', nowIso()] },
  });
  return s?.user || null;
}

async function createSession(req, res, userId) {
  const token = newToken();
  const expires = new Date(Date.now() + SESSION_DAYS * 86400 * 1000).toISOString();
  await db.insert('sessions', { token, user_id: userId, expires_at: expires });
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86400}${secure}`);
  // Bersihkan sesi kedaluwarsa (pengganti setInterval, karena serverless tidak berjalan terus)
  db.remove('sessions', { expires_at: ['lt', nowIso()] }).catch(() => {});
}

// ---------------------------------------------------------------------
// Logika peminjaman
// ---------------------------------------------------------------------
const getBooking = (id) => db.one('booking_details', { filters: { id } });

async function validateBookingInput(body) {
  const data = {
    roomId: Number(body.room_id),
    date: str(body.date, 10),
    start: str(body.start_time, 5),
    end: str(body.end_time, 5),
    purpose: str(body.purpose, 300),
    participants: Number(body.participants || 1),
  };
  if (!Number.isInteger(data.roomId) || data.roomId <= 0) throw new HttpError(400, 'Ruangan wajib dipilih');
  if (!isDate(data.date)) throw new HttpError(400, 'Tanggal tidak valid');
  if (!isTime(data.start) || !isTime(data.end)) throw new HttpError(400, 'Format jam tidak valid (HH:MM)');
  if (data.start >= data.end) throw new HttpError(400, 'Jam selesai harus setelah jam mulai');
  if (data.start < config.OPEN_HOUR || data.end > config.CLOSE_HOUR) {
    throw new HttpError(400, `Peminjaman hanya bisa antara jam ${config.OPEN_HOUR} – ${config.CLOSE_HOUR}`);
  }
  if (data.date < todayInTz()) throw new HttpError(400, 'Tanggal peminjaman tidak boleh di masa lalu');
  if (data.purpose.length < 3) throw new HttpError(400, 'Keperluan wajib diisi');
  if (!Number.isInteger(data.participants) || data.participants < 1) throw new HttpError(400, 'Jumlah peserta tidak valid');

  const room = await db.one('rooms', { filters: { id: data.roomId } });
  if (!room) throw new HttpError(404, 'Ruangan tidak ditemukan');
  if (data.participants > room.capacity) {
    throw new HttpError(400, `Jumlah peserta melebihi kapasitas ${room.name} (${room.capacity} orang)`);
  }
  return data;
}

// Simpan lewat fungsi SQL: cek bentrok + simpan berjalan dalam satu transaksi terkunci
function saveBooking(id, userId, d) {
  return db.rpc('sipruang_save_booking', {
    p_id: id, p_user_id: userId, p_room_id: d.roomId, p_date: d.date,
    p_start: d.start, p_end: d.end, p_purpose: d.purpose, p_participants: d.participants,
  });
}

// ---------------------------------------------------------------------
// Daftar route API
// ---------------------------------------------------------------------
const routes = [];
const route = (method, pattern, handler, opts = {}) => routes.push({ method, pattern, handler, ...opts });
// opts.auth: true (harus login) | 'admin' (harus admin)

// ---------- Auth ----------
route('POST', /^\/api\/auth\/register$/, async ({ req, res, body }) => {
  const name = str(body.name, 100);
  const email = str(body.email, 150).toLowerCase();
  const password = typeof body.password === 'string' ? body.password : '';
  if (name.length < 2) throw new HttpError(400, 'Nama wajib diisi');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Email tidak valid');
  if (password.length < 6) throw new HttpError(400, 'Password minimal 6 karakter');
  if (await db.one('users', { select: 'id', filters: { email } })) throw new HttpError(409, 'Email sudah terdaftar');
  const user = await db.insert('users', {
    name, email, nim: str(body.nim, 30) || null, organization: str(body.organization, 100) || null,
    password_hash: hashPassword(password),
  });
  await createSession(req, res, user.id);
  return { status: 201, data: { user: publicUser(user) } };
});

route('POST', /^\/api\/auth\/login$/, async ({ req, res, body }) => {
  const email = str(body.email, 150).toLowerCase();
  const user = email ? await db.one('users', { filters: { email } }) : null;
  if (!user || !verifyPassword(String(body.password || ''), user.password_hash)) {
    throw new HttpError(401, 'Email atau password salah');
  }
  await createSession(req, res, user.id);
  return { data: { user: publicUser(user) } };
});

route('POST', /^\/api\/auth\/logout$/, async ({ req, res }) => {
  const token = parseCookies(req).sid;
  if (token && /^[a-f0-9]{64}$/.test(token)) await db.remove('sessions', { token });
  res.setHeader('Set-Cookie', 'sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
  return { data: { ok: true } };
});

route('GET', /^\/api\/auth\/me$/, async ({ user }) => ({ data: { user: publicUser(user) } }), { auth: true });

// ---------- Info integrasi ----------
route('GET', /^\/api\/calendar\/status$/, async () => ({ data: gcal.status() }), { auth: true });

// ---------- Ruangan (CRUD) ----------
route('GET', /^\/api\/rooms$/, async () => ({
  data: await db.select('room_details', { order: 'building.asc,name.asc' }),
}), { auth: true });

function validateRoom(body) {
  const d = {
    name: str(body.name, 100),
    building: str(body.building, 100),
    capacity: Number(body.capacity),
    facilities: str(body.facilities, 300),
  };
  if (d.name.length < 2) throw new HttpError(400, 'Nama ruangan wajib diisi');
  if (d.building.length < 1) throw new HttpError(400, 'Gedung wajib diisi');
  if (!Number.isInteger(d.capacity) || d.capacity < 1) throw new HttpError(400, 'Kapasitas harus angka ≥ 1');
  return d;
}

route('POST', /^\/api\/rooms$/, async ({ body }) => {
  const d = validateRoom(body);
  if (await db.one('rooms', { select: 'id', filters: { name: d.name } })) throw new HttpError(409, 'Nama ruangan sudah ada');
  return { status: 201, data: await db.insert('rooms', d) };
}, { auth: 'admin' });

route('PUT', /^\/api\/rooms\/(\d+)$/, async ({ body, params }) => {
  const id = toId(params[0]);
  if (!await db.one('rooms', { select: 'id', filters: { id } })) throw new HttpError(404, 'Ruangan tidak ditemukan');
  const d = validateRoom(body);
  if (await db.one('rooms', { select: 'id', filters: { name: d.name, id: ['neq', id] } })) throw new HttpError(409, 'Nama ruangan sudah ada');
  const [room] = await db.update('rooms', { id }, d);
  // Nama/gedung ruangan ikut tampil di event -> perbarui event yang masih akan datang
  const affected = await db.select('bookings', {
    select: 'id', filters: { room_id: id, status: 'disetujui', date: ['gte', todayInTz()] },
  });
  for (const b of affected) await gcal.syncBooking(b.id);
  return { data: { room, resynced: affected.length } };
}, { auth: 'admin' });

route('DELETE', /^\/api\/rooms\/(\d+)$/, async ({ params }) => {
  const id = toId(params[0]);
  const used = await db.select('bookings', { select: 'id', filters: { room_id: id } });
  if (used.length > 0) throw new HttpError(409, `Ruangan tidak bisa dihapus karena memiliki ${used.length} riwayat peminjaman`);
  const deleted = await db.remove('rooms', { id });
  if (!deleted.length) throw new HttpError(404, 'Ruangan tidak ditemukan');
  return { data: { ok: true } };
}, { auth: 'admin' });

// ---------- Peminjaman ----------
route('GET', /^\/api\/bookings$/, async ({ user, query }) => {
  const filters = {};
  if (user.role !== 'admin' || query.get('mine') === '1') filters.user_id = user.id;
  if (query.get('status')) filters.status = query.get('status');
  if (query.get('date') && isDate(query.get('date'))) filters.date = query.get('date');
  const rows = await db.select('booking_details', { filters, order: 'date.desc,start_time.desc' });
  // pengajuan "menunggu" ditampilkan paling atas
  rows.sort((a, b) => (a.status === 'menunggu' ? 0 : 1) - (b.status === 'menunggu' ? 0 : 1));
  return { data: rows };
}, { auth: true });

route('POST', /^\/api\/bookings$/, async ({ user, body }) => {
  const d = await validateBookingInput(body);
  const id = await saveBooking(null, user.id, d);
  return { status: 201, data: await getBooking(id) };
}, { auth: true });

route('PUT', /^\/api\/bookings\/(\d+)$/, async ({ user, body, params }) => {
  const b = await getBooking(toId(params[0]));
  if (!b) throw new HttpError(404, 'Peminjaman tidak ditemukan');
  if (b.user_id !== user.id) throw new HttpError(403, 'Anda hanya bisa mengubah peminjaman milik sendiri');
  if (b.status !== 'menunggu') throw new HttpError(409, 'Hanya peminjaman berstatus "menunggu" yang bisa diubah');
  const d = await validateBookingInput(body);
  await saveBooking(b.id, user.id, d);
  return { data: await getBooking(b.id) };
}, { auth: true });

route('POST', /^\/api\/bookings\/(\d+)\/cancel$/, async ({ user, params }) => {
  const b = await getBooking(toId(params[0]));
  if (!b) throw new HttpError(404, 'Peminjaman tidak ditemukan');
  if (b.user_id !== user.id && user.role !== 'admin') throw new HttpError(403, 'Tidak diizinkan');
  if (!['menunggu', 'disetujui'].includes(b.status)) throw new HttpError(409, 'Peminjaman ini sudah tidak aktif');
  await db.update('bookings', { id: b.id }, { status: 'dibatalkan', updated_at: nowIso() });
  await gcal.syncBooking(b.id); // hapus event di Google Calendar jika ada
  return { data: await getBooking(b.id) };
}, { auth: true });

route('POST', /^\/api\/bookings\/(\d+)\/approve$/, async ({ params }) => {
  const id = toId(params[0]);
  await db.rpc('sipruang_approve_booking', { p_id: id }); // cek bentrok + setujui (terkunci)
  await gcal.syncBooking(id); // buat event di Google Calendar
  return { data: await getBooking(id) };
}, { auth: 'admin' });

route('POST', /^\/api\/bookings\/(\d+)\/reject$/, async ({ body, params }) => {
  const b = await getBooking(toId(params[0]));
  if (!b) throw new HttpError(404, 'Peminjaman tidak ditemukan');
  if (!['menunggu', 'disetujui'].includes(b.status)) throw new HttpError(409, 'Peminjaman ini sudah tidak aktif');
  const reason = str(body.reason, 300);
  if (reason.length < 3) throw new HttpError(400, 'Alasan penolakan wajib diisi');
  await db.update('bookings', { id: b.id }, { status: 'ditolak', reject_reason: reason, updated_at: nowIso() });
  await gcal.syncBooking(b.id); // jika sebelumnya disetujui, event ikut dihapus
  return { data: await getBooking(b.id) };
}, { auth: 'admin' });

route('POST', /^\/api\/bookings\/(\d+)\/resync$/, async ({ params }) => {
  const b = await getBooking(toId(params[0]));
  if (!b) throw new HttpError(404, 'Peminjaman tidak ditemukan');
  await gcal.syncBooking(b.id);
  return { data: await getBooking(b.id) };
}, { auth: 'admin' });

route('DELETE', /^\/api\/bookings\/(\d+)$/, async ({ params }) => {
  const b = await getBooking(toId(params[0]));
  if (!b) throw new HttpError(404, 'Peminjaman tidak ditemukan');
  await gcal.deleteEventForRemovedBooking(b);
  await db.remove('bookings', { id: b.id });
  return { data: { ok: true } };
}, { auth: 'admin' });

// ---------- Jadwal ruangan per tanggal ----------
route('GET', /^\/api\/schedule$/, async ({ query }) => {
  const date = query.get('date') || todayInTz();
  if (!isDate(date)) throw new HttpError(400, 'Tanggal tidak valid');
  const [rooms, bookings] = await Promise.all([
    db.select('rooms', { order: 'building.asc,name.asc' }),
    db.select('booking_details', {
      filters: { date, status: ['in', ['menunggu', 'disetujui']] }, order: 'start_time.asc',
    }),
  ]);
  return {
    data: {
      date, open: config.OPEN_HOUR, close: config.CLOSE_HOUR, rooms,
      bookings: bookings.map((b) => ({
        id: b.id, room_id: b.room_id, start_time: b.start_time, end_time: b.end_time,
        purpose: b.purpose, status: b.status, user_name: b.user_name, user_org: b.user_org, sync_status: b.sync_status,
      })),
    },
  };
}, { auth: true });

// ---------- Pengguna ----------
route('GET', /^\/api\/users$/, async () => ({
  data: await db.select('user_details', { order: 'role.asc,name.asc' }),
}), { auth: 'admin' });

route('PUT', /^\/api\/users\/(\d+)\/role$/, async ({ user, body, params }) => {
  const id = toId(params[0]);
  if (id === user.id) throw new HttpError(409, 'Tidak bisa mengubah peran akun sendiri');
  const role = body.role === 'admin' ? 'admin' : 'peminjam';
  const updated = await db.update('users', { id }, { role });
  if (!updated.length) throw new HttpError(404, 'Pengguna tidak ditemukan');
  return { data: { ok: true } };
}, { auth: 'admin' });

route('DELETE', /^\/api\/users\/(\d+)$/, async ({ user, params }) => {
  const id = toId(params[0]);
  if (id === user.id) throw new HttpError(409, 'Tidak bisa menghapus akun sendiri');
  // Hapus dulu event Google Calendar milik peminjaman pengguna ini
  const bookings = await db.select('bookings', { filters: { user_id: id, gcal_event_id: ['not.is', 'null'] } });
  for (const b of bookings) await gcal.deleteEventForRemovedBooking(b);
  const deleted = await db.remove('users', { id });
  if (!deleted.length) throw new HttpError(404, 'Pengguna tidak ditemukan');
  return { data: { ok: true } };
}, { auth: 'admin' });

// ---------- Log sinkronisasi & statistik ----------
route('GET', /^\/api\/sync-logs$/, async () => ({
  data: await db.select('sync_log_details', { order: 'id.desc', limit: 100 }),
}), { auth: 'admin' });

route('GET', /^\/api\/stats$/, async () => ({
  data: await db.rpc('sipruang_stats', { p_today: todayInTz() }),
}), { auth: 'admin' });

// ---------- Cek kesehatan (berguna setelah deploy) ----------
route('GET', /^\/api\/health$/, async () => {
  const out = { database: 'belum dikonfigurasi', google_calendar: gcal.isConfigured() ? 'terkonfigurasi' : 'mode offline' };
  if (db.isConfigured()) {
    try { await db.select('rooms', { select: 'id', limit: 1 }); out.database = 'terhubung'; }
    catch (e) { out.database = `error: ${e.message}`; }
  }
  return { data: out };
});

// ---------------------------------------------------------------------
// Handler utama
// ---------------------------------------------------------------------
async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  try {
    let match = null;
    let r = null;
    for (const candidate of routes) {
      const m = url.pathname.match(candidate.pattern);
      if (m) { match = m; if (candidate.method === req.method) { r = candidate; break; } }
    }
    if (!r) throw new HttpError(match ? 405 : 404, match ? 'Metode tidak didukung' : 'Endpoint tidak ditemukan');

    let user = null;
    if (r.auth || r.pattern.source.includes('auth')) {
      await ensureAdmin();
      user = await getSessionUser(req);
    }
    if (r.auth && !user) throw new HttpError(401, 'Silakan login terlebih dahulu');
    if (r.auth === 'admin' && user.role !== 'admin') throw new HttpError(403, 'Hanya admin yang boleh mengakses');

    const body = ['POST', 'PUT', 'PATCH'].includes(req.method) ? await readBody(req) : {};
    const result = await r.handler({ req, res, user, body, query: url.searchParams, params: match.slice(1) });
    send(res, result.status || 200, result.data);
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error(err);
    const known = err instanceof HttpError || err instanceof db.DbError;
    send(res, status, { error: known ? err.message : 'Terjadi kesalahan pada server' });
  }
}

module.exports = { handle };
