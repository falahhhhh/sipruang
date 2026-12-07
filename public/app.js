// =====================================================================
// SIPRUANG — tampilan web (JavaScript biasa, tanpa framework)
// =====================================================================
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];

const state = { user: null, gcal: null, view: null, rooms: [] };

// ---------- Utilitas ----------
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const BULAN = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const HARI = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
function fmtDate(iso, withDay = true) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return `${withDay ? HARI[dt.getDay()] + ', ' : ''}${d} ${BULAN[m - 1]} ${y}`;
}
function fmtDateTime(ts) {
  // Supabase mengirim waktu dalam format ISO (mis. 2026-12-07T05:30:00+00:00)
  const d = new Date(ts.includes('T') ? ts : ts.replace(' ', 'T') + 'Z');
  return d.toLocaleString('id-ID', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });
}
function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const toMin = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };

const STATUS_LABEL = { menunggu: 'Menunggu', disetujui: 'Disetujui', ditolak: 'Ditolak', dibatalkan: 'Dibatalkan' };
const SYNC_LABEL = { tersinkron: 'Tersinkron', gagal: 'Gagal sinkron', offline: 'Belum tersinkron (offline)', belum: '—' };
const statusBadge = (s) => `<span class="badge ${s}">${STATUS_LABEL[s] || s}</span>`;
function syncBadge(b) {
  if (b.status !== 'disetujui' && b.sync_status === 'belum') return '<span class="sub">—</span>';
  return `<span class="badge ${b.sync_status}" title="${esc(b.sync_error || '')}">📅 ${SYNC_LABEL[b.sync_status]}</span>`;
}

async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || 'GET',
    headers: opts.body ? { 'Content-Type': 'application/json' } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    credentials: 'same-origin',
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/api/auth/login' && path !== '/api/auth/me') { showAuth(); }
  if (!res.ok) throw new Error(data.error || `Kesalahan ${res.status}`);
  return data;
}

function toast(msg, type = '') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

// Jalankan aksi dengan tombol dikunci sementara (mencegah klik ganda)
async function withBusy(btn, fn) {
  if (btn) btn.disabled = true;
  try { await fn(); } catch (e) { toast(e.message, 'error'); } finally { if (btn) btn.disabled = false; }
}

