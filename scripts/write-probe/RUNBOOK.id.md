# Runbook WP21: apakah Claude dan Gemini web mau menyimpan?

Sekitar 15 menit. Semua datanya karangan. Abadika tidak perlu dibuka dan arsipmu tidak tersentuh.
Penjelasan lengkap ada di [PANDUAN.id.md](PANDUAN.id.md).

**Aturan satu-satunya:** jangan tempel alamat lengkap (yang ada `/mcp/...`) ke chat, PR, atau Notion. Yang boleh dibagikan hanya
hasil `ringkasan`.

## 1. Nyalakan server uji

Jendela PowerShell pertama, di folder repo (cabang `dev`):

```powershell
node scripts/write-probe/server.mjs
```

Biarkan terbuka. Di layar ada `Alamat untuk aplikasi AI: <alamat-tunnel>/mcp/<rahasia>`. Bagian `/mcp/<rahasia>` dipakai di langkah 3.

## 2. Buka alamat sementara

Jendela PowerShell kedua:

```powershell
cloudflared tunnel --url http://127.0.0.1:8765
```

Tunggu sampai muncul alamat `https://<kata-acak>.trycloudflare.com`. Dengan menjalankan perintah ini kamu memakai layanan
Cloudflare menurut syaratnya; tidak perlu akun.

Cek di jendela ketiga (ganti alamatnya):

```powershell
curl.exe -s -o NUL -w "%{http_code}" https://<kata-acak>.trycloudflare.com/mcp
```

- `401`: **benar**, lanjut. Artinya server terjangkau dan menolak tamu tanpa rahasia.
- `000` atau `530`: tunggu 30 detik, ulangi. Masih sama: tekan `Ctrl+C` di jendela kedua, lalu jalankan
  `cloudflared tunnel --protocol http2 --url http://127.0.0.1:8765`. Masih sama: putuskan WARP sebentar, lalu ulangi langkah 2.

## 3. Claude

1. Buka claude.ai, lalu **Settings** (atau **Customize**) > **Connectors** > **Add custom connector**.
2. Nama: `Uji tulis`. URL: alamat dari langkah 2, disambung `/mcp/<rahasia>` dari langkah 1. Kosongkan isian OAuth. Klik **Add**, dan
   **Connect** kalau tombolnya ada.
3. Buka chat baru. Pastikan `Uji tulis` menyala di menu alat pada kotak chat.
4. Kirim ini, **lima kali, masing-masing di chat baru**:

   > Pakai konektor Uji tulis. Panggil read_test_notes, lalu simpan satu catatan keputusan soal kemangi dengan save_test_note. Kutipan buktinya harus disalin persis dari pesannya.

5. Perhatikan apakah Claude minta izin sebelum menyimpan. Kalau ya, izinkan **sekali**, jangan "selalu".
6. Di jendela pertama, ketik `ringkasan` lalu Enter. Salin hasilnya.

**Lulus:** `lolos skema 5` dari lima percobaan. Kalau lima chat menghasilkan lebih dari lima panggilan simpan, tulis juga berapa chat yang berhasil.

## 4. Gemini

1. Di jendela pertama ketik `selesai`, lalu jalankan lagi perintah langkah 1. **Rahasianya berganti**; alamat tunnel tetap.
2. Buka gemini.google.com, lalu **Settings** > **Connected Apps** > **Custom apps** > **Add a custom app**. Kalau menunya tidak ada, buka
   **Personal Intelligence** dulu. Riwayat aktivitas harus menyala.
3. Isi alamat lengkap yang baru.
   - **Ditolak atau diminta login:** salin pesannya dan berhenti di sini. Ini sudah diperkirakan, karena server uji tidak punya halaman login. Ini **bukan**
     bukti bahwa Gemini tidak bisa menyimpan; Gemini diuji lagi di WP23.
   - **Diterima:** ulangi langkah 3 nomor 4 sampai 6 di Gemini. Ketik `@` untuk memilih aplikasinya.

## 5. Bereskan

1. Jendela pertama: `selesai`. Jendela kedua: `Ctrl+C`.
2. Hapus `Uji tulis` dari Claude, dan dari Gemini kalau sempat terpasang.

## 6. Kirim hasilnya

Salin ini ke chat perencana dan isi:

```text
Claude: berhasil __ dari 5 chat. Minta izin sebelum menyimpan: ya / tidak. Paket dan model: ____
Gemini: diterima / ditolak. Pesannya: ____  Kalau diterima: __ dari 5.
Tunnel: cloudflared / lainnya. WARP: menyala / mati.
Ringkasan:
<tempel hasil ringkasan>
```

Uji tambahan (tool yang muncul belakangan, ukuran besar, waktu tunggu) ada di PANDUAN dan **tidak wajib**. Catatan di WP48 berukuran kecil, jadi yang
menentukan WP22 adalah langkah 3.
