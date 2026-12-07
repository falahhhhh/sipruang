# SIPRUANG — Sistem Peminjaman Ruangan Kampus (versi Vercel + Supabase)

**Sistem Peminjaman Ruangan Kampus Berbasis Web yang Terintegrasi dengan Google Calendar**
Proyek Akhir Mata Kuliah Sistem Terdistribusi 2026 — Miftahul Fala

Versi ini bisa online 24 jam secara **gratis tanpa kartu kredit**:
- **Vercel** menjalankan tampilan web dan API (serverless function)
- **Supabase** menyimpan database (PostgreSQL), datanya permanen
- **Google Calendar API** menerima event setiap peminjaman yang disetujui

Tidak ada paket npm tambahan. Semua memakai fitur bawaan Node.js.

---

## Arsitektur (3 sistem terpisah yang saling berkomunikasi)

```
                       HTTPS                          HTTPS / REST (PostgREST)
 ┌───────────┐   ┌───────────────────────────┐   ┌──────────────────────────────┐
 │  Browser  │──▶│ VERCEL                    │──▶│ SUPABASE (PostgreSQL)         │
 │ peminjam/ │◀──│ • public/  (tampilan web) │◀──│ • tabel, view                 │
 │   admin   │   │ • api/index.js (REST API, │   │ • fungsi SQL + advisory lock  │
 └───────────┘   │   serverless function)    │   │   (cegah jadwal bentrok)      │
                 └─────────────┬─────────────┘   └──────────────────────────────┘
                               │ HTTPS / REST + OAuth 2.0 (JWT service account)
                               ▼
                 ┌───────────────────────────┐
                 │ GOOGLE CALENDAR API        │──▶ dilihat di HP / laptop / embed
                 └───────────────────────────┘
```

| Konsep sistem terdistribusi | Penerapan |
|---|---|
| **Komunikasi antar sistem** | Vercel ↔ Supabase dan Vercel ↔ Google, semuanya lewat REST API di atas HTTPS |
| **Stateless server** | Function Vercel tidak menyimpan apa pun. Sesi login disimpan di tabel `sessions`, jadi instance mana pun bisa melayani request |
| **Konkurensi** | Pengajuan diproses oleh fungsi SQL `sipruang_save_booking` dengan `pg_advisory_xact_lock(room_id)`. Dua pengajuan serentak di ruangan yang sama diproses bergantian, jadi tidak mungkin keduanya lolos. (Diuji: 20 request serentak, 1 lolos) |
| **Replikasi & konsistensi** | Data peminjaman di Supabase direplikasi sebagai event Google Calendar. `syncBooking()` menyamakan keduanya secara idempoten |
| **Toleransi kegagalan** | Jika Google tidak bisa dihubungi, persetujuan tetap tersimpan dengan status sinkron *gagal*, lalu admin menekan **Sinkron ulang** |
| **Keamanan antar layanan** | Kunci Supabase & Google hanya ada di server (environment variable). RLS aktif, jadi kunci publik tidak bisa mengakses tabel |
| **Observability** | Halaman *Log Sinkronisasi* dan endpoint `/api/health` |

---

## Langkah 1 — Siapkan Supabase

1. Buka https://supabase.com, lalu buat **New project**. Pilih region **Southeast Asia (Singapore)** dan simpan password database-nya (tidak dipakai aplikasi, tapi jangan sampai hilang).
   > Sebaiknya buat **project baru khusus SIPRUANG**, jangan campur dengan project FM Laundry.
2. Setelah project siap, buka menu **SQL Editor → New query**. Tempel **seluruh isi** `supabase/schema.sql`, lalu klik **Run**. Harus muncul *Success*.
3. Cek menu **Table Editor**: seharusnya ada tabel `users`, `sessions`, `rooms` (berisi 5 ruangan), `bookings`, dan `sync_logs`.
4. Ambil dua nilai dari **Project Settings**:
   - **Project URL** (`https://xxxx.supabase.co`) → untuk `SUPABASE_URL`
   - **API Keys → Secret key** (`sb_secret_...`). Kalau yang tersedia hanya kunci lama, pakai **service_role** (diawali `eyJ...`). Nilai ini → untuk `SUPABASE_SECRET_KEY`
   > ⚠️ Jangan pakai *publishable/anon key*. Kunci itu sengaja diblokir oleh skema.
   > ⚠️ Secret key = kunci rahasia. Jangan diunggah ke GitHub atau dibagikan.

## Langkah 2 — Coba dulu di laptop

Butuh Node.js 20 atau lebih baru. Tidak perlu `npm install`.