// ---------- Modal ----------
function openModal(title, html) {
  $('#modal-title').textContent = title;
  $('#modal-body').innerHTML = html;
  $('#modal').classList.remove('hidden');
  const first = $('#modal-body input, #modal-body select, #modal-body textarea');
  if (first) first.focus();
}
function closeModal() { $('#modal').classList.add('hidden'); $('#modal-body').innerHTML = ''; }
$('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal' || e.target.hasAttribute('data-close')) closeModal(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

function confirmBox(title, message, okLabel = 'Ya, lanjutkan', danger = true) {
  return new Promise((resolve) => {
    openModal(title, `<p style="margin-top:0;line-height:1.5">${message}</p>
      <div class="actions"><button class="btn" data-no>Batal</button>
      <button class="btn ${danger ? 'danger' : 'primary'}" data-yes>${okLabel}</button></div>`);
    $('#modal-body [data-no]').onclick = () => { closeModal(); resolve(false); };
    $('#modal-body [data-yes]').onclick = () => { closeModal(); resolve(true); };
  });
}

// ---------- Login / daftar ----------
function showAuth() {
  state.user = null;
  $('#app-screen').classList.add('hidden');
  $('#auth-screen').classList.remove('hidden');
}
$$('[data-auth-tab]').forEach((t) => t.addEventListener('click', () => {
  $$('[data-auth-tab]').forEach((x) => x.classList.toggle('active', x === t));
  $('#login-form').classList.toggle('hidden', t.dataset.authTab !== 'login');
  $('#register-form').classList.toggle('hidden', t.dataset.authTab !== 'register');
}));
$('#login-form').addEventListener('submit', (e) => {
  e.preventDefault();
  withBusy(e.submitter, async () => {
    const { user } = await api('/api/auth/login', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
    e.target.reset();
    await startApp(user);
  });
});
$('#register-form').addEventListener('submit', (e) => {
  e.preventDefault();
  withBusy(e.submitter, async () => {
    const { user } = await api('/api/auth/register', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
    e.target.reset();
    toast('Akun berhasil dibuat', 'ok');
    await startApp(user);
  });
});
$('#logout-btn').addEventListener('click', async () => {
  await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
  showAuth();
});

// ---------- Navigasi ----------
const NAV = {
  peminjam: [
    { id: 'ajukan', label: 'Ajukan Peminjaman', icon: '＋' },
    { id: 'saya', label: 'Peminjaman Saya', icon: '☰' },
    { id: 'jadwal', label: 'Jadwal Ruangan', icon: '▦' },
  ],
  admin: [
    { id: 'pengajuan', label: 'Pengajuan', icon: '✓' },
    { id: 'jadwal', label: 'Jadwal Ruangan', icon: '▦' },
    { id: 'ruangan', label: 'Data Ruangan', icon: '⌂' },
    { id: 'pengguna', label: 'Pengguna', icon: '☺' },
    { id: 'sinkron', label: 'Log Sinkronisasi', icon: '⇄' },
  ],
};

async function startApp(user) {
  state.user = user;
  $('#auth-screen').classList.add('hidden');
  $('#app-screen').classList.remove('hidden');
  $('#me-name').textContent = user.name;
  $('#me-role').textContent = user.role === 'admin' ? 'Administrator' : (user.organization || 'Peminjam');
  $('#me-avatar').textContent = user.name.trim()[0].toUpperCase();
  state.gcal = await api('/api/calendar/status').catch(() => null);
  renderGcalBadge();
  $('#nav').innerHTML = NAV[user.role].map((n) =>
    `<button class="nav-item" data-nav="${n.id}"><span>${n.icon}</span>${n.label}<span class="count hidden"></span></button>`).join('');
  $$('[data-nav]').forEach((b) => b.addEventListener('click', () => go(b.dataset.nav)));
  const fromHash = location.hash.slice(1);
  go(NAV[user.role].some((n) => n.id === fromHash) ? fromHash : NAV[user.role][0].id);
}

function renderGcalBadge() {
  const g = state.gcal;
  const el = $('#gcal-badge');
  if (g?.configured) { el.className = 'gcal-badge on'; el.innerHTML = '<span class="dot"></span>Google Calendar terhubung'; }
  else { el.className = 'gcal-badge off'; el.innerHTML = '<span class="dot"></span>Google Calendar: mode offline'; }
}

function setTitle(title, sub) { $('#page-title').textContent = title; $('#page-sub').textContent = sub || ''; }

async function refreshPendingCount() {
  if (state.user?.role !== 'admin') return;
  const s = await api('/api/stats').catch(() => null);
  const el = $('[data-nav="pengajuan"] .count');
  if (!el || !s) return;
  el.textContent = s.pending;
  el.classList.toggle('hidden', !s.pending);
  return s;
}

async function go(view, params = {}) {
  state.view = view;
  history.replaceState(null, '', `#${view}`);
  $$('[data-nav]').forEach((b) => b.classList.toggle('active', b.dataset.nav === view));
  $('#view').innerHTML = '<div class="card empty">Memuat…</div>';
  try {
    await VIEWS[view](params);
  } catch (e) {
    $('#view').innerHTML = `<div class="card empty">${esc(e.message)}</div>`;
  }
  refreshPendingCount();
}

async function loadRooms() { state.rooms = await api('/api/rooms'); return state.rooms; }

// =====================================================================
// Halaman
// =====================================================================
const VIEWS = {};

// ---------- Form peminjaman (dipakai untuk ajukan & ubah) ----------
function bookingFormHtml(b = {}) {
  const opts = state.rooms.map((r) =>
    `<option value="${r.id}" ${r.id === b.room_id ? 'selected' : ''}>${esc(r.name)} — ${esc(r.building)} (${r.capacity} org)</option>`).join('');
  return `
    <label>Ruangan<select name="room_id" required><option value="">— Pilih ruangan —</option>${opts}</select></label>
    <div class="row3">
      <label>Tanggal<input type="date" name="date" min="${todayISO()}" value="${esc(b.date || '')}" required></label>
      <label>Jam mulai<input type="time" name="start_time" value="${esc(b.start_time || '')}" required></label>
      <label>Jam selesai<input type="time" name="end_time" value="${esc(b.end_time || '')}" required></label>
    </div>
    <label>Jumlah peserta<input type="number" name="participants" min="1" value="${esc(b.participants || 1)}" required></label>
    <label>Keperluan<textarea name="purpose" required placeholder="mis. Rapat kerja HIMA TI">${esc(b.purpose || '')}</textarea></label>`;
}

// Panel ketersediaan ruangan pada tanggal terpilih
async function renderAvailability(form, panel, excludeId) {
  const roomId = Number(form.room_id.value);
  const date = form.date.value;
  const room = state.rooms.find((r) => r.id === roomId);
  if (!room || !date) {
    panel.innerHTML = '<p class="hint">Pilih ruangan dan tanggal untuk melihat jadwal yang sudah terisi.</p>';
    return;
  }
  const sch = await api(`/api/schedule?date=${date}`);
  const list = sch.bookings.filter((b) => b.room_id === roomId && b.id !== excludeId);
  panel.innerHTML = `
    <div class="room-info"><b>${esc(room.name)}</b> · ${esc(room.building)}<br>
      Kapasitas ${room.capacity} orang · ${esc(room.facilities || 'Tanpa keterangan fasilitas')}</div>
    <p class="hint" style="margin-bottom:10px">Jadwal terisi pada <b>${fmtDate(date)}</b> (jam operasional ${sch.open}–${sch.close}):</p>
    ${list.length ? `<div class="slot-list">${list.map((b) => `
      <div class="slot ${b.status}"><span><b>${b.start_time}–${b.end_time}</b> · ${esc(b.purpose)}<span class="sub">${esc(b.user_name)}${b.user_org ? ' · ' + esc(b.user_org) : ''}</span></span>${statusBadge(b.status)}</div>`).join('')}</div>`
      : '<div class="free">✓ Ruangan kosong sepanjang hari ini</div>'}`;
}

VIEWS.ajukan = async () => {
  setTitle('Ajukan Peminjaman', 'Isi formulir, lalu tunggu persetujuan admin.');
  await loadRooms();
  $('#view').innerHTML = `
    <div class="grid-2">
      <div class="card">
        <div class="card-head"><h3>Formulir peminjaman</h3></div>
        <form id="book-form" class="form">${bookingFormHtml()}
          <button class="btn primary" type="submit">Kirim pengajuan</button>
        </form>
      </div>
      <div class="card">
        <div class="card-head"><h3>Ketersediaan ruangan</h3></div>
        <div id="avail"></div>
      </div>
    </div>`;
  const form = $('#book-form');
  const refresh = () => renderAvailability(form, $('#avail')).catch((e) => toast(e.message, 'error'));
  form.room_id.addEventListener('change', refresh);
  form.date.addEventListener('change', refresh);
  refresh();
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    withBusy(e.submitter, async () => {
      await api('/api/bookings', { method: 'POST', body: Object.fromEntries(new FormData(form)) });
      toast('Pengajuan terkirim. Status: menunggu persetujuan admin.', 'ok');
      go('saya');
    });
  });
};

// ---------- Peminjaman saya ----------
VIEWS.saya = async () => {
  setTitle('Peminjaman Saya', 'Pantau status pengajuan dan sinkronisasi ke Google Calendar.');
  const list = await api('/api/bookings?mine=1');
  $('#view').innerHTML = `<div class="card"><div class="table-wrap"><table>
    <thead><tr><th>Ruangan</th><th>Waktu</th><th>Keperluan</th><th>Status</th><th>Google Calendar</th><th></th></tr></thead>
    <tbody>${list.length ? list.map((b) => `<tr>
      <td><b>${esc(b.room_name)}</b><span class="sub">${esc(b.building)}</span></td>
      <td>${fmtDate(b.date)}<span class="sub">${b.start_time}–${b.end_time}</span></td>
      <td>${esc(b.purpose)}<span class="sub">${b.participants} peserta</span>
        ${b.reject_reason ? `<span class="sub" style="color:var(--red)">Alasan ditolak: ${esc(b.reject_reason)}</span>` : ''}</td>
      <td>${statusBadge(b.status)}</td>
      <td>${syncBadge(b)}</td>
      <td class="act">
        ${b.status === 'menunggu' ? `<button class="btn sm" data-edit="${b.id}">Ubah</button>` : ''}
        ${['menunggu', 'disetujui'].includes(b.status) ? `<button class="btn sm danger" data-cancel="${b.id}">Batalkan</button>` : ''}
      </td></tr>`).join('') : '<tr><td colspan="6" class="empty">Belum ada peminjaman. <a href="#ajukan" data-goto="ajukan">Ajukan sekarang</a></td></tr>'}
    </tbody></table></div></div>`;

  $$('[data-goto]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); go(a.dataset.goto); }));
  $$('[data-cancel]').forEach((btn) => btn.addEventListener('click', async () => {
    const b = list.find((x) => x.id === Number(btn.dataset.cancel));
    const ok = await confirmBox('Batalkan peminjaman?',
      `Peminjaman <b>${esc(b.room_name)}</b> pada ${fmtDate(b.date)} ${b.start_time}–${b.end_time} akan dibatalkan.` +
      (b.status === 'disetujui' ? ' Event di Google Calendar juga akan dihapus.' : ''), 'Ya, batalkan');
    if (!ok) return;
    withBusy(btn, async () => {
      await api(`/api/bookings/${b.id}/cancel`, { method: 'POST' });
      toast('Peminjaman dibatalkan', 'ok');
      go('saya');
    });
  }));
  $$('[data-edit]').forEach((btn) => btn.addEventListener('click', async () => {
    const b = list.find((x) => x.id === Number(btn.dataset.edit));
    await loadRooms();
    openModal('Ubah pengajuan', `<form id="edit-form" class="form">${bookingFormHtml(b)}
      <div id="edit-avail"></div>
      <div class="actions"><button type="button" class="btn" data-close>Batal</button><button class="btn primary" type="submit">Simpan</button></div></form>`);
    const form = $('#edit-form');
    const refresh = () => renderAvailability(form, $('#edit-avail'), b.id).catch(() => {});
    form.room_id.addEventListener('change', refresh);
    form.date.addEventListener('change', refresh);
    refresh();
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      withBusy(e.submitter, async () => {
        await api(`/api/bookings/${b.id}`, { method: 'PUT', body: Object.fromEntries(new FormData(form)) });
        closeModal();
        toast('Pengajuan diperbarui', 'ok');
        go('saya');
      });
    });
  }));
};

