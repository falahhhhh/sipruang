// =====================================================================
// Akses database Supabase lewat REST API (PostgREST) memakai fetch bawaan.
// Tidak butuh library tambahan dan cocok untuk serverless (Vercel):
// setiap query adalah satu request HTTPS, tanpa koneksi database yang harus dijaga.
// =====================================================================
const config = require('./config');

class DbError extends Error {
  constructor(message, status, detail) {
    super(message);
    this.status = status;
    this.detail = detail;
  }
}

function isConfigured() {
  return Boolean(config.SUPABASE_URL && config.SUPABASE_SECRET_KEY);
}

function headers(extra = {}) {
  const key = config.SUPABASE_SECRET_KEY;
  const h = { apikey: key, 'Content-Type': 'application/json', ...extra };
  // Kunci lama (service_role) berbentuk JWT dan juga dikirim sebagai Bearer token
  if (key.startsWith('eyJ')) h.Authorization = `Bearer ${key}`;
  return h;
}

// Ubah objek filter menjadi query PostgREST.
// Contoh: { id: 5 } -> id=eq.5 ; { date: ['gte', '2026-12-01'] } -> date=gte.2026-12-01
// { status: ['in', ['a','b']] } -> status=in.(a,b)
function buildQuery({ select, filters = {}, order, limit } = {}) {
  const q = new URLSearchParams();
  if (select) q.set('select', select);
  for (const [col, v] of Object.entries(filters)) {
    if (v === undefined) continue;
    if (Array.isArray(v)) {
      const [op, val] = v;
      q.append(col, op === 'in' ? `in.(${val.map((x) => `"${String(x).replace(/"/g, '\\"')}"`).join(',')})` : `${op}.${val}`);
    } else if (v === null) {
      q.append(col, 'is.null');
    } else {
      q.append(col, `eq.${v}`);
    }
  }
  if (order) q.set('order', order);
  if (limit) q.set('limit', String(limit));
  const s = q.toString();
  return s ? `?${s}` : '';
}

async function request(method, path, { body, prefer } = {}) {
  if (!isConfigured()) {
    throw new DbError('Database belum dikonfigurasi: isi SUPABASE_URL dan SUPABASE_SECRET_KEY', 500);
  }
  let res;
  try {
    res = await fetch(`${config.SUPABASE_URL}/rest/v1/${path}`, {
      method,
      headers: headers(prefer ? { Prefer: prefer } : {}),
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    throw new DbError(`Tidak bisa terhubung ke database Supabase (${err.message})`, 503);
  }
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    // Error dari fungsi SQL membawa kode status di "hint" (mis. 409 = bentrok)
    const hinted = Number(data?.hint);
    if (hinted >= 400 && hinted < 500) throw new DbError(data.message, hinted);
    if (data?.code === '23505') throw new DbError('Data sudah ada (duplikat)', 409, data);
    if (data?.code === '23503') throw new DbError('Data masih dipakai oleh data lain', 409, data);
    console.error('[supabase]', res.status, data);
    throw new DbError('Terjadi kesalahan pada database', 500, data);
  }
  return data;
}

const db = {
  isConfigured,
  DbError,

  // SELECT banyak baris
  select(table, opts = {}) {
    return request('GET', `${table}${buildQuery({ select: '*', ...opts })}`);
  },

  // SELECT satu baris (atau null)
  async one(table, opts = {}) {
    const rows = await db.select(table, { ...opts, limit: 1 });
    return rows[0] || null;
  },

  // INSERT, mengembalikan baris yang dibuat
  async insert(table, row, { ignoreDuplicates, onConflict } = {}) {
    const prefer = ['return=representation'];
    if (ignoreDuplicates) prefer.push('resolution=ignore-duplicates');
    const q = onConflict ? `?on_conflict=${onConflict}` : '';
    const rows = await request('POST', `${table}${q}`, { body: row, prefer: prefer.join(',') });
    return Array.isArray(rows) ? rows[0] || null : rows;
  },

  // UPDATE, mengembalikan baris yang berubah
  update(table, filters, changes) {
    return request('PATCH', `${table}${buildQuery({ filters })}`, { body: changes, prefer: 'return=representation' });
  },

  // DELETE, mengembalikan baris yang terhapus
  remove(table, filters) {
    return request('DELETE', `${table}${buildQuery({ filters })}`, { prefer: 'return=representation' });
  },

  // Panggil fungsi SQL (RPC)
  rpc(fn, args = {}) {
    return request('POST', `rpc/${fn}`, { body: args });
  },
};

module.exports = db;
