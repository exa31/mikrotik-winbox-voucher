# MikroTik WinBox Voucher Suite (Desktop App + Hotspot Theme)

Paket lengkap **all-in-one** untuk admin jaringan RT/RW Net, kafe, kos, atau kantor yang ingin mengelola **Hotspot & Voucher MikroTik secara langsung (tanpa payment gateway)**:

1. **`voucher-app/` — Aplikasi Desktop Native (Rust + Tauri v2)**
   Aplikasi admin bergaya **WinBox** yang super ringan (~11 MB, tanpa Electron/Node.js) dengan alur:
   **Deteksi otomatis MikroTik (MNDP) → Login RouterOS API → Kelola Hotspot, Paket, Voucher, Cetak & Sesi Online**.
2. **`hotspot-theme/` — Tema Captive Portal MikroTik**
   Halaman login & dashboard status bergaya *dark glassmorphism* yang mendukung **Login Kode Voucher / Member** sekaligus **Free Trial 1-Klik (reset otomatis 24 jam)**.

---

## Kompatibilitas MikroTik RouterOS

Paket ini telah diuji langsung dan kompatibel dengan **RouterOS v6 maupun v7**:

| Versi RouterOS | Perangkat Uji | Status | Catatan |
| :--- | :--- | :--- | :--- |
| **RouterOS v6.48.6 (long-term)** | MikroTik **hAP lite** (RB941-2nD, 16MB flash) | Teruji & Lancar | Upload theme ke `flash/hotspot`, Binary API port `8728` |
| **RouterOS v7.24.5** | MikroTik **CHR** (Cloud Hosted Router ARM64) | Teruji & Lancar | Upload theme ke `hotspot`, Binary API port `8728` |
| **RouterOS v6.43+ & v7.x** | hAP ac/ax, hEX RB750Gr3, RB4011, CCR, dll. | Didukung | Login plaintext RouterOS Binary API (`8728`) |
| **RouterOS v6 (< 6.43)** | RouterOS v6 lawas | Didukung | Otomatis fallback ke MD5 challenge-response `/login` |

> **Prasyarat di Router MikroTik:**
> - Service **API** aktif di port default `8728` (`/ip service enable api`).
> - Akun admin RouterOS memiliki izin `read` dan `write` (atau grup `full`).
> - Untuk auto-discovery daftar router di jaringan lokal, pastikan **MNDP** aktif (`/ip neighbor discovery-settings`).

---

## Download Paket Rilis (1 Paket Lengkap)

Setiap rilis di halaman **[GitHub Releases](../../releases)** menyediakan paket lengkap yang dibangun otomatis oleh CI/CD:

- **macOS (Apple Silicon `aarch64` & Intel `x64`)**: `*.dmg`
- **Windows (`x64`)**: `*-setup.exe` (NSIS) & `*.msi`
- **Linux (`x64`)**: `*.deb` & `*.rpm`
- **MikroTik Hotspot Theme**: `mikrotik-hotspot-theme-vX.Y.Z.zip`

> **Catatan macOS (Unsigned Open-Source Build):**
> Jika macOS menampilkan peringatan *"app is damaged / unidentified developer"*, jalankan sekali di Terminal:
> ```bash
> xattr -cr "/Applications/MikroTik WinBox Voucher.app"
> ```

---

## Alur & Fitur Aplikasi Desktop (`voucher-app/`)

### Tahap 1 — WinBox Discovery & Login
- Saat dibuka, mesin **Rust MNDP Scanner** langsung memindai UDP port `5678` di semua interface jaringan lokal.
- Router MikroTik yang terdeteksi muncul di tabel **Neighbors (MNDP)** lengkap dengan IP, MAC, Identity, versi RouterOS, Board, Interface, dan Uptime.
- Klik baris untuk mengisi IP otomatis, **klik ganda** untuk langsung Connect, atau simpan profil di tab **Saved Routers**.
- Koneksi menggunakan **RouterOS Binary API (TCP `8728`) persisten** dengan auto-reconnect — jauh lebih cepat dibandingkan HTTP/REST polling.

### Tahap 2 — Workspace Admin Hotspot & Voucher *(tampil setelah login berhasil)*
- **Hotspot & Overview**: Daftar Hotspot Server (`/ip/hotspot`), portal/DNS, telemetri real-time CPU/RAM/Uptime, dan daftar pengguna online.
- **Daftar Voucher**: Cari & filter (paket, belum dipakai, sudah dipakai, trial), tombol **Salin** sekali klik untuk langsung diberikan ke pelanggan, hapus satuan/massal, serta generator batch **1–100 voucher** sekaligus.
- **Pengguna Online**: Monitor sesi aktif (`/ip/hotspot/active`) lengkap dengan download/upload, sisa waktu, dan tombol **Kick**.
- **Paket / User Profile**: Buat dan hapus profil kecepatan (`rate-limit`, `shared-users`, `session-timeout`).
- **Cetak Voucher**: Format siap cetak **A4 Grid (3 kolom)** atau **Thermal Struk (58mm/80mm)** — cetak langsung ke printer atau simpan PDF.
- **Free Trial Controller**: Aktifkan/nonaktifkan trial bawaan MikroTik, atur durasi/cooldown/bandwidth, dan reset riwayat `T-*`.

