# Tema, Konverter, dan Microsite

## Tema
- **Bawaan:** Terang, Gelap, Samudra, Hutan, Senja, Mawar, Kontras tinggi, Grafit, Malam ungu, Zamrud (`packages/shared/src/theme.ts`).
- **Kustom:** Pengaturan → Profil → Tampilan → *Buat tema*. Pilih mode (terang/gelap) dan empat warna: latar, kartu, teks, aksen. Garis, teks redup, hover, dan warna lembut diturunkan otomatis; teks dan aksen digeser sampai terbaca (kontras ≥ 7:1 untuk teks, ≥ 4,5:1 untuk teks putih di atas tombol).
- **Pribadi** (hanya pemiliknya) atau **dibagikan ke workspace** (admin). Tersimpan di server (`/api/v1/themes`), jadi ikut ke perangkat lain. Pilihan tema aktif disimpan per perangkat. JSON tema dapat disalin dan ditempel.
- Admin memilih tema bawaan untuk pengguna yang belum memilih: Pengaturan sistem → Tampilan dan merek.
- Tema dipasang lewat `html[data-theme]` sehingga mengalahkan warna aksen admin; stylesheet-nya disimpan di `localStorage` agar dicat sebelum aplikasi dimuat (tanpa kedip).

## Konverter (aplikasi bawaan, nyalakan di Aplikasi)
- Gambar (sharp): PNG, JPG, WebP, AVIF, GIF, TIFF; kualitas dan ukuran terpanjang.
- Video/audio (ffmpeg): MP4, WebM, GIF animasi, MP3, M4A, WAV, FLAC, OGG; tinggi video, kualitas, bitrate.
- Dokumen Office → PDF lewat Collabora Online (aplikasi Collabora harus aktif dan alamatnya terisi).
- Hasil dibuat di sebelah file asli (nama unik, mis. `foto (2).jpg`); asli tidak berubah. Dua tugas berjalan bersamaan; riwayat disimpan di memori server selama 30 menit.
- Dari menu ⋮ file → **Konversi…**, atau Aplikasi → Konverter.

## Microsite (aplikasi bawaan)
- Aplikasi → Microsite → *Microsite baru*: pilih folder foto/video, alamat (`/p/<alamat>`), judul, tema, tata letak (mosaik/kotak/baris), urutan, izin unduh.
- Pengunjung hanya melihat **gambar dan video** di folder itu; sub-folder tampil sebagai album. File lain dan folder di atasnya tidak terjangkau. Akar penyimpanan tidak boleh dipublikasikan.
- Offline otomatis bila: draf, aplikasi dimatikan, atau tautan publik dimatikan admin (Pengaturan sistem → Tamu).
- Tautan yang dibagikan ke WhatsApp/Telegram menampilkan judul dan foto pertama (meta Open Graph, `/api/v1/public/sites/<alamat>/cover`).
- Dibatasi 30 microsite per workspace; hanya pembuat atau admin yang dapat mengubah/menghapus; membuat microsite butuh hak *Bagikan* pada penyimpanan.
