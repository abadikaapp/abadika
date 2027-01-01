# Menghubungkan aplikasi Gemini ke Abadika

Aplikasi Gemini bisa membaca **memori hasil kurasi** Abadika lewat akses jarak jauh dan mencari di **semua obrolan kecuali yang privat**. Ia hanya bisa membaca, setelah kamu menyelesaikan langkah berbagi dan mengizinkan tiap proses masuk. Rahasia yang jelas disamarkan sebelum teks keluar dari komputermu (upaya terbaik): jadikan privat obrolan berisi rahasia yang tidak ingin kamu bagikan ke Google.

## Sebelum mulai

- Abadika tidak terkunci dan **Berbagi** menyala.
- Cara menyambungkan, seperti di [panduan Claude](remote-claude-custom-connector.id.md#sebelum-mulai): **Bawaan** (tidak perlu memasang apa pun) atau **Aplikasi Tailscale**. Dengan Cloudflare WARP, pakai 1.1.1.1 (DNS only) atau matikan.
- Akun Google-mu menampilkan konektor MCP (Connected Apps). Kalau tidak, Google belum menyalakan fiturnya untuk akunmu.

## Langkah

1. Di Abadika, buka **Koneksi > Lanjutan**, centang persetujuan, tekan **Mulai akses jarak jauh**. Dengan **Bawaan**, ikuti langkahnya sampai alamat publik lulus diperiksa.
2. Di bawah **Tambah aplikasi web**, beri nama, pilih **Gemini**, buat data masuk. Salin **Alamat server**, **ID aplikasi**, dan **Rahasia** (hanya ditampilkan sekali).
3. Pilih obrolan yang privat, tinjau, lalu izinkan.
4. Di aplikasi Gemini, tambah konektor MCP, pilih opsi **pre-registered client**, tempel alamat, ID aplikasi (Client ID), dan rahasia (Client Secret). Sambungkan.
5. **Cepat:** Gemini hanya menunggu sebentar. Tekan **Izinkan** di notifikasi Windows Abadika, atau di Koneksi.
6. Minta Gemini memakai Abadika, misalnya "topik apa saja di Abadika saya?".

Alamat kembali yang dipakai Gemini harus berbentuk `https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-…`. Abadika menolak alamat Google lainnya.

## Setelah Lock

Lock langsung menutup alamat publik. Dengan kata sandi pemilik, Gemini tetap masuk: buka kunci, akses jarak jauh menyala sendiri, dan lanjutkan, sampai tidak dipakai 7 hari atau lewat 30 hari sejak kamu mengizinkannya. Kalau Gemini tetap minta disambungkan lagi, sambungkan dan izinkan dari notifikasi.

**Keluarkan semua**, mencabut aplikasi, mengganti kata sandi, atau memulihkan cadangan mengakhiri akses itu.