---

## Panduan Pasang Tema Hotspot di MikroTik (`hotspot-theme/`)

### 1. Upload File Tema ke Router

**Cara A — Drag & Drop via WinBox:**
1. Ekstrak `mikrotik-hotspot-theme-vX.Y.Z.zip` (atau gunakan folder `hotspot-theme/` dari repo ini).
2. Buka WinBox → menu **Files**.
3. Drag & drop seluruh isi folder `hotspot-theme/` ke:
   - **`flash/hotspot/`** → untuk router dengan storage 16MB (seperti **hAP lite**, **hEX**, dll.).
   - **`hotspot/`** → untuk router tanpa folder `flash` (CHR, RB4011, CCR, dll.).

**Cara B — Otomatis via Script FTP (`upload_to_mikrotik.py`):**
```bash
# Contoh untuk router dengan folder flash (misal hAP lite RouterOS 6.48.6)
python3 upload_to_mikrotik.py --host 192.168.88.1 --user admin --password PASSWORD_ANDA --target flash/hotspot

# Contoh untuk router tanpa folder flash (misal CHR RouterOS 7.24.5)
python3 upload_to_mikrotik.py --host 192.168.88.1 --user admin --password PASSWORD_ANDA --target hotspot
```

### 2. Konfigurasi RouterOS (Terminal WinBox)

```routeros
# 1. Pastikan service API aktif untuk WinBox Voucher App (port 8728)
/ip service set api disabled=no port=8728

# 2. (Opsional) Buat profil kecepatan untuk Free Trial
/ip hotspot user profile
add name=trial-5min rate-limit=5M/5M shared-users=1 status-autorefresh=1m

# 3. Arahkan Hotspot Server Profile ke folder tema & aktifkan login voucher + trial
/ip hotspot profile
set [find default=yes] \
    login-by=cookie,http-chap,trial \
    trial-uptime-limit=5m \
    trial-uptime-reset=1d \
    trial-user-profile=trial-5min \
    html-directory=hotspot
```

> Jika file diunggah ke `flash/hotspot` (seperti di **hAP lite**), ubah baris terakhir menjadi `html-directory=flash/hotspot`.

---

## Struktur Repositori

```text
.
├── voucher-app/                # Aplikasi Desktop Admin (Rust + Tauri v2)
│   ├── src/                    # Frontend statis ringan (HTML, CSS, JS)
│   └── src-tauri/              # Backend Rust (MNDP UDP 5678, RouterOS API TCP 8728)
├── hotspot-theme/              # Template Captive Portal MikroTik (v6 & v7)
│   ├── login.html              # Halaman login voucher/member + 1-klik Free Trial
│   ├── status.html             # Dashboard status & live countdown
│   ├── alogin.html / logout.html / error.html / errors.txt / md5.js
│   └── css/style.css
├── upload_to_mikrotik.py       # Script opsional upload tema ke router via FTP
├── scripts/                    # Script sinkronisasi versi & packaging release
├── .releaserc.json             # Konfigurasi Semantic Release
└── .github/workflows/          # CI test & Release cross-platform otomatis
```

---

## Build dari Source (Development)

Pastikan toolchain **Rust (`cargo`)** sudah terpasang:

```bash
# Jalankan unit test backend Rust (MNDP parser & RouterOS length encoder)
cd voucher-app/src-tauri
cargo test

# Jalankan aplikasi desktop langsung
cargo run

# Build binary release (~11 MB)
cargo build --release
```

---

## CI/CD & Semantic Release

Repositori ini menggunakan **GitHub Actions + Semantic Release** berbasis [Conventional Commits](https://www.conventionalcommits.org/):

- `fix: ...` → rilis **Patch** (`v1.0.x`)
- `feat: ...` → rilis **Minor** (`v1.x.0`)
- `feat!: ...` atau footer `BREAKING CHANGE:` → rilis **Major** (`vX.0.0`)

Setiap push ke branch `main` dengan commit yang memicu rilis akan otomatis:
1. Menjalankan validasi frontend & `cargo test`.
2. Menentukan versi SemVer baru, memperbarui `CHANGELOG.md`, `Cargo.toml`, dan `tauri.conf.json`.
3. Mengemas `mikrotik-hotspot-theme-vX.Y.Z.zip` dan membuat **GitHub Release**.
4. Membangun installer desktop Tauri v2 untuk **macOS (arm64 & x64)**, **Windows (NSIS & MSI)**, dan **Linux (DEB & RPM)** lalu mengunggah semuanya ke rilis tersebut.

---

## Lisensi

Bebas digunakan dan dimodifikasi untuk kebutuhan jaringan RT/RW Net, kafe, kos, kantor, atau lab pembelajaran MikroTik.
