# Panduan owner: uji akses web tanpa pasang Tailscale (WP39)

Semua datanya karangan. Server uji tidak membaca Abadika atau arsipmu. Mulai dari Cloudflare, karena
programnya sudah terpasang.

## 1. Cek WARP (2 menit)

Matikan WARP, jalankan perintah ini, lalu nyalakan WARP dan jalankan lagi. Catat apakah Tailscale masih
"logged out". Kalau memang belum pernah masuk, masuk dulu saat WARP mati.

```powershell
& "$env:ProgramFiles\Tailscale\tailscale.exe" status
```

## 2. Nyalakan server uji

Di folder repo:

```powershell
node scripts/tunnel-probe/server.mjs
```

Layar menampilkan **Client ID** dan **Client secret**. Jangan tempel secret ke chat, PR, atau Notion.

## 3. Buka terowongan (jendela kedua)

```powershell
cloudflared tunnel --url http://127.0.0.1:8765
```

Salin alamat `https://….trycloudflare.com`.

## 4. Sambungkan

Di Claude web dan di Gemini, tambahkan konektor dengan URL `<alamat>/mcp`, lalu isi Client ID dan Client
secret tadi. Lalu tulis di chat: *"Panggil read_test_note dari konektor uji."*

Di jendela server harus terlihat baris `POST /mcp 200`. Lakukan sekali dengan WARP mati dan sekali dengan WARP
menyala.

## 5. Uji mulai ulang

Matikan terowongan, nyalakan lagi, dan catat apakah alamatnya sama. Untuk terowongan cepat Cloudflare
alamatnya pasti berubah.

## 6. Selesai

Tekan `Ctrl+C` di kedua jendela, lalu hapus konektor uji di Claude dan Gemini.

Isi hasilnya di tabel bagian 5 pada [MP-WP39-probe.md](MP-WP39-probe.md), atau cukup beri tahu agen
hasilnya. Portal, ngrok, dan Tailscale bawaan dilanjutkan setelah kamu mengizinkan unduhannya.
