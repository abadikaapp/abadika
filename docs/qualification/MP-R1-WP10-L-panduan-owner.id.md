# MP-R1-WP10 · Gate L Release 1: panduan owner (pakai installer)

Status: **`NOT_RUN`**. Dijalankan owner di Windows x64, memakai installer dari workflow **Release build** pada satu SHA kandidat. Tidak perlu `npm run dev` dan tidak perlu mengompilasi apa pun. Agen tidak login ke akun mana pun dan tidak membuka arsip asli.

Panduan ini menggabungkan pemeriksaan WP01, WP06, WP07, WP08, WP09, WP09.8, WP09.9 dan MP-SEC-13. Gate L dijalankan **sebelum** PR WP10 ditandai Ready, supaya bug yang ketemu di sini tidak membuat tes 100K berjalan dua kali.

**Privasi bukti.** Jangan catat judul atau isi chat, kata sandi, kode pemulihan, kunci akses, rahasia, email, nama komputer, alamat `*.ts.net`, atau path pribadi. Cukup `PASS`, `FAIL`, `PARTIAL`, `NOT_RUN`, `BLOCKED` atau `PROVIDER_BLOCKED`, ditambah alasan singkat.

## 0. Siapkan (sekali)

> **Penting.** Abadika adalah aplikasi terpisah dari Mind Place. Arsipnya di `%APPDATA%\Abadika` dan mulai kosong. Arsip Mind Place tetap di `%APPDATA%\Mind Place` (dan `%APPDATA%\Mind Place - lama`, kalau dulu kamu mengganti namanya). Abadika tidak membaca, memindah atau menghapus folder itu. Jangan hapus foldernya dan jangan copot Mind Place selama tes ini. Jangan mengandalkan `ABADIKA_DATA_DIR`: aplikasi dari Start menu dan host browser tidak membawanya.

1. Menutup jendela Abadika hanya menyembunyikannya ke system tray. Untuk benar-benar keluar: klik kanan ikon Abadika di tray (mungkin di balik tanda `^`), lalu **Keluar dari Abadika**. Keluar dari Abadika dengan cara itu kalau masih berjalan, lalu tutup Mind Place dan semua browser yang memakai extension-nya. Mind Place harus tetap tertutup selama tes, karena keduanya memakai port yang sama untuk aplikasi AI. Tutup juga game dan aplikasi berat lain.
2. Pastikan tidak ada yang masih berjalan dan arsip Abadika belum ada. Perintah ini hanya memeriksa, tidak mengubah apa pun:

   ```powershell
   if (Get-Process mind-place, mind-place-capture-host, abadika, abadika-capture-host -ErrorAction SilentlyContinue) { throw 'Keluar dari Abadika lewat ikon tray, lalu tutup Mind Place dan browser dulu.' }
   if (Test-Path (Join-Path $env:APPDATA 'Abadika')) { throw 'Folder Abadika sudah ada. Berhenti dan periksa dulu.' }
   'Siap.'
   ```

   Kalau folder Abadika sudah ada dari tes sebelumnya, ganti namanya, misalnya menjadi `Abadika - uji 1`, lalu ulangi pemeriksaan.

3. Unduh artefak `abadika-windows-<versi>` dari run Release build kandidat, lalu ekstrak. Isinya installer, ZIP portable dan `SHA256SUMS.txt`.
4. Bandingkan hash installer dengan baris di `SHA256SUMS.txt`. Kalau berbeda, berhenti.

   ```powershell
   Get-FileHash .\Abadika-v*-setup.exe -Algorithm SHA256
   ```

5. Jalankan installer. Installer belum ditandatangani, jadi Windows SmartScreen bisa memperingatkan. Lanjutkan hanya kalau hash di langkah 4 cocok.
6. Buka Abadika dari Start menu. **Harus muncul penyiapan baru.** Kalau yang muncul layar kunci atau chat lama, tutup dan ulangi langkah 2.

Catat SHA kandidat, nomor run, versi, versi Windows dan tanggal.

## A. Vault baru dan kata sandi

