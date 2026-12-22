# Aplikasi dan plugin

SuperDrive punya dua jenis tambahan fitur. Admin workspace mengelolanya di **Aplikasi** (sidebar).

## Aplikasi bawaan
Dinyalakan atau dimatikan admin per workspace. Saat ini: **Catatan** (semua file Markdown/teks dalam satu daftar, dengan pencarian, pembuatan, dan editor).

## Plugin
Sebuah plugin adalah halaman web kecil plus manifes. Halamannya berjalan di dalam `iframe` ber-*sandbox* (`allow-scripts allow-forms`, tanpa `allow-same-origin`), sehingga tidak bisa membaca cookie, penyimpanan, atau DOM SuperDrive. Satu-satunya jalan keluarnya adalah `postMessage` ke halaman induk, dan setiap pesan diperiksa terhadap izin di manifes lalu dijalankan **atas nama orang yang sedang membuka plugin**. Hak akses folder tetap diputuskan server.

### Manifes (`manifest.json`)
```json
{
  "id": "hitung-kata",
  "name": "Hitung Kata",
  "version": "1.0.0",
  "description": "Menghitung kata di file teks.",
  "author": "Nama Anda",
  "entry": "index.html",
  "permissions": ["files.read", "user.read"],
  "nav": { "label": "Hitung Kata" },
  "fileActions": [{ "label": "Hitung kata", "ext": ["txt", "md"] }]
}
```
- `id`: huruf kecil, angka, tanda hubung (3–40 karakter).
- `entry`: path relatif di folder plugin **atau** alamat `https://` milik Anda sendiri.
- `permissions`: `user.read` (nama dan workspace), `files.read` (cari, daftar, baca teks), `files.write` (buat dokumen, simpan teks).
- `nav`: menambah entri di sidebar. `fileActions`: menambah item di menu klik kanan file yang cocok (kosongkan `ext` untuk semua file); plugin dibuka dengan file itu pada `context.file`.

### Memasang
1. **Dari folder server:** taruh `<PLUGINS_DIR>/<id>/manifest.json` beserta file halamannya (bawaan `data/plugins`, ubah dengan `PLUGINS_DIR`). Di **Aplikasi** akan muncul bagian "Plugin di folder server".
2. **Dari manifes:** **Pasang plugin**, tempel JSON. Server tidak mengambil apa pun dari jaringan; `entry` https dimuat langsung oleh browser.

Halaman yang dihosting server dikirim dengan `Content-Security-Policy: sandbox allow-scripts …; connect-src 'none'`, jadi plugin semacam itu tidak bisa memanggil jaringan sama sekali. Plugin ber-`entry` https dibatasi oleh sandbox iframe saja; pasang hanya yang Anda percaya.

### Jembatan (postMessage)
Kirim `parent.postMessage({ sd: 1, id, method, params }, "*")`; jawabannya `{ sd: 1, id, result }` atau `{ sd: 1, id, error }`.

| method | izin | params → hasil |
|---|---|---|
| `context` | – | → `{ workspace, user?, file?, permissions }` |
| `storages.list` | files.read | → daftar penyimpanan |
| `files.search` | files.read | `{ q, ext, storageId?, sort?, limit? }` → `{ items, total }` |
| `files.list` | files.read | `{ storageId, folderId }` → `{ items }` |
| `files.read` | files.read | `{ storageId, fileId }` → teks (maks. 2 MB) |
| `files.create` | files.write | `{ storageId, parentId, name?, kind?, text? }` → file baru |
| `files.save` | files.write | `{ storageId, fileId, text, expectVersion? }` → file; versi lama masuk Sampah |

Contoh lengkap: `examples/plugins/word-count`.
