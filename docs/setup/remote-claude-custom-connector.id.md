# Menghubungkan Claude (claude.ai, desktop, HP) ke Abadika

Claude di web bisa membaca **memori hasil kurasi** Abadika (topik, catatan, tautan, dan kutipan pendek) lewat akses jarak jauh, dan bisa mencari di **semua obrolan kecuali yang kamu jadikan privat**, termasuk obrolan yang kamu simpan belakangan. Claude hanya bisa membaca, hanya setelah kamu menyelesaikan langkah berbagi, dan hanya setelah kamu mengizinkan tiap proses masuk. Obrolan privat tetap tidak terlihat. Alat tulis dan massal tidak tersedia untuk Claude di web; itu tetap untuk aplikasi di komputermu sendiri.

## Sebelum mulai

- Abadika tidak terkunci dan **Berbagi** menyala (Koneksi).
- Akun Tailscale (yang gratis cukup). Kamu tidak perlu memasang Tailscale: pilih **Bawaan** di Koneksi > Lanjutan, dan Abadika mengunduh pembantu kecil sekali saja (sekitar 23 MB, dari rilis GitHub proyek ini) lalu memeriksanya sebelum dijalankan. Perlu kata sandi pemilik, karena kunci koneksinya hanya disimpan terenkripsi.
- Kalau sudah memakai aplikasi Tailscale, kamu boleh tetap memakainya (**Aplikasi Tailscale**): tersambung, sudah masuk, MagicDNS, sertifikat HTTPS, dan Funnel diizinkan, serta **Siap** setelah **Periksa lagi**. Kedua cara punya alamat web yang berbeda, jadi setelah berpindah masukkan alamat baru di tiap aplikasi web.
- Kalau memakai Cloudflare WARP, ubah ke **1.1.1.1 (DNS only)** atau matikan. Saat WARP membawa lalu lintasmu, aplikasi web bisa tidak mencapai komputermu; Abadika akan memperingatkan.

## Langkah

1. Di Abadika, buka **Koneksi > Lanjutan: izinkan Claude dan Gemini menjangkau memorimu**.
2. Centang persetujuan, lalu tekan **Mulai akses jarak jauh**. Dengan **Bawaan**, ikuti langkah di halaman: **Masuk dengan Tailscale** di peramban, nyalakan sertifikat HTTPS dan Funnel kalau Tailscale memintanya, lalu tunggu alamat publik diperiksa (pertama kali bisa beberapa menit).
3. Di bawah **Tambah aplikasi web**, beri nama yang kamu kenali (hanya nama ini yang muncul saat ia minta masuk), pilih **Claude**, lalu buat data masuknya. Biarkan **Masuk tanpa rahasia** mati, kecuali Claude menolak rahasianya.
4. Salin **Alamat server**, **ID aplikasi**, dan **Rahasia**. Rahasia hanya ditampilkan sekali.
5. Abadika membuka layar pilihan obrolan privat. Semua obrolan awalnya menyala; matikan yang tidak boleh dibaca aplikasi ini, tinjau, lalu izinkan. Sebelum itu tidak ada yang bisa dibaca.
6. Di Claude, buka **Settings > Connectors > Add custom connector**. Tempel alamat server. Di pengaturan lanjutan, tempel ID aplikasi sebagai **Client ID** dan rahasia sebagai **Client Secret**. Simpan, lalu tekan **Connect**.
7. Abadika menampilkan bahwa aplikasi itu menunggu izinmu, di aplikasi dan sebagai notifikasi Windows. Periksa namanya, lalu tekan **Izinkan**.
8. Di obrolan Claude, minta ia memakai Abadika, misalnya "daftar topik Abadika saya".

Akses jarak jauh yang kamu biarkan menyala akan menyala lagi setiap buka kunci, sampai kamu menekan **Hentikan akses jarak jauh** atau mematikan Berbagi.

## Obrolan privat

Satu daftar privat berlaku untuk semua aplikasi web yang kamu tambahkan dengan cara ini. Koneksi ChatGPT terpisah dan tetap per obrolan. Teks yang terlihat seperti rahasia (kunci API, token, kata sandi) disamarkan sebelum keluar dari komputermu; ini upaya terbaik, jadi jadikan privat obrolan yang berisi rahasia.

## Berhenti dan mengunci

Hentikan akses jarak jauh, matikan Berbagi, atau kunci Abadika, dan alamat publik langsung tertutup; tidak ada yang dilayani.

Dengan kata sandi pemilik, kamu tetap masuk: setelah membuka kunci, akses jarak jauh menyala sendiri lagi dan Claude lanjut tanpa masuk ulang, sampai tidak dipakai 7 hari atau sudah lewat 30 hari sejak kamu mengizinkannya. Tanpa kata sandi, tiap aplikasi harus masuk lagi.

Untuk mengakhiri sekarang, tekan **Keluarkan semua** (semua aplikasi web dan koneksi Tailscale bawaan), atau cabut satu aplikasi. Mengganti kata sandi atau memulihkan cadangan juga mengeluarkan semuanya.