| # | Lakukan | Yang benar |
| --- | --- | --- |
| A1 | Coba kata sandi 11 karakter, lalu buat yang 12 karakter atau lebih | Yang 11 ditolak |
| A2 | Simpan kode pemulihan di luar komputer ini | Aplikasi meminta kode diketik ulang |
| A3 | Tekan **Kunci**, coba kata sandi salah, lalu yang benar | Salah ditolak, benar membuka |
| A4 | Pengaturan > **Ganti kata sandi**, lalu kunci dan buka | Hanya yang baru berfungsi |
| A5 | Di layar kunci pilih **Pakai kode pemulihan**: kode salah dulu, lalu kode benar | Kode salah tidak mengubah apa pun; kode benar mengatur kata sandi baru dan arsip tetap terbuka |
| A6 | Buka Abadika sekali lagi dari Start menu | Jendela yang sudah ada maju ke depan |
| A7 | Baca bagian enkripsi dan pemulihan di Pengaturan | Sesuai dengan yang kamu alami di A3 sampai A5 |

## B. Impor

1. Arsip > **Impor percakapan**: masukkan ekspor ChatGPT, Claude dan Gemini, satu per satu. Yang besar bisa makan 10 sampai 20 menit. Jangan ubah file ekspornya.
2. Buka beberapa chat dari tiap layanan. Tidak ada pesan, waktu atau nama model yang dikarang. Yang tidak ada harus ditandai.
3. Impor salah satu ekspor sekali lagi: muncul "Ekspor ini sudah ada di arsipmu", tanpa duplikat.
4. Tunggu sampai Pengaturan > Pencarian menunjukkan chat hasil impor sudah masuk. Kalau tertinggal, tekan **Bangun ulang pencarian** dan catat itu sebagai temuan.

## C. Simpan dari browser

1. Koneksi > **Simpan obrolan dari browser**: tekan **Daftarkan** untuk browsermu, walaupun dulu sudah terdaftar. Pendaftaran lama menunjuk ke Mind Place atau build lama.
2. Di halaman extension browser, hapus extension Mind Place atau Abadika yang lama, lalu muat folder yang ditunjukkan aplikasi. Versinya harus **1.4.2**.
3. Simpan satu chat panjang secara manual di ChatGPT, Claude dan Gemini, dengan memuat pesan lama. Pesan pertama ikut tersimpan. Kalau batas waktu tercapai, aplikasi harus mengatakannya.
4. Nyalakan simpan otomatis untuk satu layanan, lalu kirim satu pesan. Chat tersimpan tanpa halaman bergeser sendiri.
5. Simpan dua chat berturut-turut. Keduanya berhasil dan muncul di pencarian.
6. Coba simpan saat Abadika terkunci. Harus ditolak dengan pesan yang jelas.

## D. Baca, cari, ekspor, cadangkan

1. Buka chat yang berisi harga (`$20`), rumus, kode dan daftar. Semuanya terbaca benar.
2. Info > **Halaman asli** membuka browser bawaan.
3. Ekspor chat yang punya gambar, lalu buka hasilnya.
4. Pengaturan > **Cadangkan** ke folder di luar `%APPDATA%\Abadika`. Selesai tanpa error. Pemulihan cadangan belum ada di aplikasi, jadi tidak diuji.
5. Koneksi tidak menampilkan kartu ChatGPT "Remote bridge" atau tunnel.

## E. Kurasi satu topik lewat Claude Code atau Antigravity

1. Koneksi: nyalakan **Bagikan memori ke aplikasi AI**, isi nama aplikasi, tekan **Buat akses**, salin kuncinya. Aplikasi lokal langsung bisa membaca **semua** chat, jadi tidak ada langkah memilih chat.
2. Buka PowerShell 7 di folder kosong yang baru, lalu masukkan kuncinya:

   ```powershell
   $env:ABADIKA_MCP_TOKEN = Read-Host -MaskInput 'Abadika key'
   ```

   Untuk Claude Code, tambahkan Abadika:

   ```powershell
   claude mcp add --transport http --scope project abadika http://127.0.0.1:43731/mcp --header 'Authorization: Bearer ${ABADIKA_MCP_TOKEN}'
   ```

3. Koneksi > **Salin skill** untuk aplikasi itu, simpan di lokasi yang disebut layar, lalu jalankan aplikasinya dari jendela PowerShell yang sama.
4. Minta: `kurasi topik <topik kecil milikmu>`.
5. Sebelum diterbitkan, topiknya **belum** muncul di Memori atau pencarian.
6. Buka drafnya di Konstelasi. Cocokkan minimal tiga catatan dengan chat asalnya, keluarkan satu chat, lalu **Terbitkan paket**. Topik muncul di Memori dan Konstelasi.

