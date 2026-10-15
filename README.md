# 🌐 MikroTik Hotspot Free Trial 5 Menit / Hari
### Modern Glassmorphism Captive Portal & Realtime Status Dashboard

Template portal hotspot MikroTik modern dengan fitur **Free Trial 1-Klik (5 menit per hari, auto-reset tiap 24 jam)** serta dashboard telemetri status koneksi setelah login (hitung mundur detik sisa waktu, pemakaian kuota data, dan pintas akses web).

---

## 📸 Fitur Utama

- 🚀 **1-Klik Free Trial:** Pengguna cukup menekan tombol klaim untuk langsung online tanpa ribet registrasi atau input voucher.
- ⏱️ **Proteksi Reset 24 Jam:** Pembatasan 5 menit per hari dihitung otomatis oleh RouterOS berbasis physical MAC address perangkat pengguna.
- 🎫 **Dukungan Dual-Login:** Tetap mendukung login akun member / kode voucher bagi pengguna berbayar.
- ✨ **Desain Modern Glassmorphism:** Tampilan gelap (*Dark Mode*) elegan dengan aksen neon cyan-indigo, ambient glow, serta font *Plus Jakarta Sans*.
- 📊 **Realtime Telemetry Dashboard (`status.html`):**
  - Live countdown timer detik (sisa waktu trial).
  - Indikator denyut hijau koneksi aktif (*Pulsing Beacon*).
  - Penghitung data live (Download & Upload).
  - Tampilan IP address dan MAC address klien.
  - Pintasan cepat (Google, Speedtest, YouTube) & tombol putus sesi (*Log Out*).
- 📱 **Universal CNA Compatibility:** Menggunakan *relative URL* (`/login`, `/status`, `/logout`) sehingga pop-up otomatis di Android dan Apple iOS (*Captive Network Assistant*) berjalan mulus tanpa kendala resolusi DNS.

---

## 📁 Struktur Direktori

```text
trial-user/
├── hotspot-theme/                  # Direktori template portal MikroTik
│   ├── login.html                  # Halaman captive portal login & klaim free trial
│   ├── status.html                 # Halaman dashboard setelah berhasil login
│   ├── alogin.html                 # Halaman transisi animasi saat otorisasi
│   ├── logout.html                 # Halaman ringkasan pemakaian sesi & re-login
│   ├── error.html                  # Halaman penanganan error hotspot
│   ├── errors.txt                  # Kamus terjemahan pesan error MikroTik
│   ├── md5.js                      # Algoritma enkripsi CHAP MD5 MikroTik
│   ├── preview.html                # Preview interaktif untuk dibuka di browser Mac
│   └── css/
│       └── style.css               # Styling tema glassmorphism & animasi
│
├── hotspot-theme.zip               # File arsip siap drag-and-drop ke Winbox
├── voucher-app/                    # Web App Pengelola Voucher MikroTik (Node.js)
│   ├── server.js                   # Backend proxy REST API MikroTik (Zero dependency)
│   └── public/                     # Frontend dashboard (HTML, CSS, JS)
│       ├── index.html              # UI dashboard & generator voucher
│       ├── style.css               # Desain glassmorphism & print template
│       └── app.js                  # Logika interaktif & telemetri
├── chr-7.24.5-arm64 3.img          # Master disk image MikroTik CHR v7.24.5 ARM64
└── MikroTik-CHR-7.24.5.utm         # Bundle VM UTM untuk simulasi lokal di macOS
```

---

## ⚡ Web App Pengelola Voucher (Voucher Manager)

Aplikasi web modern yang terhubung langsung ke MikroTik RouterOS (REST API) untuk mengelola voucher hotspot secara visual:

- 🎫 **Batch Generator:** Buat 1 hingga 50 voucher sekaligus dengan format kustom (panjang kode, prefix `WIFI-`, PIN angka, atau alfanumerik).
- ⏱️ **Preset Kuota & Durasi:** Pilih profil kecepatan (`5M/5M`), batas waktu (`5m`, `1h`, `3h`, `1d`, `7d`), dan batas kuota (`500MB` - `5GB`).
- 🖨️ **Cetak Voucher Fisik:** Format kartu cetak siap gunting (A4 / Thermal) dilengkapi QR Code/SSID untuk pelanggan kafe / RT RW Net.
- 👥 **Live Active Users:** Pantau pengguna yang sedang terhubung dan tombol *Kick* untuk memutuskan sesi secara instan.
- ⚡ **1-Klik Reset Trial:** Bersihkan riwayat user trial untuk testing berulang kali.