// ---------- Jadwal ruangan (timeline) ----------
VIEWS.jadwal = async (params = {}) => {
  setTitle('Jadwal Ruangan', 'Lihat pemakaian semua ruangan pada tanggal tertentu.');
  const date = params.date || todayISO();
  const sch = await api(`/api/schedule?date=${date}`);
  const open = toMin(sch.open), close = toMin(sch.close);
  const span = close - open;
  const hours = [];
  for (let m = open; m <= close; m += 60) hours.push(m);
  const pct = (t) => ((toMin(t) - open) / span) * 100;
  const g = state.gcal;

  $('#view').innerHTML = `
    <div class="card">
      <div class="card-head">
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <button class="btn sm" data-shift="-1">‹</button>
          <input type="date" id="sched-date" value="${date}" style="width:auto">
          <button class="btn sm" data-shift="1">›</button>
          <button class="btn sm" data-shift="0">Hari ini</button>
          <b style="margin-left:6px">${fmtDate(date)}</b>
        </div>
        <div class="legend"><span><i style="background:var(--green-soft);border:1px solid #a9d8bb"></i>Disetujui</span>
          <span><i style="background:var(--amber-soft);border:1px solid #efcf95"></i>Menunggu</span></div>
      </div>
      <div class="table-wrap"><div class="timeline" style="--hours:${hours.length - 1}">
        <div class="tl-head"><div></div><div class="tl-hours">${hours.map((m) =>
          `<span style="left:${((m - open) / span) * 100}%">${String(m / 60).padStart(2, '0')}:00</span>`).join('')}</div></div>
        ${sch.rooms.map((r) => `<div class="tl-row">
          <div class="tl-room">${esc(r.name)}<span>${esc(r.building)} · ${r.capacity} org</span></div>
          <div class="tl-track">${sch.bookings.filter((b) => b.room_id === r.id).map((b) => `
            <div class="tl-block ${b.status}" style="left:${pct(b.start_time)}%;width:${pct(b.end_time) - pct(b.start_time)}%"
              title="${b.start_time}–${b.end_time} · ${esc(b.purpose)} · ${esc(b.user_name)} (${STATUS_LABEL[b.status]})">
              <b>${esc(b.purpose)}</b>${b.start_time}–${b.end_time}</div>`).join('')}</div>
        </div>`).join('')}
      </div></div>
    </div>
    <div class="card">
      <div class="card-head"><h3>📅 Google Calendar</h3>
        ${g?.configured ? `<a class="btn sm" target="_blank" rel="noopener" href="https://calendar.google.com/calendar/u/0/r?cid=${encodeURIComponent(g.calendarId)}">Buka di Google Calendar ↗</a>` : ''}</div>
      ${g?.configured
        ? `<p class="hint" style="margin-bottom:12px">Kalender di bawah diambil langsung dari server Google. Peminjaman yang disetujui muncul di sini secara otomatis.</p>
           <iframe class="gcal-embed" src="https://calendar.google.com/calendar/embed?src=${encodeURIComponent(g.calendarId)}&ctz=${encodeURIComponent(g.timezone)}&mode=WEEK&dates=${date.replaceAll('-', '')}/${date.replaceAll('-', '')}"></iframe>`
        : '<p class="hint">Google Calendar belum dihubungkan. Isi <code>GOOGLE_CALENDAR_ID</code> dan file service account di <code>.env</code> (lihat README.md), lalu jalankan ulang server.</p>'}
    </div>`;

  const dateInput = $('#sched-date');
  dateInput.addEventListener('change', () => go('jadwal', { date: dateInput.value }));
  $$('[data-shift]').forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.shift === '0') return go('jadwal', { date: todayISO() });
    const [y, m, d] = date.split('-').map(Number);
    const nd = new Date(y, m - 1, d + Number(b.dataset.shift));
    go('jadwal', { date: `${nd.getFullYear()}-${String(nd.getMonth() + 1).padStart(2, '0')}-${String(nd.getDate()).padStart(2, '0')}` });
  }));
};

