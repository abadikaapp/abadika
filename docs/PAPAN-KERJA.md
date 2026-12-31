# Papan kerja Abadika

Satu halaman untuk memantau semua paket kerja (WP). Terakhir diperbarui: **1 Januari 2027**.

| ✅ Selesai | 🔵 Dikerjakan | 🟢 Siap mulai | 🟣 Menunggu kamu | ⚪ Belum bisa mulai | Total |
| :---: | :---: | :---: | :---: | :---: | :---: |
| 9 | 0 | 7 | 1 | 23 | 40 |

**Selesai** berarti sudah masuk `dev` (satu di antaranya ditutup karena dilebur). Orang lain baru mendapatkannya saat kamu merilis dari `dev` ke `main`.

## Yang menunggu kamu

| Apa | Kenapa penting | Cara |
| --- | --- | --- |
| Tes simpan dari Claude dan Gemini web (WP21) | WP22 tidak bisa mulai tanpa ini | [Runbook, sekitar 15 menit](../scripts/write-probe/RUNBOOK.id.md) |
| Kapan mau rilis | 7 paket sudah jadi tapi belum sampai ke pengguna | Bilang "rilis". [PR 332](https://github.com/abadikaapp/abadika/pull/332) sudah ada, tetapi masih punya 2 pemeriksaan merah |

Nanti juga: menyetujui aturan tulis AI (sebelum WP48), dan melihat peta yang sudah jalan (sebelum WP44 dan WP46 digabung).

## Urutan prioritas

Nomor WP hanya nama. Yang menentukan urutan adalah kolom **#**.

### Sprint utama: Constellation hidup

| # | Paket | Hasilnya buat kamu | Status | Menunggu |
| :---: | --- | --- | --- | --- |
| 1 | [WP43](implementation-plan/2027-01-01-briefs-living-constellation.md#wp43-every-chat-on-a-living-map) | Semua chat jadi titik di peta yang bergerak | 🟢 Siap | |
| 2 | [WP44](implementation-plan/2027-01-01-briefs-living-constellation.md#wp44-gravity-dead-stars-and-lines) | Topik punya gravitasi, keputusan lama jadi bintang mati, garis punya arti | ⚪ | WP43 |
| 3 | [WP46](implementation-plan/2027-01-01-briefs-living-constellation.md#wp46-looks) | Tampilan bisa diubah total, juga oleh AI | ⚪ | WP44 |

### Penting, jalan di samping sprint

| # | Paket | Hasilnya buat kamu | Status | Menunggu |
| :---: | --- | --- | --- | --- |
| 4 | [WP45](implementation-plan/2027-01-01-briefs-living-constellation.md#wp45-an-ai-knows-the-context) | AI langsung tahu konteksmu, termasuk chat kemarin | 🟢 Siap | |
| 5 | [WP21](implementation-plan/2027-01-01-briefs-living-constellation.md#wp21-second-part-the-write-adr) | Aturan tentang apa saja yang boleh ditulis AI | 🟣 Kamu | Tes di atas |
| 6 | [WP48](implementation-plan/2027-01-01-briefs-living-constellation.md#wp48-notes-while-you-talk) | Catatan terkurasi sendiri selagi kamu mengobrol | ⚪ | WP45, aturan dari WP21 |
| 7 | [WP22](implementation-plan/2027-01-01-briefs-living-constellation.md#wp22-claude-and-gemini-on-the-web-can-write-notes) | Claude dan Gemini web bisa menyimpan catatan | ⚪ | WP48, tes WP21 lulus |
| 8 | [WP23](implementation-plan/2027-01-01-briefs-living-constellation.md#wp23-proof-in-the-real-web-apps) | Bukti bahwa itu jalan di aplikasi web aslinya | ⚪ | WP22 |
| 9 | [WP19](implementation-plan/2027-01-01-briefs-living-constellation.md#wp19-sessions-from-claude-code-codex-and-antigravity-by-themselves) | Sesi Claude Code, Codex, dan Antigravity masuk otomatis | 🟢 Siap (rancangan dulu) | |
| 10 | [WP50](implementation-plan/2026-12-31-work-packages-wp11-wp35.md#wp50-long-work-keeps-its-status) | Status indeks, backup, dan impor tidak hilang saat pindah halaman | 🟢 Siap | |
| 11 | [WP36](implementation-plan/2026-12-31-work-packages-wp11-wp35.md#wp36-large-folders) | Folder besar bisa diindeks | ⚪ | WP50 bagian Sources |
| 12 | [WP13](implementation-plan/2026-12-31-work-packages-wp11-wp35.md#wp13-sharing-and-idle-lock) | Akses AI menyala lagi setelah buka kunci, waktu kunci bisa diatur | 🟢 Siap | |

### Berikutnya

| # | Paket | Hasilnya buat kamu | Status | Menunggu |
| :---: | --- | --- | --- | --- |
| 13 | [WP37](implementation-plan/2026-12-31-work-packages-wp11-wp35.md#wp37-one-click-connect-for-local-ai-apps) | Sambungkan AI lokal beserta skill-nya, satu klik | ⚪ | WP13 |
| 14 | [WP47](implementation-plan/2027-01-01-briefs-living-constellation.md#wp47-live-ai-activity) | Titik menyala saat AI membacanya | ⚪ | WP44 |
| 15 | [WP39](implementation-plan/2026-12-31-work-packages-wp11-wp35.md#wp39-web-access-without-tailscale-probe-and-adr) | Mencari cara akses web tanpa Tailscale, termasuk Portal | 🟢 Siap | |
| 16 | [WP38](implementation-plan/2026-12-31-work-packages-wp11-wp35.md#wp38-connection-guide-in-the-app) | Panduan menyambungkan AI di dalam aplikasi | ⚪ | WP37 |
| 17 | [WP40](implementation-plan/2026-12-31-work-packages-wp11-wp35.md#wp40-built-in-web-access) | Akses web bawaan, tanpa pasang apa-apa | ⚪ | WP38, WP39 disetujui kamu |
| 18 | [WP49](implementation-plan/2027-01-01-briefs-living-constellation.md#wp49-files-on-the-map-and-as-evidence) | File dari folder ikut tampil di peta | ⚪ | WP36, WP44, WP48 |
| 19 | [WP26](implementation-plan/2026-12-31-work-packages-wp11-wp35.md#4-where-the-detail-lives) | Data yang dihapus tidak kembali lewat backup | ⚪ | Rincian dari perencana |
| 20 | [WP41](implementation-plan/2026-12-31-work-packages-wp11-wp35.md#wp41-detailed-search-in-archive) | Pencarian rinci di Archive | 🟢 Siap | |
| 21 | [WP42](implementation-plan/2026-12-31-work-packages-wp11-wp35.md#wp42-map-name-and-colours) | Ganti nama Constellation dan palet warna aplikasi | ⚪ | WP13 |

### Nanti

| # | Paket | Hasilnya buat kamu | Status | Menunggu |
| :---: | --- | --- | --- | --- |
| 22 | WP18, lalu WP20 | Lanjutkan chat lama di agen lokal, lalu di web | ⚪ | Rincian dari perencana |
| 23 | WP27, WP28, WP29, WP30 | Workstation, sebagai tambahan opsional di dalam Abadika | ⚪ | WP19, WP23, WP26 |
| 24 | WP32, WP33, WP34, WP35 | Catatan lama dan baru, skill bersama, pencarian yang paham maksud, kurasi berkala | ⚪ | WP30 |

## Apa yang bisa jalan bareng

Paling banyak **lima agen sekaligus**. Satu jalur dikerjakan satu agen; antarjalur boleh bersamaan.

| Jalur | Sekarang | Setelah itu |
| --- | --- | --- |
| **A. Peta** (utama) | WP43 | WP44 → WP46 → WP47 |
| **B. Konteks dan tulisan** | WP45 | WP48 → WP22 → WP23 |
| **C. Koneksi dan pengaturan** | WP13 | WP37 → WP38 → WP40, lalu WP42 |
| **D. Folder** | WP50 | WP36 → WP49 |
| **E. Sesi agen** | WP19 | WP41 |

WP39 tidak menyentuh aplikasinya, jadi bisa diselipkan saat ada tempat kosong. Kalau agennya kurang dari lima, urutannya: WP43, WP45, WP19, WP50, WP13.

## Laporanmu dan paketnya

| Yang kamu laporkan | Ditangani di | Status |
| --- | --- | --- |
| Status indeks hilang setelah pindah halaman | WP50 | 🟢 Siap |
| Folder besar tidak bisa diindeks | WP36 | ⚪ |
| Menyambungkan AI lokal terlalu ribet | WP37 | ⚪ |
| Tidak ada panduan menyambungkan | WP38 | ⚪ |
| Tidak mau pasang Tailscale, bentrok dengan WARP | WP39, WP40 | 🟢 / ⚪ |
| Pencarian Archive kurang rinci | WP41 | 🟢 Siap |
| Nama Constellation dan warna tidak bisa diganti | WP42 | ⚪ |

## Sudah selesai

| Paket | Isi | Di mana | PR |
| --- | --- | --- | --- |
| WP11 | Judul chat ChatGPT tidak salah lagi | `dev` | [327](https://github.com/abadikaapp/abadika/pull/327) |
| WP12 | Buka folder ekstensi dari Connections | `dev` | [324](https://github.com/abadikaapp/abadika/pull/324) |
| WP14 | Jumlah tautan mengabaikan chat yang dilupakan | versi 1.0.0 | [310](https://github.com/abadikaapp/abadika/pull/310) |
| WP15 | Kemajuan impor terlihat | `dev` | [325](https://github.com/abadikaapp/abadika/pull/325) |
| WP16 | Peta Constellation bisa di-zoom | `dev` | [331](https://github.com/abadikaapp/abadika/pull/331) |
| WP24 | Pemeriksaan kecepatan sebelum rilis | `dev` | [330](https://github.com/abadikaapp/abadika/pull/330) |
| WP25 | Satu model ancaman keamanan | `dev` | [326](https://github.com/abadikaapp/abadika/pull/326) |
| WP31 | Pekerjaan latar belakang untuk indeks pencarian | `dev` | [329](https://github.com/abadikaapp/abadika/pull/329) |
| WP17 | Ditutup: isinya dilebur ke WP44 dan WP48 | | |

Alat tes WP21 juga sudah di `dev` ([328](https://github.com/abadikaapp/abadika/pull/328)), tetapi paketnya belum selesai.

## Dokumen rencana

- [Rencana utama](implementation-plan/2026-12-31-work-packages-wp11-wp35.md): semua paket, urutan, dan aturan kerja.
- [Rincian ketat paket baru](implementation-plan/2027-01-01-briefs-living-constellation.md): cakupan dan syarat lulus.
- [Rancangan Constellation hidup](implementation-plan/2027-01-01-living-constellation-design.md): alasan di balik rancangannya.
- [Acuan tampilan](ui/evidence/living-constellation/README.md): purwarupa dan 12 gambar.

---

*Untuk agen: halaman ini ringkasan untuk owner. Status resmi tetap di Notion, cakupan dan urutan tetap di rencana utama.
Siapa pun yang mengubah status di Notion atau urutan di rencana memperbarui halaman ini juga: baris paketnya, tabel angka, dan
tanggalnya. Hanya perencana atau peninjau yang mengeditnya, langsung setelah penggabungan, bukan dari cabang paket.*