## F. Claude dan Gemini di web

Butuh Tailscale aktif dengan MagicDNS, HTTPS dan Funnel. Siapkan dua chat sekali pakai:

- **Chat A** (dikurasi ke topik `wp10-test` dengan cara bagian E): berisi `jeruk-biru-42`, kunci palsu `sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz0123` dan `http://192.168.1.20/admin`.
- **Chat B** (akan dijadikan privat): berisi `apel-merah-77`.

> Mulai langkah 2, layanan web bisa membaca **semua** chat di arsip ini yang tidak privat, termasuk hasil impor di bagian B. Kalau tidak mau, kerjakan bagian F sebelum bagian B.

Lakukan untuk Claude, lalu untuk Gemini:

| # | Lakukan | Yang benar |
| --- | --- | --- |
| F1 | Koneksi > Lanjutan: setujui, **Mulai akses jarak jauh** | Statusnya **Siap**, lalu aktif |
| F2 | **Tambah aplikasi web** > **Buat akses masuk**, salin tiga nilainya. Matikan Chat B di layar **Pilih obrolan yang tetap privat**, tinjau, **Izinkan dan lanjutkan** | Layar menjelaskan bahwa teks dikirim ke penyedia aplikasi |
| F3 | Pasang konektornya di Claude atau Gemini, tekan **Izinkan** di notifikasi Windows | Notifikasi hanya memuat nama aplikasi, **Izinkan** dan **Tolak** |
| F4 | Tanya alat Abadika apa saja yang ada | Tepat enam: `curated_topics`, `topic_index`, `curated_node`, `curated_edges`, `memory_search`, `memory_fetch` |
| F5 | Tanya isi topik `wp10-test` | Terjawab tanpa izin tambahan; kunci dan tautan tampil sebagai `[masked …]` |
| F6 | Cari `jeruk-biru-42`, buka pesannya | Ketemu; kunci dan tautan tersamar di cuplikan dan di pesan |
| F7 | Cari `apel-merah-77` | Tidak ketemu |
| F8 | Simpan chat baru, lalu tanyakan isinya | Ketemu tanpa langkah izin |
| F9 | Jadikan chat baru itu privat lewat Arsip > Info, lalu tanya lagi di percakapan web yang baru | Tidak ketemu |
| F10 | Putuskan, sambungkan lagi, tekan **Tolak** | Aplikasi web melaporkan gagal masuk |
| F11 | Sambungkan lagi, izinkan, lalu **Kunci** Abadika | Panggilan berikutnya gagal. Setelah dibuka, akses jarak jauh harus dimulai dan diizinkan lagi |
| F12 | Mulai menyambung, biarkan notifikasinya, kunci, buka, lalu tekan **Izinkan** pada notifikasi lama | Tidak ada akses yang diberikan |
| F13 | Cabut aplikasinya | Panggilan berikutnya gagal |

Kalau Gemini tidak menyediakan konektor MCP di akunmu, tulis `PROVIDER_BLOCKED`.

## G. Kunci otomatis

Lakukan saat tidak ada impor yang berjalan. Buka kunci lagi di antara tiap langkah.

| # | Lakukan | Yang benar |
| --- | --- | --- |
| G1 | Tidurkan PC, bangunkan | Abadika terkunci |
| G2 | `Win+L`, lalu masuk lagi | Terkunci |
| G3 | Matikan **Kunci bersama Windows**, ulangi `Win+L` | Tetap terbuka |
| G4 | Dengan sakelar masih mati, tidurkan PC lagi | Tetap terkunci: PC tidur selalu mengunci |
| G5 | Nyalakan lagi sakelarnya. Diamkan 30 menit tanpa menyimpan chat atau memakai aplikasi AI | Terkunci |

## H. Tampilan

1. Lihat Beranda, Arsip, Memori, Konstelasi, Koneksi dan Pengaturan dalam tema terang dan gelap, bahasa Indonesia dan Inggris, di jendela lebar dan sempit.
2. Ulangi sekilas pada skala Windows 100%, 125% dan 150%.
3. Tidak ada teks terpotong, bahasa campur, atau hash dan ID mentah di tampilan biasa.

