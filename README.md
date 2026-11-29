# Overlay TT

Overlay live chat TikTok yang ringan — untuk OBS (Browser Source) atau sebagai jendela overlay desktop transparan.

## Jalankan versi web

```bash
npm install
npm start
```

Buka http://localhost:3000, tempel URL live atau username TikTok, klik **Sambungkan** — chat live langsung tampil di panel.

## Jalankan versi aplikasi (Electron)

```bash
npm run app
```

Panel terbuka bersama jendela overlay transparan yang selalu di atas:

- geser dengan mouse (area chat)
- ubah ukuran lewat sudut kanan bawah jendela overlay
- tombol × menyembunyikan overlay; tampilkan lagi dari panel
- centang **Klik tembus** supaya overlay tidak menghalangi klik ke aplikasi lain
- memakai port 3000 bila bebas, jadi URL OBS tetap sama setiap aplikasi dibuka ulang

## Build .exe

```bash
npm run dist
```

Hasil: `dist/OverlayTT-win32-x64/OverlayTT.exe`. Data aplikasi (settings + background) disimpan di `%APPDATA%\overlay-tt`.

## Pakai di OBS

1. Tempel URL live TikTok (mis. `https://www.tiktok.com/@namamu/live`) atau username-nya, klik **Sambungkan**.
2. Atur background, ukuran, font, jumlah chat, posisi, dan TTS. Centang **Background transparan** untuk tanpa gambar.
3. Di OBS: **Sources → + → Browser**, tempel `http://localhost:3000/overlay`, ukuran 1080×1920 (atau sesuai kanvas).
4. Belum live? Klik **Mulai chat contoh** untuk mengatur tampilan dan TTS.

## Catatan

- Chat diambil lewat library tidak resmi `tiktok-live-connector`; tidak perlu login. Kalau TikTok membatasi koneksi tanpa API key, set `EULER_API_KEY` (dari eulerstream.com) sebelum start: `$env:EULER_API_KEY="..."`.
- TTS memakai endpoint Google Translate TTS (gratis, tanpa API key); kalau gagal/kena limit, overlay otomatis fallback ke suara bawaan browser.
- Tes cepat: `npm test` — menjalankan server sendiri dengan folder data sementara, jadi settings dan background kamu tidak berubah. Isi `BASE_URL` kalau ingin menguji server lain yang sudah jalan.
- exe belum ditandatangani, jadi Windows SmartScreen bisa menampilkan peringatan saat pertama dijalankan.
