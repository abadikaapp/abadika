# Papan kerja Abadika

Satu halaman untuk memantau semua paket kerja (WP). Terakhir diperbarui: **2 Januari 2027**, setelah rilis
[Abadika 1.0.1](https://github.com/abadikaapp/abadika/releases/tag/v1.0.1).

| ✅ Selesai | 🔵 Dikerjakan | 🟢 Siap mulai | 🟣 Menunggu kamu | ⚪ Belum bisa mulai | Total |
| :---: | :---: | :---: | :---: | :---: | :---: |
| 15 | 2 | 6 | 1 | 17 | 41 |

**Selesai** berarti sudah masuk `dev` (satu di antaranya ditutup karena dilebur). Yang selesai tetapi
belum dirilis: WP43, WP44, dan WP50.

## Yang menunggu kamu

| Apa | Kenapa penting | Cara |
| --- | --- | --- |
| Tes simpan dari Claude dan Gemini web (WP21) | WP22 tidak bisa mulai tanpa ini | [Runbook, sekitar 15 menit](../scripts/write-probe/RUNBOOK.id.md) |

Nanti juga: menyetujui aturan tulis AI (sebelum WP48), dan melihat tampilan baru (sebelum WP46 digabung).

## Urutan prioritas

Nomor WP hanya nama. Yang menentukan urutan adalah kolom **#**.

Kolom **Rumit** adalah perkiraan kerumitan dari 1 sampai 10. Yang dinilai: banyaknya bagian yang disentuh, risiko untuk data dan
keamanan, hal yang belum pasti, dan beratnya pembuktian. Angka ini bukan lama pengerjaan dan bukan prioritas.

| Angka | Artinya |
| :---: | --- |
| 1–3 | Perubahan kecil di satu tempat, risikonya rendah |
| 4–6 | Beberapa bagian sekaligus, jalannya sudah jelas |
| 7–8 | Lintas sistem, atau syarat keamanan dan kecepatannya ketat |
| 9–10 | Fondasi baru yang berisiko; dipecah jadi beberapa PR |

Tanda \* berarti perkiraan kasar, karena rincian ketat paketnya belum ditulis.

### Sprint utama: Constellation hidup

| # | Paket | Hasilnya buat kamu | Rumit | Status | Menunggu |
| :---: | --- | --- | :---: | --- | --- |
| 1 | [WP43](implementation-plan/2027-01-01-briefs-living-constellation.md#wp43-every-chat-on-a-living-map) | Semua chat jadi titik di peta yang bergerak | 8 | ✅ Masuk `dev` | |
| 2 | [WP44](implementation-plan/2027-01-01-briefs-living-constellation.md#wp44-gravity-dead-stars-and-lines) | Topik punya gravitasi, keputusan lama jadi bintang mati, garis punya arti | 8 | ✅ Masuk `dev` | |
| 3 | [WP51](implementation-plan/2026-12-31-work-packages-wp11-wp35.md#wp51-one-memory-page) | Ukuran halaman dan jarak tiap komponen diseragamkan, lalu Arsip, peta, dan catatan jadi satu halaman Memori dengan tiga tab | 7 | 🔵 Bagian 1 dari 4 selesai, bagian 2 dikerjakan (Gemini 4 Helium) | |
| 4 | [WP46](implementation-plan/2027-01-01-briefs-living-constellation.md#wp46-looks) | Tampilan bisa diubah total, juga oleh AI | 9 | 🟢 Siap, setelah WP51 di jalurnya | |

### Penting, jalan di samping sprint

| # | Paket | Hasilnya buat kamu | Rumit | Status | Menunggu |
| :---: | --- | --- | :---: | --- | --- |
| 5 | [WP45](implementation-plan/2027-01-01-briefs-living-constellation.md#wp45-an-ai-knows-the-context) | AI langsung tahu konteksmu, termasuk chat kemarin | 7 | 🔵 Dikerjakan (Gemini 4 Helium) | |
| 6 | [WP21](implementation-plan/2027-01-01-briefs-living-constellation.md#wp21-second-part-the-write-adr) | Aturan tentang apa saja yang boleh ditulis AI | 4 | 🟣 Kamu | Tes di atas |
| 7 | [WP48](implementation-plan/2027-01-01-briefs-living-constellation.md#wp48-notes-while-you-talk) | Catatan terkurasi sendiri selagi kamu mengobrol | 9 | ⚪ | WP45, aturan dari WP21 |
| 8 | [WP22](implementation-plan/2027-01-01-briefs-living-constellation.md#wp22-claude-and-gemini-on-the-web-can-write-notes) | Claude dan Gemini web bisa menyimpan catatan | 8 | ⚪ | WP48, tes WP21 lulus |
| 9 | [WP23](implementation-plan/2027-01-01-briefs-living-constellation.md#wp23-proof-in-the-real-web-apps) | Bukti bahwa itu jalan di aplikasi web aslinya | 4 | ⚪ | WP22 |
| 10 | [WP19](implementation-plan/2027-01-01-briefs-living-constellation.md#wp19-sessions-from-claude-code-codex-and-antigravity-by-themselves) | Sesi Claude Code, Codex, dan Antigravity masuk otomatis | 10 | 🟢 Siap (rancangan sudah disetujui) | |
| 11 | [WP50](implementation-plan/2026-12-31-work-packages-wp11-wp35.md#wp50-long-work-keeps-its-status) | Status indeks, backup, dan impor tidak hilang saat pindah halaman | 5 | ✅ Masuk `dev` | |
| 12 | [WP36](implementation-plan/2026-12-31-work-packages-wp11-wp35.md#wp36-large-folders) | Folder besar bisa diindeks | 6 | 🟢 Siap | |

### Berikutnya

| # | Paket | Hasilnya buat kamu | Rumit | Status | Menunggu |
| :---: | --- | --- | :---: | --- | --- |
| 13 | [WP37](implementation-plan/2026-12-31-work-packages-wp11-wp35.md#wp37-one-click-connect-for-local-ai-apps) | Sambungkan AI lokal beserta skill-nya, satu klik | 6 | 🟢 Siap | |
| 14 | [WP47](implementation-plan/2027-01-01-briefs-living-constellation.md#wp47-live-ai-activity) | Titik menyala saat AI membacanya | 5 | 🟢 Siap, setelah WP46 di jalurnya | |
| 15 | [WP38](implementation-plan/2026-12-31-work-packages-wp11-wp35.md#wp38-connection-guide-in-the-app) | Panduan menyambungkan AI di dalam aplikasi | 4 | ⚪ | WP37 |
| 16 | [WP49](implementation-plan/2027-01-01-briefs-living-constellation.md#wp49-files-on-the-map-and-as-evidence) | File dari folder ikut tampil di peta | 7 | ⚪ | WP36, WP48 |
| 17 | [WP26](implementation-plan/2026-12-31-work-packages-wp11-wp35.md#4-where-the-detail-lives) | Data yang dihapus tidak kembali lewat backup | 7\* | ⚪ | Rincian dari perencana |
| 18 | [WP41](implementation-plan/2026-12-31-work-packages-wp11-wp35.md#wp41-detailed-search-in-archive) | Pencarian rinci di Archive | 6 | ⚪ | WP51 |
| 19 | [WP42](implementation-plan/2026-12-31-work-packages-wp11-wp35.md#wp42-map-name-and-colours) | Ganti nama Constellation dan palet warna aplikasi | 3 | 🟢 Siap | |

### Nanti

| # | Paket | Hasilnya buat kamu | Rumit | Status | Menunggu |
| :---: | --- | --- | :---: | --- | --- |
| 20 | WP18, lalu WP20 | Lanjutkan chat lama di agen lokal, lalu di web | WP18: 4\*, WP20: 6\* | ⚪ | Rincian dari perencana |
| 21 | WP27, WP28, WP29, WP30 | Workstation, sebagai tambahan opsional di dalam Abadika | WP27: 8\*, WP28: 7\*, WP29: 7\*, WP30: 5\* | ⚪ | WP19, WP23, WP26 |
| 22 | WP32, WP33, WP34, WP35 | Catatan lama dan baru, skill bersama, pencarian yang paham maksud, kurasi berkala | WP32: 7\*, WP33: 6\*, WP34: 8\*, WP35: 7\* | ⚪ | WP30 |

## Apa yang bisa jalan bareng

Paling banyak **lima agen sekaligus**. Satu jalur dikerjakan satu agen; antarjalur boleh bersamaan.

| Jalur | Sekarang | Setelah itu |
| --- | --- | --- |
| **A. Peta** (utama) | WP51 | WP46 → WP47 |
| **B. Konteks dan tulisan** | WP45 | WP48 → WP22 → WP23 |
| **C. Koneksi dan pengaturan** | WP37 | WP38, lalu WP42 |
| **D. Folder** | WP36 | WP49 |
| **E. Sesi agen** | WP19 | WP41 |

WP42 juga sudah siap, tetapi menunggu giliran di jalurnya. Kalau agennya kurang dari lima, urutannya: WP51, WP45, WP19, WP36, WP37.

## Laporanmu dan paketnya

| Yang kamu laporkan | Ditangani di | Status |
| --- | --- | --- |
| Status indeks hilang setelah pindah halaman | WP50 | ✅ Masuk `dev` |
| Peta tidak bisa di-zoom dengan cubitan trackpad | WP51, bagian 4 | ⚪ |
| Folder besar tidak bisa diindeks | WP36 | ⚪ |
| Menyambungkan AI lokal terlalu ribet | WP37 | 🟢 Siap |
| Tidak ada panduan menyambungkan | WP38 | ⚪ |
| Tidak mau pasang Tailscale, bentrok dengan WARP | WP39, WP40 | ✅ Versi 1.0.1. Tailscale tidak perlu dipasang; WARP masih bisa memblokir, sekarang ada peringatannya |
| Pencarian Archive kurang rinci | WP41 | ⚪ |
| Arsip, Constellation, dan Memori sebenarnya satu hal | WP51 | ⚪ |
| Ukuran wadah tiap halaman berbeda-beda, kurang rapi | WP51, bagian 1 | ✅ Selesai, sudah di `dev` |
| Padding dan margin tiap komponen belum punya aturan | WP51, bagian 2 | 🔵 Dikerjakan |
| Nama Constellation dan warna tidak bisa diganti | WP42 | 🟢 Siap |

## Sudah selesai

| Paket | Isi | Dirilis di | PR |
| --- | --- | --- | --- |
| WP11 | Judul chat ChatGPT tidak salah lagi | versi 1.0.1 | [327](https://github.com/abadikaapp/abadika/pull/327) |
| WP12 | Buka folder ekstensi dari Connections | versi 1.0.1 | [324](https://github.com/abadikaapp/abadika/pull/324) |
| WP13 | Akses AI lokal menyala lagi setelah buka kunci, waktu kunci bisa diatur | versi 1.0.1 | [334](https://github.com/abadikaapp/abadika/pull/334) |
| WP14 | Jumlah tautan mengabaikan chat yang dilupakan | versi 1.0.0 | [310](https://github.com/abadikaapp/abadika/pull/310) |
| WP15 | Kemajuan impor terlihat | versi 1.0.1 | [325](https://github.com/abadikaapp/abadika/pull/325) |
| WP16 | Peta Constellation bisa di-zoom | versi 1.0.1 | [331](https://github.com/abadikaapp/abadika/pull/331) |
| WP24 | Pemeriksaan kecepatan sebelum rilis | versi 1.0.1 | [330](https://github.com/abadikaapp/abadika/pull/330) |
| WP25 | Satu model ancaman keamanan | versi 1.0.1 | [326](https://github.com/abadikaapp/abadika/pull/326) |
| WP31 | Pekerjaan latar belakang untuk indeks pencarian | versi 1.0.1 | [329](https://github.com/abadikaapp/abadika/pull/329) |
| WP39 | Cara akses web tanpa memasang Tailscale sudah dipilih | versi 1.0.1 | [333](https://github.com/abadikaapp/abadika/pull/333) |
| WP40 | Akses web bawaan, cukup masuk ke akun Tailscale | versi 1.0.1 | [337](https://github.com/abadikaapp/abadika/pull/337) |
| WP43 | Semua chat jadi titik di peta yang bergerak. Masih harus diukur di aplikasi jadi: waktu muncul, memori, berhenti saat jendela ditutup | belum dirilis | [339](https://github.com/abadikaapp/abadika/pull/339) |
| WP44 | Topik punya gravitasi, keputusan lama jadi bintang mati, garis punya arti. Sudah kamu coba dengan arsip asli | belum dirilis | [342](https://github.com/abadikaapp/abadika/pull/342) |
| WP50 | Status indeks, backup, dan impor tetap ada setelah pindah halaman. Belum dicoba di aplikasi jadi | belum dirilis | [346](https://github.com/abadikaapp/abadika/pull/346), [347](https://github.com/abadikaapp/abadika/pull/347), [348](https://github.com/abadikaapp/abadika/pull/348) |
| WP17 | Ditutup: isinya dilebur ke WP44 dan WP48 | | |

Ikut di 1.0.1, tetapi paketnya belum selesai: alat tes WP21 ([328](https://github.com/abadikaapp/abadika/pull/328)) dan rancangan WP19 ([335](https://github.com/abadikaapp/abadika/pull/335)).

Akses web bawaan (WP40) sudah kamu tes dengan Claude. Yang belum tercatat dites: Gemini, akses dari HP, versi yang dipasang lewat
installer, serta keadaan setelah PC tidur atau dinyalakan ulang.

## Dokumen rencana

- [Rencana utama](implementation-plan/2026-12-31-work-packages-wp11-wp35.md): semua paket, urutan, dan aturan kerja.
- [Rincian ketat paket baru](implementation-plan/2027-01-01-briefs-living-constellation.md): cakupan dan syarat lulus.
- [Rancangan Constellation hidup](implementation-plan/2027-01-01-living-constellation-design.md): alasan di balik rancangannya.
- [Acuan tampilan](ui/evidence/living-constellation/README.md): purwarupa dan 12 gambar.

---

*Untuk agen: halaman ini ringkasan untuk owner. Status resmi tetap di Notion, cakupan dan urutan tetap di rencana utama.
Siapa pun yang mengubah status di Notion atau urutan di rencana memperbarui halaman ini juga: baris paketnya, tabel angka, dan
tanggalnya. Hanya perencana atau peninjau yang mengeditnya, langsung setelah penggabungan, bukan dari cabang paket.*
