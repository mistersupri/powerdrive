# Collabora Online

Sunting dokumen Word, Excel, PowerPoint, dan OpenDocument (`docx doc odt rtf xlsx xls ods csv pptx ppt odp`) langsung di browser, bersama-sama. SuperDrive bertindak sebagai **host WOPI**; editornya adalah server Collabora Online (CODE) milik Anda.

## 1. Jalankan Collabora Online
Contoh dengan Docker (ganti alamat SuperDrive Anda; titik di domain ditulis `\\.`):

```bash
docker run -d --name collabora -p 9980:9980 \
  -e "aliasgroup1=https://drive\\.contoh\\.id:443" \
  -e "extra_params=--o:ssl.enable=false --o:ssl.termination=true" \
  --cap-add MKNOD collabora/code
```
Tempatkan di belakang reverse proxy HTTPS (mis. `https://office.contoh.id`). Jika SuperDrive memakai HTTPS, Collabora juga harus HTTPS (browser memblokir isi campuran).

Agar editor boleh ditanam di SuperDrive, izinkan origin SuperDrive sebagai *frame ancestor* (`--o:net.frame_ancestors=https://drive.contoh.id`, atau di `coolwsd.xml`).

## 2. Siapkan SuperDrive
- `APP_URL` harus alamat publik SuperDrive **yang dapat dijangkau server Collabora** (Collabora memanggil `APP_URL/api/v1/wopi/...`).
- Di **Aplikasi → Collabora Online**: isi alamat server (`https://office.contoh.id`), **Simpan**, lalu nyalakan.
- Klik kanan file kantor → **Sunting di Collabora**.

## Keamanan
- Setiap pembukaan membuat token akses sepuluh jam yang terikat pada satu file dan satu orang. Token disimpan di memori server: restart server mengakhiri sesi penyuntingan (buka ulang file).
- Setiap panggilan WOPI memeriksa ulang izin: orang yang hanya boleh membaca membuka dokumen sebagai baca-saja, dan akses yang dicabut langsung berhenti bekerja.
- Menyimpan tidak pernah menimpa begitu saja: versi sebelumnya masuk **Sampah** dan bisa dipulihkan.
- Jalur `/api/v1/wopi/` dikecualikan dari pemeriksaan CSRF karena hanya menerima token di URL, tanpa cookie.
- Kunci dokumen (WOPI lock) disimpan di memori, kedaluwarsa 30 menit bila tidak diperbarui.