### Cara Menjalankan Web App:
```bash
cd voucher-app
node server.js
```
Lalu buka di browser: **http://localhost:3000**

---

## 🚀 Panduan Deploy ke MikroTik Fisik

Cocok untuk semua router fisik MikroTik (**hAP lite, hAP ac/ax, Hex RB750Gr3, RB4011, CCR, dll.**) dengan RouterOS v6 maupun v7.

### Langkah 1: Upload File Tema ke Router
1. Buka **Winbox**, login ke router MikroTik fisik Anda.
2. Di menu navigasi sebelah kiri, buka menu **`Files`**.
3. Buka folder `hotspot-theme` di komputer Anda, lalu **Drag & Drop** seluruh isinya ke jendela **Files** di Winbox:
   * **Router dengan folder `flash`** (storage 16MB seperti hAP lite / Hex): Letakkan di dalam folder `flash/hotspot/`.
   * **Router tanpa folder `flash`**: Letakkan di dalam folder `hotspot/`.

---

### Langkah 2: Konfigurasi Script Hotspot di Terminal
Buka menu **`New Terminal`** di Winbox router fisik Anda, lalu copy-paste perintah berikut:

```routeros
# 1. Buat profil kecepatan khusus pengguna Free Trial (5 Mbps)
/ip hotspot user profile
add name=trial-5min rate-limit=5M/5M shared-users=1 status-autorefresh=1m

# 2. Aktifkan Free Trial 5 Menit & Reset Tiap 24 Jam di Server Profile Hotspot
/ip hotspot profile
set [find default=yes] \
    login-by=cookie,http-chap,trial \
    trial-uptime-limit=5m \
    trial-uptime-reset=1d \
    trial-user-profile=trial-5min \
    html-directory=hotspot
```

> **Catatan Penting:**  
> Jika pada Langkah 1 file diunggah ke dalam `flash/hotspot`, ubah baris terakhir menjadi:  
> `html-directory=flash/hotspot`

---

## 💻 Panduan Simulasi Lokal (UTM di macOS)

Proyek ini sudah dilengkapi VM lokal berbasis UTM & QEMU aarch64 yang dikonfigurasi khusus untuk Apple Silicon (M1/M2/M3/M4).

### Kontrol VM via Terminal Mac

* **Mengecek Status VM:**
  ```bash
  /Applications/UTM.app/Contents/MacOS/utmctl status "MikroTik CHR 7.24.5"
  ```
* **Menyalakan VM:**
  ```bash
  /Applications/UTM.app/Contents/MacOS/utmctl start "MikroTik CHR 7.24.5"
  ```
* **Mematikan VM:**
  ```bash
  /Applications/UTM.app/Contents/MacOS/utmctl stop "MikroTik CHR 7.24.5"
  ```

### Mengakses Portal Simulasi

1. **Pratinjau Desain Statis (Offline):**  
   Buka file `hotspot-theme/preview.html` langsung di browser Mac Anda untuk melihat simulator login, status countdown, dan logout.
2. **Akses Live Portal RouterOS:**  
   Buka URL berikut di browser Mac Anda saat VM sedang berjalan:  
   👉 **http://192.168.64.2/login**

---

## 🛠️ Cheatsheet & Troubleshooting MikroTik

### 1. Reset Kuota Trial untuk Pengujian Berulang Kali
Jika Anda sedang menguji coba dan tidak ingin menunggu 24 jam untuk klaim trial lagi, jalankan perintah ini di Terminal MikroTik:
```routeros
/ip hotspot user remove [find name~"T-"]
```

### 2. Memantau Pengguna yang Sedang Aktif
```routeros
/ip hotspot active print
```

### 3. Membuat Akun Member / Voucher Tambahan
```routeros
/ip hotspot user add name=vip1 password=123 profile=default comment="Akun Member"
```

---

## 📄 Lisensi
Dilisensikan bebas untuk digunakan, dimodifikasi, dan disebarluaskan untuk kebutuhan jaringan RT/RW Net, kafe, kantor, atau lab simulasi.