// ---------- Admin: pengajuan ----------
VIEWS.pengajuan = async (params = {}) => {
  setTitle('Pengajuan Peminjaman', 'Setujui atau tolak pengajuan. Yang disetujui otomatis dikirim ke Google Calendar.');
  const filter = params.status ?? 'menunggu';
  const [stats, list] = await Promise.all([
    api('/api/stats'),
    api(`/api/bookings${filter ? `?status=${filter}` : ''}`),
  ]);
  const filters = [['menunggu', 'Menunggu'], ['disetujui', 'Disetujui'], ['ditolak', 'Ditolak'], ['dibatalkan', 'Dibatalkan'], ['', 'Semua']];
  $('#view').innerHTML = `
    <div class="stats">
      <div class="stat warn"><b>${stats.pending}</b><span>Menunggu persetujuan</span></div>
      <div class="stat"><b>${stats.approved_upcoming}</b><span>Disetujui (akan datang)</span></div>
      <div class="stat"><b>${stats.rooms}</b><span>Ruangan</span></div>
      <div class="stat"><b>${stats.users}</b><span>Peminjam terdaftar</span></div>
      <div class="stat ${stats.sync_failed ? 'bad' : ''}"><b>${stats.sync_failed}</b><span>Belum/gagal sinkron</span></div>
    </div>
    <div class="card">
      <div class="card-head"><div class="filters">${filters.map(([v, l]) =>
        `<button class="chip ${v === filter ? 'active' : ''}" data-filter="${v}">${l}</button>`).join('')}</div></div>
      <div class="table-wrap"><table>
        <thead><tr><th>#</th><th>Peminjam</th><th>Ruangan</th><th>Waktu</th><th>Keperluan</th><th>Status</th><th>Google Calendar</th><th></th></tr></thead>
        <tbody>${list.length ? list.map((b) => `<tr>
          <td>${b.id}</td>
          <td><b>${esc(b.user_name)}</b><span class="sub">${esc(b.user_org || b.user_email)}</span></td>
          <td>${esc(b.room_name)}<span class="sub">${esc(b.building)}</span></td>
          <td>${fmtDate(b.date)}<span class="sub">${b.start_time}–${b.end_time}</span></td>
          <td>${esc(b.purpose)}<span class="sub">${b.participants}/${b.capacity} peserta</span>
            ${b.reject_reason ? `<span class="sub" style="color:var(--red)">Alasan: ${esc(b.reject_reason)}</span>` : ''}</td>
          <td>${statusBadge(b.status)}</td>
          <td>${syncBadge(b)}${b.sync_error && b.sync_status !== 'belum' ? `<span class="sub">${esc(b.sync_error)}</span>` : ''}</td>
          <td class="act">
            ${b.status === 'menunggu' ? `<button class="btn sm success" data-approve="${b.id}">Setujui</button>` : ''}
            ${['menunggu', 'disetujui'].includes(b.status) ? `<button class="btn sm danger" data-reject="${b.id}">Tolak</button>` : ''}
            ${b.status === 'disetujui' && b.sync_status !== 'tersinkron' ? `<button class="btn sm" data-resync="${b.id}">Sinkron ulang</button>` : ''}
            <button class="btn sm ghost" data-del="${b.id}" title="Hapus permanen">🗑</button>
          </td></tr>`).join('') : '<tr><td colspan="8" class="empty">Tidak ada data.</td></tr>'}
        </tbody></table></div>
    </div>`;

  const reload = () => go('pengajuan', { status: filter });
  $$('[data-filter]').forEach((c) => c.addEventListener('click', () => go('pengajuan', { status: c.dataset.filter })));
  $$('[data-approve]').forEach((btn) => btn.addEventListener('click', () => withBusy(btn, async () => {
    const b = await api(`/api/bookings/${btn.dataset.approve}/approve`, { method: 'POST' });
    if (b.sync_status === 'tersinkron') toast('Disetujui dan event dibuat di Google Calendar ✓', 'ok');
    else if (b.sync_status === 'offline') toast('Disetujui. Google Calendar belum dihubungkan (mode offline).');
    else toast(`Disetujui, tetapi sinkron ke Google Calendar gagal: ${b.sync_error}`, 'error');
    reload();
  })));
  $$('[data-resync]').forEach((btn) => btn.addEventListener('click', () => withBusy(btn, async () => {
    const b = await api(`/api/bookings/${btn.dataset.resync}/resync`, { method: 'POST' });
    toast(b.sync_status === 'tersinkron' ? 'Berhasil disinkronkan ✓' : `Masih gagal: ${b.sync_error}`, b.sync_status === 'tersinkron' ? 'ok' : 'error');
    reload();
  })));
  $$('[data-reject]').forEach((btn) => btn.addEventListener('click', () => {
    const b = list.find((x) => x.id === Number(btn.dataset.reject));
    openModal('Tolak peminjaman', `<form id="reject-form" class="form">
      <p class="hint">${esc(b.user_name)} · ${esc(b.room_name)} · ${fmtDate(b.date)} ${b.start_time}–${b.end_time}</p>
      ${b.status === 'disetujui' ? '<p class="hint" style="color:var(--red)">Peminjaman ini sudah disetujui. Event di Google Calendar akan dihapus.</p>' : ''}
      <label>Alasan penolakan<textarea name="reason" required minlength="3" placeholder="mis. Ruangan dipakai untuk ujian"></textarea></label>
      <div class="actions"><button type="button" class="btn" data-close>Batal</button><button class="btn danger" type="submit">Tolak</button></div></form>`);
    $('#reject-form').addEventListener('submit', (e) => {
      e.preventDefault();
      withBusy(e.submitter, async () => {
        await api(`/api/bookings/${b.id}/reject`, { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
        closeModal();
        toast('Pengajuan ditolak', 'ok');
        reload();
      });
    });
  }));
  $$('[data-del]').forEach((btn) => btn.addEventListener('click', async () => {
    const ok = await confirmBox('Hapus permanen?', `Data peminjaman #${btn.dataset.del} akan dihapus dari database beserta event Google Calendar-nya (jika ada).`, 'Hapus');
    if (!ok) return;
    withBusy(btn, async () => {
      await api(`/api/bookings/${btn.dataset.del}`, { method: 'DELETE' });
      toast('Data dihapus', 'ok');
      reload();
    });
  }));
};

// ---------- Admin: data ruangan (CRUD) ----------
VIEWS.ruangan = async () => {
  setTitle('Data Ruangan', 'Tambah, ubah, dan hapus ruangan yang bisa dipinjam.');
  const rooms = await loadRooms();
  $('#view').innerHTML = `<div class="card">
    <div class="card-head"><h3>${rooms.length} ruangan</h3><button class="btn primary" id="add-room">+ Tambah ruangan</button></div>
    <div class="table-wrap"><table>
      <thead><tr><th>Nama ruangan</th><th>Gedung</th><th>Kapasitas</th><th>Fasilitas</th><th>Peminjaman aktif</th><th></th></tr></thead>
      <tbody>${rooms.length ? rooms.map((r) => `<tr>
        <td><b>${esc(r.name)}</b></td><td>${esc(r.building)}</td><td>${r.capacity} orang</td>
        <td>${esc(r.facilities || '—')}</td><td>${r.active_bookings}</td>
        <td class="act"><button class="btn sm" data-edit-room="${r.id}">Ubah</button><button class="btn sm danger" data-del-room="${r.id}">Hapus</button></td>
      </tr>`).join('') : '<tr><td colspan="6" class="empty">Belum ada ruangan.</td></tr>'}</tbody></table></div></div>`;

  const roomForm = (r = {}) => `<form id="room-form" class="form">
    <label>Nama ruangan<input name="name" value="${esc(r.name || '')}" required></label>
    <div class="row2"><label>Gedung<input name="building" value="${esc(r.building || '')}" required></label>
      <label>Kapasitas (orang)<input type="number" min="1" name="capacity" value="${esc(r.capacity || '')}" required></label></div>
    <label>Fasilitas<input name="facilities" value="${esc(r.facilities || '')}" placeholder="mis. Proyektor, AC"></label>
    <div class="actions"><button type="button" class="btn" data-close>Batal</button><button class="btn primary" type="submit">Simpan</button></div></form>`;

  const bind = (id) => $('#room-form').addEventListener('submit', (e) => {
    e.preventDefault();
    withBusy(e.submitter, async () => {
      const body = Object.fromEntries(new FormData(e.target));
      const res = await api(id ? `/api/rooms/${id}` : '/api/rooms', { method: id ? 'PUT' : 'POST', body });
      closeModal();
      toast(id ? `Ruangan diperbarui${res.resynced ? ` · ${res.resynced} event Google Calendar ikut diperbarui` : ''}` : 'Ruangan ditambahkan', 'ok');
      go('ruangan');
    });
  });

  $('#add-room').addEventListener('click', () => { openModal('Tambah ruangan', roomForm()); bind(null); });
  $$('[data-edit-room]').forEach((b) => b.addEventListener('click', () => {
    const r = rooms.find((x) => x.id === Number(b.dataset.editRoom));
    openModal('Ubah ruangan', roomForm(r)); bind(r.id);
  }));
  $$('[data-del-room]').forEach((b) => b.addEventListener('click', async () => {
    const r = rooms.find((x) => x.id === Number(b.dataset.delRoom));
    if (!await confirmBox('Hapus ruangan?', `Ruangan <b>${esc(r.name)}</b> akan dihapus.`, 'Hapus')) return;
    withBusy(b, async () => { await api(`/api/rooms/${r.id}`, { method: 'DELETE' }); toast('Ruangan dihapus', 'ok'); go('ruangan'); });
  }));
};

// ---------- Admin: pengguna ----------
VIEWS.pengguna = async () => {
  setTitle('Pengguna', 'Kelola akun peminjam dan admin.');
  const users = await api('/api/users');
  $('#view').innerHTML = `<div class="card"><div class="table-wrap"><table>
    <thead><tr><th>Nama</th><th>Email</th><th>NIM</th><th>Organisasi</th><th>Peran</th><th>Total pinjam</th><th></th></tr></thead>
    <tbody>${users.map((u) => `<tr>
      <td><b>${esc(u.name)}</b></td><td>${esc(u.email)}</td><td>${esc(u.nim || '—')}</td><td>${esc(u.organization || '—')}</td>
      <td><span class="badge ${u.role}">${u.role}</span></td><td>${u.total_bookings}</td>
      <td class="act">${u.id === state.user.id ? '<span class="sub">Akun Anda</span>' : `
        <button class="btn sm" data-role="${u.id}" data-to="${u.role === 'admin' ? 'peminjam' : 'admin'}">Jadikan ${u.role === 'admin' ? 'peminjam' : 'admin'}</button>
        <button class="btn sm danger" data-del-user="${u.id}">Hapus</button>`}</td></tr>`).join('')}
    </tbody></table></div></div>`;
  $$('[data-role]').forEach((b) => b.addEventListener('click', () => withBusy(b, async () => {
    await api(`/api/users/${b.dataset.role}/role`, { method: 'PUT', body: { role: b.dataset.to } });
    toast('Peran diperbarui', 'ok'); go('pengguna');
  })));
  $$('[data-del-user]').forEach((b) => b.addEventListener('click', async () => {
    const u = users.find((x) => x.id === Number(b.dataset.delUser));
    if (!await confirmBox('Hapus pengguna?', `Akun <b>${esc(u.name)}</b> dan seluruh peminjamannya akan dihapus.`, 'Hapus')) return;
    withBusy(b, async () => { await api(`/api/users/${u.id}`, { method: 'DELETE' }); toast('Pengguna dihapus', 'ok'); go('pengguna'); });
  }));
};

// ---------- Admin: log sinkronisasi ----------
VIEWS.sinkron = async () => {
  setTitle('Log Sinkronisasi', 'Riwayat komunikasi antara SIPRUANG dan server Google Calendar.');
  const [logs, g] = await Promise.all([api('/api/sync-logs'), api('/api/calendar/status')]);
  state.gcal = g; renderGcalBadge();
  const ACTION = { create: 'Buat event', update: 'Perbarui event', delete: 'Hapus event' };
  $('#view').innerHTML = `
    <div class="card">
      <div class="card-head"><h3>Status integrasi</h3>${g.configured ? '<span class="badge sukses">Terhubung</span>' : '<span class="badge offline">Mode offline</span>'}</div>
      <dl class="info-list">
        <dt>Sistem tujuan</dt><dd>Google Calendar API v3 (REST, HTTPS)</dd>
        <dt>Autentikasi</dt><dd>Service Account · OAuth 2.0 JWT Bearer</dd>
        <dt>ID kalender</dt><dd>${esc(g.calendarId || '— belum diisi —')}</dd>
        <dt>Service account</dt><dd>${esc(g.serviceAccountEmail || '— belum diisi —')}</dd>
        <dt>Zona waktu event</dt><dd>${esc(g.timezone)}</dd>
      </dl>
    </div>
    <div class="card">
      <div class="card-head"><h3>100 aktivitas terakhir</h3><button class="btn sm" id="reload-logs">Muat ulang</button></div>
      <div class="table-wrap"><table>
        <thead><tr><th>Waktu</th><th>Aksi</th><th>Peminjaman</th><th>Hasil</th><th>Keterangan</th><th>Durasi</th></tr></thead>
        <tbody>${logs.length ? logs.map((l) => `<tr>
          <td>${fmtDateTime(l.created_at)}</td>
          <td>${ACTION[l.action] || l.action}</td>
          <td>#${l.booking_id ?? '—'}${l.room_name ? `<span class="sub">${esc(l.room_name)} · ${esc(l.purpose)}</span>` : '<span class="sub">(data sudah dihapus)</span>'}</td>
          <td><span class="badge ${l.result}">${l.result}</span></td>
          <td>${esc(l.message || '')}</td>
          <td>${l.duration_ms ?? '—'} ms</td></tr>`).join('') : '<tr><td colspan="6" class="empty">Belum ada aktivitas sinkronisasi.</td></tr>'}
        </tbody></table></div>
    </div>`;
  $('#reload-logs').addEventListener('click', () => go('sinkron'));
};

// ---------- Mulai ----------
(async () => {
  try {
    const { user } = await api('/api/auth/me');
    await startApp(user);
  } catch {
    showAuth();
  }
})();
