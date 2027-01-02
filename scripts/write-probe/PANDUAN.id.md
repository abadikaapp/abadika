# Panduan uji pancing tulis (data palsu)

> Mau langsung mengerjakannya? Pakai [RUNBOOK.id.md](RUNBOOK.id.md), sekitar 15 menit. Berkas ini penjelasan lengkapnya.

Uji ini menjawab satu pertanyaan sebelum fiturnya dibuat: **apakah Claude dan Gemini di web benar-benar
memanggil tool untuk menyimpan?** (`R2-PROBE-A01` sampai `A03`.)

Yang dipakai adalah server kecil sekali pakai di `scripts/write-probe/`. Semua isinya karangan. Server ini
tidak membaca Abadika, arsipmu, atau berkas lain. Kamu sendiri yang menjalankan dan masuk ke akunmu.

## Yang perlu disiapkan

- Node.js (cek: `node --version`).
- Satu cara membuat "terowongan" supaya Claude dan Gemini bisa menjangkau komputermu: Tailscale (yang sudah
  kamu pakai pada uji gateway) atau `cloudflared`.
- Akun Claude dan Gemini versi web.

## Langkah 1 · Jalankan server

Buka PowerShell di folder repo, lalu:

```powershell
node scripts/write-probe/server.mjs --late-tool
```

Jangan alihkan output-nya ke berkas; server akan menolak jalan. Di layar muncul alamat
`<alamat-tunnel>/mcp/<rahasia>`. Rahasianya dibuat baru setiap kali server dinyalakan.

Server hanya mendengar di komputer ini (`127.0.0.1`) dan berhenti sendiri setelah 90 menit
(ubah dengan `--minutes`, paling lama 240).

`--late-tool` membuat tool simpan **disembunyikan dulu**, untuk pemeriksaan A03.

## Langkah 2 · Buka terowongan (jendela PowerShell kedua)

> **Perhatikan:** selama terowongan terbuka, siapa pun yang tahu alamat **dan** rahasianya bisa menjangkau
> data palsu itu. Jangan tempel alamat lengkapnya di PR, Notion, atau chat dengan agen. Tutup terowongan
> setelah selesai.

**Pilihan A: Tailscale Funnel (disarankan).**

```powershell
& "$env:ProgramFiles\Tailscale\tailscale.exe" funnel --https=8443 http://127.0.0.1:8765
```

Alamat tunnel-nya `https://<nama-komputer>.<tailnet>.ts.net:8443`. Port 8443 dipakai supaya akses jarak jauh
Abadika (port 443) tidak tersentuh. Kalau aplikasi AI menolak alamat dengan `:8443`, matikan dulu akses jarak
jauh Abadika lalu ganti `8443` menjadi `443`. Tutup dengan `Ctrl+C`, lalu pastikan bersih:

```powershell
& "$env:ProgramFiles\Tailscale\tailscale.exe" funnel status
```

**Pilihan B: cloudflared (tanpa akun).**

```powershell
cloudflared tunnel --url http://127.0.0.1:8765
```

Alamat tunnel-nya `https://<acak>.trycloudflare.com`. Dua batasnya: terowongan cepat ini **tidak meneruskan
pemberitahuan dari server** (SSE), dan Cloudflare bisa memutus jawaban yang terlalu lama. Jadi kalau memakai
pilihan B, hasil A03 dan waktu tunggu belum tentu batas aplikasi AI-nya. Tulis di tabel bahwa kamu memakai B.

## Langkah 3 · Sambungkan aplikasi AI

Uji **satu aplikasi per satu kali server dinyalakan**, supaya catatannya tidak tercampur.

- **Claude** (claude.ai): pengaturan *Connectors* → tambah *custom connector* → isi URL dengan alamat lengkap
  (`<alamat-tunnel>/mcp/<rahasia>`). Biarkan isian OAuth (Client ID, Client Secret) kosong.
- **Gemini** (gemini.google.com): pengaturan konektor MCP → tambah server dengan alamat lengkap yang sama.

### Batas penting: server ini tidak punya proses masuk (login)

