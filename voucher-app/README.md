# MikroTik WinBox — Hotspot & Voucher Admin (Rust + Tauri v2)

Aplikasi desktop native ringan berbasis **Rust + Tauri v2** (tanpa Electron & tanpa Node.js) untuk admin jaringan mengelola Hotspot dan Voucher MikroTik secara langsung.

## Alur Aplikasi (WinBox Style)

1. **Deteksi Otomatis (MNDP UDP 5678)**
   - Saat aplikasi dibuka, backend Rust langsung memindai perangkat MikroTik di jaringan lokal (LAN/WiFi) menggunakan protokol MNDP dan menampilkannya di daftar **Neighbors** (IP, MAC, Identity, Version, Board, Interface, Uptime) beserta tab **Saved Routers**.
2. **Login RouterOS Binary API (Port 8728)**
   - Pilih router dari daftar (klik untuk isi IP, klik ganda untuk langsung Connect) atau ketik IP manual.
   - Mendukung RouterOS v6 (termasuk challenge-response pre-6.43 & plaintext 6.43+) serta RouterOS v7 dengan koneksi TCP persisten + auto-reconnect.
3. **Workspace Hotspot & Voucher Admin** *(hanya tampil jika login berhasil)*
   - **Hotspot & Overview**: Daftar Hotspot Server (`/ip/hotspot`), status portal/DNS, telemetri CPU/RAM/Uptime, dan pengguna online.
   - **Daftar Voucher**: Cari, filter berdasarkan paket/status, salin kode sekali klik untuk langsung diberikan ke pelanggan, hapus satuan/massal, serta generator voucher 1–100 kode sekaligus.
   - **Pengguna Online**: Monitor sesi aktif (`/ip/hotspot/active`) + tombol **Kick**.
   - **Paket / User Profile**: Buat & hapus profil kecepatan (`rate-limit`, `shared-users`, `session-timeout`).
   - **Cetak Voucher**: Tata letak **A4 Grid (3 kolom)** atau **Thermal Struk (58mm/80mm)** siap print / simpan PDF.
   - **Free Trial**: Kelola fitur trial bawaan MikroTik & reset catatan trial (`T-*`).

## Cara Menjalankan

Pastikan toolchain Rust (`cargo`) terpasang:

```bash
cd voucher-app/src-tauri
cargo run
```

Untuk build binary release yang sangat kecil dan kencang:

```bash
cd voucher-app/src-tauri
cargo build --release
```

Binary hasil build ada di:
`voucher-app/src-tauri/target/release/mikrotik-winbox-voucher`

## Persyaratan di Router MikroTik

- Service API aktif pada port `8728` (`/ip service enable api`).
- User RouterOS memiliki hak akses `read` dan `write` (atau `full`).
- Untuk auto-discovery, pastikan MNDP aktif (`/ip neighbor discovery-settings`).
