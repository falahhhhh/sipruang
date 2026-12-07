// =====================================================================
// Integrasi Google Calendar API (sistem lain yang terhubung lewat jaringan)
// ---------------------------------------------------------------------
// Autentikasi memakai Service Account:
//   1. Buat JWT yang ditandatangani private key service account (RS256)
//   2. Tukar JWT dengan access token di endpoint OAuth Google
//   3. Pakai access token untuk memanggil REST API Google Calendar
// Semua dibuat dengan modul bawaan Node.js (crypto + fetch), tanpa library.
// =====================================================================
const fs = require('node:fs');
const crypto = require('node:crypto');
const config = require('./config');
const db = require('./db');

let serviceAccount = null;
let cachedToken = null; // { token, exp }

function parseServiceAccount(raw) {
  const text = raw.trim().startsWith('{') ? raw : Buffer.from(raw.trim(), 'base64').toString('utf8');
  const json = JSON.parse(text);
  if (!json.client_email || !json.private_key) throw new Error('Isi service account tidak valid');
  return json;
}

function loadServiceAccount() {
  if (serviceAccount) return serviceAccount;
  if (config.GOOGLE_SERVICE_ACCOUNT_JSON) {
    // Di Vercel: isi JSON disimpan di environment variable (mentah atau base64)
    serviceAccount = parseServiceAccount(config.GOOGLE_SERVICE_ACCOUNT_JSON);
  } else if (config.GOOGLE_SERVICE_ACCOUNT_FILE && fs.existsSync(config.GOOGLE_SERVICE_ACCOUNT_FILE)) {
    // Di laptop: boleh juga berupa file
    serviceAccount = parseServiceAccount(fs.readFileSync(config.GOOGLE_SERVICE_ACCOUNT_FILE, 'utf8'));
  }
  return serviceAccount;
}

function isConfigured() {
  try {
    return Boolean(config.GOOGLE_CALENDAR_ID && loadServiceAccount());
  } catch {
    return false;
  }
}

function status() {
  let email = null;
  try { email = loadServiceAccount()?.client_email || null; } catch { /* abaikan */ }
  return {
    configured: isConfigured(),
    calendarId: config.GOOGLE_CALENDAR_ID || null,
    serviceAccountEmail: email,
    timezone: config.TIMEZONE,
  };
}

const b64url = (buf) => Buffer.from(buf).toString('base64url');