## I. Tray dan buka saat Windows menyala

Kerjakan dengan Abadika terpasang dari installer. Buka kunci lagi di antara langkah bila perlu.

| # | Lakukan | Yang benar |
| --- | --- | --- |
| I1 | Tekan X pada jendela, lalu buka lagi dan coba Alt+F4 | Jendela hilang, ikon Abadika ada di tray. Pada X yang pertama muncul satu notifikasi Windows; selanjutnya tidak |
| I2 | Dengan jendela tersembunyi dan belum dikunci, simpan satu chat dari browser | Tersimpan |
| I3 | Klik kiri ikon tray | Jendela muncul, masih terbuka (tidak terkunci) |
| I4 | Sembunyikan lagi, lalu buka Abadika dari Start menu | Jendela yang sama muncul; tidak ada salinan kedua |
| I5 | Klik kanan ikon tray > **Kunci sekarang**, lalu **Buka Abadika** | Layar kunci tampil |
| I6 | Buka kunci, sembunyikan, diamkan 30 menit tanpa memakai apa pun; ulangi sekali dengan `Win+L` | Terkunci dalam keadaan tersembunyi |
| I7 | Klik kanan ikon tray > **Keluar dari Abadika** | Ikon hilang dan proses `abadika` tidak ada di Task Manager |
| I8 | Pengaturan > nyalakan **Buka saat Windows menyala**, lalu sign out dan sign in | Abadika terbuka dengan layar kunci dan kursor siap di kotak kata sandi |
| I9 | Matikan Abadika di Task Manager > Startup apps, lalu lihat Pengaturan | Sakelar tampil mati; menyalakannya lagi mengaktifkan kembali |
| I10 | Dengan sakelar menyala, pasang installer yang sama atau yang lebih baru di atasnya | Sakelar tetap menyala |
| I11 | Saat Abadika berjalan di tray, sign out atau matikan Windows | Tidak ada peringatan "aplikasi menghalangi shutdown" |
| I12 | Hapus instalasi Abadika (hanya bila kamu memang mau) | Tidak ada entri Abadika di Startup apps |

## Setelah selesai

1. Hentikan akses jarak jauh, matikan berbagi, cabut semua aplikasi, hapus konektor di Claude dan Gemini. `tailscale funnel status` harus kosong.
2. Keluar dari Abadika lewat ikon tray, lalu tutup browser.
3. Pilih satu:
   - **Lanjut memakai Abadika.** Biarkan folder arsip Mind Place sampai chat penting sudah ada di Abadika dan bisa dibuka.
   - **Kembali ke Mind Place.** Matikan **Buka saat Windows menyala** kalau sempat dinyalakan, keluar dari Abadika lewat tray, buka Mind Place, lalu daftarkan lagi browser dan muat lagi extension Mind Place. Arsip lamanya tidak berubah karena tes ini.

Kalau komputer blackscreen atau restart, berhenti. Catat langkah dan jamnya, lalu laporkan. Itu tidak otomatis berarti Abadika gagal, tetapi langkah itu harus diulang.

## Lembar hasil

```text
MP-R1-WP10 Gate L
SHA kandidat / nomor run:
Versi / hash installer cocok:   <versi> / <ya | tidak>
Tanggal / versi Windows:
A Kata sandi:                   <hasil, langkah yang gagal>
B Impor:                        ChatGPT <hasil> | Claude <hasil> | Gemini <hasil>
C Browser:                      ChatGPT <hasil> | Claude <hasil> | Gemini <hasil>
D Baca, ekspor, cadangkan:
E Kurasi:                       <aplikasi dan versi>, <hasil>
F Web:                          Claude <hasil> | Gemini <hasil>
G Kunci otomatis:
H Tampilan:
I Tray dan startup:
Temuan:                         <langkah, yang terjadi; tanpa isi chat>
Keputusan owner:                PASS | PARTIAL diterima untuk <bagian> | FAIL
```

`PASS` berarti semua bagian sesuai. Bagian yang tidak dijalankan ditulis `NOT_RUN` dengan alasannya, dan owner menerimanya secara tertulis. Bug diperbaiki di cloud, lalu installer baru dibuat dari SHA baru. Bagian yang tersentuh perbaikan diulang.