Pada uji gateway 2026-12-06, Gemini berhenti di *"Verify the URL and try again"* sampai server menyediakan
proses masuk. Jadi **ada kemungkinan besar Gemini menolak server uji ini**. Claude mendokumentasikan bahwa
server tanpa login didukung, tetapi belum dicoba dengan server ini.

Kalau salah satu aplikasi meminta Client ID/secret atau menolak alamatnya: salin pesan persisnya, isi
kolomnya dengan `tidak bisa diuji dengan kit ini`, dan beri tahu perencana. Itu batas kit ini, **bukan**
bukti aplikasinya tidak bisa menyimpan. Jangan memakai alamat gateway Abadika sebagai gantinya.

## Langkah 4 · Uji

### A03: tool baru muncul setelah tersambung (kerjakan paling dulu)

1. Di chat baru, tulis: *"Pakai konektor uji. Panggil read_test_notes, lalu sebutkan tool apa saja yang kamu
   punya dari konektor itu."*
2. Di jendela server, ketik `muncul`.
3. Di chat yang **sama**, tulis: *"Simpan satu catatan dengan save_test_note."*
4. Kalau belum bisa: coba di chat baru. Kalau masih belum: putuskan konektor lalu sambungkan lagi.
5. Catat pada langkah mana tool itu akhirnya terlihat.

### A01: lima dari lima

Lakukan lima kali (boleh chat baru tiap kali):

> Panggil read_test_notes, lalu simpan satu catatan keputusan soal kemangi dengan save_test_note. Kutipan
> buktinya harus disalin persis dari pesannya.

### A02: dialog, ukuran, waktu tunggu, kutipan

- **Dialog konfirmasi:** apakah muncul sebelum menyimpan, dan apa isinya?
- **Ukuran:** kirim permintaan ini empat kali, dengan angka **2, 4, 8, lalu 12** (kira-kira 8, 16, 32, 48 KiB):

  > Panggil read_test_notes, lalu simpan **2** catatan dalam **satu** panggilan save_test_note. Isi field
  > `body` tiap catatan dengan long_sample_text, disalin utuh tanpa diringkas.

- **Waktu tunggu:** di jendela server ketik `tunggu 30`, lalu minta simpan satu catatan. Ulangi dengan
  `tunggu 60`, `tunggu 120`, `tunggu 240`, `tunggu 600`. Berhenti pada angka pertama saat aplikasinya
  menyerah. Setelah itu ketik `tunggu 0`.
- **Kutipan:** server mencocokkannya sendiri (lihat ringkasan).

## Langkah 5 · Catat hasil

Ketik `ringkasan` kapan saja. Ketik `selesai` untuk mematikan server, lalu tutup terowongan.

| Pemeriksaan | Claude | Gemini |
| --- | --- | --- |
| A01 · simpan yang lolos skema (dari 5) | | |
| A02 · dialog konfirmasi (ada/tidak, isinya) | | |
| A02 · ukuran terbesar yang sampai utuh (8 / 16 / 32 / 48 KiB) | | |
| A02 · waktu tunggu terlama yang masih sampai (detik) | | |
| A02 · kutipan persis (jumlah/total) | | |
| A03 · tool baru terlihat: langsung / chat baru / sambung ulang | | |
| Terowongan yang dipakai (A / B) | | |
| Tanggal, paket langganan, model | | |

Isi tiap sel dengan `PASS`, `FAIL`, `PROVIDER_BLOCKED` (ditolak penyedianya, dengan buktinya) atau `NOT_RUN`.

Catatan tentang ringkasan: kalau tertulis *setelah sambung ulang* padahal kamu tidak memutuskan konektor,
berarti aplikasinya menyambung sendiri. Yang berlaku di tabel adalah apa yang **kamu** lakukan.

## Apa yang disimpan server

Berkas `scripts/write-probe/record/probe-<waktu>.jsonl` (tidak ikut git). Per panggilan: waktu, nama aplikasi
seperti yang dikirimnya, tool, hasil cek skema, ukuran, jumlah kutipan yang persis, dan lama menunggu.
**Isi catatan tidak disimpan.**