async function getAccessToken() {
  const now = Math.floor(Date.now() / 1000);
  if (cachedToken && cachedToken.exp - 60 > now) return cachedToken.token;

  const sa = loadServiceAccount();
  const header = { alg: 'RS256', typ: 'JWT' };
  const claims = {
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/calendar',
    aud: config.GOOGLE_TOKEN_URL,
    iat: now,
    exp: now + 3600,
  };
  const unsigned = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`;
  const signature = crypto.sign('RSA-SHA256', Buffer.from(unsigned), sa.private_key);
  const assertion = `${unsigned}.${b64url(signature)}`;

  const res = await fetch(config.GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
    signal: AbortSignal.timeout(10000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new Error(`Gagal mendapat token Google: ${data.error_description || data.error || res.status}`);
  }
  cachedToken = { token: data.access_token, exp: now + (data.expires_in || 3600) };
  return cachedToken.token;
}

async function calendarRequest(method, pathPart, body) {
  const token = await getAccessToken();
  const url = `${config.GOOGLE_API_BASE}/calendars/${encodeURIComponent(config.GOOGLE_CALENDAR_ID)}/events${pathPart}`;
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(10000),
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error?.message || `Google Calendar API error ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

// Ubah data peminjaman menjadi format event Google Calendar
function toEvent(b) {
  return {
    summary: `[${b.room_name}] ${b.purpose}`,
    location: `${b.room_name}, ${b.building}`,
    description:
      `Peminjam: ${b.user_name}${b.user_org ? ` (${b.user_org})` : ''}\n` +
      `Keperluan: ${b.purpose}\n` +
      `Jumlah peserta: ${b.participants}\n` +
      `ID peminjaman: #${b.id}\n\n` +
      `Dibuat otomatis oleh SIPRUANG (Sistem Peminjaman Ruangan Kampus).`,
    start: { dateTime: `${b.date}T${b.start_time}:00`, timeZone: config.TIMEZONE },
    end: { dateTime: `${b.date}T${b.end_time}:00`, timeZone: config.TIMEZONE },
    extendedProperties: { private: { sipruangBookingId: String(b.id) } },
  };
}

function getBookingFull(id) {
  return db.one('booking_details', { filters: { id } });
}

async function log(bookingId, action, result, message, started) {
  try {
    await db.insert('sync_logs', {
      booking_id: bookingId, action, result, message: message || null, duration_ms: Date.now() - started,
    });
  } catch (err) {
    console.error('[sync_logs]', err.message); // log gagal tidak boleh menggagalkan proses utama
  }
}

function setSync(bookingId, syncStatus, eventId, error) {
  return db.update('bookings', { id: bookingId }, {
    sync_status: syncStatus, gcal_event_id: eventId, sync_error: error || null, updated_at: new Date().toISOString(),
  });
}

/**
 * Menyamakan kondisi Google Calendar dengan kondisi peminjaman di database.
 * - Peminjaman "disetujui"  -> event harus ada (dibuat / diperbarui)
 * - Status lain            -> event harus tidak ada (dihapus jika ada)
 * Fungsi ini idempoten: aman dipanggil ulang (dipakai juga untuk tombol "Sinkron ulang").
 */
async function syncBooking(bookingId) {
  const b = await getBookingFull(bookingId);
  if (!b) return;
  const shouldExist = b.status === 'disetujui';
  const action = shouldExist ? (b.gcal_event_id ? 'update' : 'create') : 'delete';
  const started = Date.now();

  if (!shouldExist && !b.gcal_event_id) {
    await setSync(b.id, 'belum', null, null);
    return;
  }

  if (!isConfigured()) {
    await setSync(b.id, shouldExist ? 'offline' : 'belum', shouldExist ? b.gcal_event_id : null,
      'Google Calendar belum dikonfigurasi (mode offline)');
    await log(b.id, action, 'offline', 'Google Calendar belum dikonfigurasi', started);
    return;
  }

  try {
    if (action === 'create') {
      const ev = await calendarRequest('POST', '', toEvent(b));
      await setSync(b.id, 'tersinkron', ev.id, null);
      await log(b.id, action, 'sukses', `Event dibuat (id ${ev.id})`, started);
    } else if (action === 'update') {
      try {
        await calendarRequest('PUT', `/${encodeURIComponent(b.gcal_event_id)}`, toEvent(b));
        await setSync(b.id, 'tersinkron', b.gcal_event_id, null);
        await log(b.id, action, 'sukses', `Event diperbarui (id ${b.gcal_event_id})`, started);
      } catch (err) {
        if (err.status !== 404 && err.status !== 410) throw err;
        // Event terhapus manual di Google Calendar -> buat ulang
        const ev = await calendarRequest('POST', '', toEvent(b));
        await setSync(b.id, 'tersinkron', ev.id, null);
        await log(b.id, 'create', 'sukses', `Event lama hilang, dibuat ulang (id ${ev.id})`, started);
      }
    } else {
      try {
        await calendarRequest('DELETE', `/${encodeURIComponent(b.gcal_event_id)}`);
      } catch (err) {
        if (err.status !== 404 && err.status !== 410) throw err; // sudah terhapus = OK
      }
      await setSync(b.id, 'belum', null, null);
      await log(b.id, action, 'sukses', `Event dihapus (id ${b.gcal_event_id})`, started);
    }
  } catch (err) {
    const msg = err.status ? err.message : `Tidak bisa terhubung ke Google (${err.message})`;
    await setSync(b.id, 'gagal', b.gcal_event_id, msg);
    await log(b.id, action, 'gagal', msg, started);
  }
}

// Hapus event milik peminjaman yang akan dihapus permanen dari database
async function deleteEventForRemovedBooking(booking) {
  if (!booking.gcal_event_id) return;
  const started = Date.now();
  if (!isConfigured()) {
    await log(booking.id, 'delete', 'offline', 'Google Calendar belum dikonfigurasi', started);
    return;
  }
  try {
    await calendarRequest('DELETE', `/${encodeURIComponent(booking.gcal_event_id)}`);
    await log(booking.id, 'delete', 'sukses', `Event dihapus (id ${booking.gcal_event_id})`, started);
  } catch (err) {
    if (err.status === 404 || err.status === 410) {
      await log(booking.id, 'delete', 'sukses', 'Event sudah tidak ada di Google Calendar', started);
    } else {
      await log(booking.id, 'delete', 'gagal', err.message, started);
    }
  }
}

module.exports = { isConfigured, status, syncBooking, deleteEventForRemovedBooking };