```bash
cd sipruang
copy .env.example .env      # Mac/Linux: cp .env.example .env
```
Isi `.env`: `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `GOOGLE_CALENDAR_ID`, dan `GOOGLE_SERVICE_ACCOUNT_FILE=credentials/service-account.json` (file JSON yang sudah Anda punya). **Ganti juga `ADMIN_PASSWORD`.**

```bash
npm start
```
Buka http://localhost:3000. Coba satu alur lengkap: daftar → ajukan → login admin → setujui → cek event di Google Calendar → batalkan. Kalau semuanya lancar, lanjut ke deploy.

> Akun admin dibuat otomatis saat aplikasi **pertama kali** dibuka, memakai `ADMIN_EMAIL` dan `ADMIN_PASSWORD` yang berlaku saat itu. Mengganti variabel setelahnya **tidak** mengubah password admin yang sudah ada.

## Langkah 3 — Ubah kunci Google ke base64

Vercel tidak bisa menerima file, jadi isi file JSON service account dimasukkan sebagai teks. Di **PowerShell**, dari dalam folder `sipruang`:

```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes("credentials\service-account.json")) | Set-Clipboard
```
Hasilnya langsung tersalin ke clipboard. Simpan sementara untuk Langkah 5.

## Langkah 4 — Upload ke GitHub

Buat repo baru (misalnya `sipruang`), lalu upload isi folder proyek. `.env` dan folder `credentials/` otomatis tidak ikut karena sudah tercantum di `.gitignore`. Pastikan di GitHub **tidak ada** file `.env` atau `service-account.json`.

## Langkah 5 — Deploy ke Vercel

1. Daftar di https://vercel.com memakai akun GitHub (paket **Hobby**, gratis).
2. **Add New → Project** → pilih repo `sipruang` → **Import**.
3. **Framework Preset:** `Other`. Build/Output Command biarkan kosong (sudah diatur oleh `vercel.json`).
4. Buka **Environment Variables**, lalu isi:

| Key | Value |
|---|---|
| `SUPABASE_URL` | Project URL Supabase |
| `SUPABASE_SECRET_KEY` | Secret key Supabase |
| `GOOGLE_CALENDAR_ID` | ID kalender Anda |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | hasil base64 dari Langkah 3 (tempel dari clipboard) |
| `TIMEZONE` | `Asia/Makassar` |
| `ADMIN_EMAIL` | email admin |
| `ADMIN_PASSWORD` | password admin (**jangan** `admin123`) |

5. Klik **Deploy**. Setelah selesai Anda mendapat alamat seperti `https://sipruang.vercel.app`.
6. **Cek:** buka `https://ALAMAT-ANDA.vercel.app/api/health`. Hasil yang benar:
   ```json
   {"database":"terhubung","google_calendar":"terkonfigurasi"}
   ```
   Kalau hasilnya berbeda, lihat bagian *Kalau ada masalah* di bawah.

> Jika environment variable diubah setelah deploy, buka **Deployments → ⋯ → Redeploy** supaya nilai baru terpakai.

## Langkah 6 — Cegah Supabase "tertidur"

Supabase versi gratis menjeda project yang hampir tidak ada aktivitas database selama 7 hari. Buat file `.github/workflows/keep-alive.yml` di repo:

```yaml
name: Keep Supabase awake
on:
  schedule:
    - cron: "0 0 */3 * *"   # setiap 3 hari
  workflow_dispatch:
jobs:
  ping:
    runs-on: ubuntu-latest
    steps:
      - run: curl -fsS https://ALAMAT-ANDA.vercel.app/api/health
```
Ganti `ALAMAT-ANDA`. Endpoint `/api/health` melakukan query ke database, jadi Supabase tetap tercatat aktif. Coba sekali lewat tab **Actions → Keep Supabase awake → Run workflow**.

---

## Kalau ada masalah

| Gejala | Penyebab & solusi |
|---|---|
| `/api/health` → `"database":"belum dikonfigurasi"` | `SUPABASE_URL` / `SUPABASE_SECRET_KEY` belum diisi di Vercel, atau belum di-Redeploy |
| `"database":"error: ..."` | Kunci salah (mungkin anon/publishable key), atau `schema.sql` belum dijalankan |
| `"google_calendar":"mode offline"` | `GOOGLE_CALENDAR_ID` atau `GOOGLE_SERVICE_ACCOUNT_JSON` kosong / salah salin |
| Disetujui tapi status *Gagal sinkron* | Kalender belum dibagikan ke email service account dengan izin "Make changes to events" |
| Halaman web 404 | Pastikan `vercel.json` dan folder `public/` ikut ter-upload ke GitHub |
| Error lain | Buka Vercel → project → **Logs**, lalu salin pesan error-nya |

---

## Struktur folder

```
sipruang/
├── api/index.js         # pintu masuk Vercel Function (semua /api/*)
├── src/
│   ├── app.js           # seluruh endpoint REST API
│   ├── db.js            # klien REST API Supabase (fetch)
│   ├── gcal.js          # integrasi Google Calendar (JWT, create/update/delete, log)
│   ├── auth.js          # hash password (scrypt) & token sesi
│   └── config.js        # membaca environment variable / .env
├── public/              # tampilan web (HTML, CSS, JS)
├── supabase/schema.sql  # tabel, view, fungsi SQL, keamanan, data awal
├── server.js            # server lokal (npm start) — tidak dipakai di Vercel
├── vercel.json          # konfigurasi Vercel (region Singapura, routing /api)
└── .env.example
```

## Skenario demo presentasi

1. Buka `https://ALAMAT-ANDA.vercel.app` dari HP teman atau dosen, untuk menunjukkan bahwa web benar-benar online.
2. Login sebagai peminjam, lalu ajukan *Ruang A101* untuk besok jam 10.00–12.00.
3. Ajukan lagi di jam yang beririsan. Pengajuan ditolak dengan pesan **jadwal bentrok**.
4. Login sebagai admin (jendela incognito), lalu **Setujui**. Event langsung muncul di **Google Calendar di HP**.
5. Ubah nama ruangan. Judul event ikut berubah.
6. Batalkan peminjaman. Event hilang dari Google Calendar.
7. Tunjukkan **Log Sinkronisasi** dan tabel `bookings` di Supabase **Table Editor**: tiga sistem, data yang sama.
