import type {
  ConstellationGraph,
  CuratedKind,
  CuratedRel,
  GraphEdge,
  GraphNode,
} from "../../src/ui2/constellation/types.js";

const KINDS: readonly CuratedKind[] = [
  "decision",
  "fact",
  "concept",
  "question",
  "task",
  "entity",
  "event",
  "artifact",
];

const RELS: readonly CuratedRel[] = [
  "about",
  "depends_on",
  "supports",
  "related_to",
  "part_of",
  "mentions",
  "supersedes",
];

interface TopicDomain {
  slug: string;
  name: string;
  isProject: boolean;
  count: number;
  /** Sizes of linked components inside this topic (tree-like); remainder are loose notes. */
  components: readonly number[];
  /** Small number of extra tree chords to give realistic tree-like cycles. */
  chords: number;
  leadPhrases: readonly string[];
  subjects: readonly string[];
  qualifiers: readonly string[];
}

const REALISTIC_DOMAINS: readonly TopicDomain[] = [
  {
    slug: "sibambo",
    name: "Sibambo",
    isProject: true,
    count: 170,
    // 150 linked (~88%, almost all linked): 70-note tree with 24-link hub, 24-note tree, 14-note star, smaller groups & pairs
    components: [70, 24, 14, 9, 6, 5, 4, 3, 3, 2, 2, 2, 2, 2, 2],
    chords: 4,
    leadPhrases: [
      "Keputusan",
      "Rencana",
      "Spesifikasi",
      "Estimasi",
      "Catatan",
      "Skema",
      "Evaluasi",
      "Aturan",
      "Port",
      "Verify",
      "Benchmark",
      "Review",
      "Draft",
      "Compare",
    ],
    subjects: [
      "daftar material kayu",
      "rangka baja ringan",
      "hitung volume beton",
      "kalkulator atap pelana",
      "ekspor RAB proyek",
      "tabel harga satuan",
      "struktur pondasi batu kali",
      "plugin Ruby lama",
      "mesin BOM Rust",
      "dimensi kuda-kuda",
      "potongan balok lantai",
      "jadwal pemesanan semen",
      "standar toleransi ukur",
      "format lembar kerja",
      "timber takeoff module",
      "roof truss geometry",
    ],
    qualifiers: [
      "tahap satu",
      "untuk rumah dua lantai",
      "di Windows",
      "versi lapangan",
      "setelah uji coba",
      "sebelum rilis",
      "tanpa skrip eksternal",
      "lintas proyek",
      "dengan satuan metrik",
      "untuk mandor",
      "pada gambar kerja",
      "harian",
    ],
  },
  {
    slug: "abadika-core",
    name: "Abadika Core",
    isProject: true,
    count: 155,
    // 102 linked (~66%): 28-note star/tree, 16-note star, 10-note tree, smaller groups & pairs
    components: [28, 16, 10, 7, 5, 4, 4, 3, 3, 3, 3, 2, 2, 2, 2, 2, 2, 2, 2],
    chords: 3,
    leadPhrases: [
      "Keep",
      "Require",
      "Design",
      "Verify",
      "Fence",
      "Store",
      "Audit",
      "Check",
      "Keputusan",
      "Jaga",
      "Batasi",
      "Pisahkan",
    ],
    subjects: [
      "immutable raw archive snapshots",
      "vault passphrase key wrapping",
      "strict unlock epoch lease",
      "read-only MCP grant boundary",
      "redaction tombstone propagation",
      "approved folder permission root",
      "deterministic SQLite projection",
      "resumable search index rebuild",
      "extension host message framing",
      "encrypted backup verification",
      "local recovery key ceremony",
      "curated evidence span hashes",
      "penghapusan sumber privat",
      "isolasi ruang baca lokal",
    ],
    qualifiers: [
      "on lock",
      "at startup",
      "before publication",
      "under strict vault mode",
      "without network access",
      "across restart",
      "for desktop commands",
      "during migration",
      "in read queries",
      "per client credential",
      "pada arsip lokal",
    ],
  },
  {
    slug: "desain-ui",
    name: "Desain Antarmuka",
    isProject: true,
    count: 145,
    // 73 linked (~50%): 18-note star, 11-note tree, medium groups & pairs
    components: [18, 11, 7, 5, 4, 3, 3, 3, 3, 2, 2, 2, 2, 2, 2, 2, 2],
    chords: 2,
    leadPhrases: [
      "Pedoman",
      "Aturan",
      "Catatan",
      "Pilihan",
      "Prinsip",
      "Tata letak",
      "Contrast",
      "Keep",
      "Refine",
      "Simplify",
    ],
    subjects: [
      "palet warna nila dan gading",
      "skala tipografi enam tingkat",
      "bilah sisi tujuh tujuan",
      "panel detail samping",
      "tombol konfirmasi sebaris",
      "mode gelap malam hari",
      "navigasi papan ketik penuh",
      "label peta tanpa tumpang tindih",
      "tampilan daftar berhalaman",
      "bahasa Indonesia dan Inggris",
      "ikon garis tipis",
      "keadaan kosong yang jujur",
      "banner peringatan satu baris",
    ],
    qualifiers: [
      "untuk layar lebar",
      "pada jendela sempit",
      "tanpa warna mentah",
      "dengan gerak minimal",
      "di DPI 150 persen",
      "tanpa istilah teknis",
      "sebagai pola baku",
      "pada tema terang",
      "saat fokus aktif",
      "agar tetap tenang",
    ],
  },
  {
    slug: "anggaran",
    name: "Anggaran Keluarga",
    isProject: false,
    count: 135,
    // 54 linked (~40%): 12-note star, small trees & pairs
    components: [12, 7, 5, 4, 3, 3, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2],
    chords: 0,
    leadPhrases: [
      "Batas",
      "Rencana",
      "Ringkasan",
      "Evaluasi",
      "Catatan",
      "Target",
      "Perbandingan",
      "Daftar",
    ],
    subjects: [
      "dana darurat keluarga",
      "tagihan listrik bulanan",
      "alokasi belanja dapur",
      "tabungan pendidikan anak",
      "biaya perawatan rumah",
      "asuransi kesehatan tahunan",
      "cicilan perbaikan atap",
      "langganan perangkat lunak",
      "pajak kendaraan bermotor",
      "kas cadangan perjalanan",
      "iuran lingkungan komplek",
      "pembelian peralatan kerja",
    ],
    qualifiers: [
      "kuartal pertama",
      "tahun berjalan",
      "setiap awal bulan",
      "setelah penyesuaian",
      "untuk enam bulan",
      "dari rekening utama",
      "sebelum akhir tahun",
      "dengan margin aman",
      "tanpa utang kartu",
      "berdasarkan mutasi",
    ],
  },
  {
    slug: "kebun-rumah",
    name: "Kebun Rumah",
    isProject: false,
    count: 125,
    // 36 linked (~29%): small trees & pairs
    components: [6, 4, 4, 3, 3, 2, 2, 2, 2, 2, 2, 2, 2],
    chords: 0,
    leadPhrases: [
      "Jadwal",
      "Catatan",
      "Percobaan",
      "Media",
      "Pengamatan",
      "Tips",
      "Rencana",
    ],
    subjects: [
      "tanaman tomat halaman selatan",
      "tumpukan kompos daun kering",
      "campuran sekam bakar dan tanah",
      "penyiraman pagi bedengan sayur",
      "bibit cabai rawit merah",
      "naungan paranet musim kemarau",
      "pupuk cair limbah dapur",
      "pot terakota tanaman rempah",
      "pengendalian kutu daun alami",
      "rotasi tanam kangkung dan bayam",
      "saluran drainase hujan deras",
      "panen kemangi dan daun bawang",
    ],
    qualifiers: [
      "musim hujan",
      "awal kemarau",
      "tiap dua minggu",
      "di pot tinggi",
      "setelah pemangkasan",
      "dekat pagar timur",
      "tanpa pestisida",
      "saat bibit berumur sebulan",
      "untuk hasil stabil",
      "di teras belakang",
    ],
  },
  {
    slug: "energi-surya",
    name: "Energi Surya",
    isProject: false,
    count: 115,
    // 32 linked (~28%): 11-note star + small groups & pairs
    components: [11, 4, 3, 2, 2, 2, 2, 2, 2, 2],
    chords: 0,
    leadPhrases: [
      "Perhitungan",
      "Penawaran",
      "Spesifikasi",
      "Pertanyaan",
      "Catatan",
      "Pilihan",
      "Simulasi",
    ],
    subjects: [
      "panel surya atap barat",
      "kapasitas inverter hibrida",
      "baterai cadangan litium",
      "sudut kemiringan rangka panel",
      "jalur kabel proteksi petir",
      "meteran ekspor impor listrik",
      "beban puncak pendingin ruangan",
      "perkiraan balik modal investasi",
      "garansi kinerja panel sepuluh tahun",
      "pembersihan debu permukaan kaca",
      "pemutus arus searah panel",
    ],
    qualifiers: [
      "untuk daya 3300 VA",
      "saat cuaca mendung",
      "di atap genteng beton",
      "dari vendor lokal",
      "dengan sistem cadangan",
      "pada siang hari",
      "untuk pemakaian malam",
      "setelah survei lokasi",
      "tanpa perubahan kuda-kuda",
      "tahap pemasangan awal",
    ],
  },
  {
    slug: "arsip-kerja",
    name: "Arsip Kerja",
    isProject: false,
    count: 105,
    // 20 linked (~19%): small groups & pairs
    components: [4, 3, 3, 2, 2, 2, 2, 2],
    chords: 0,
    leadPhrases: [
      "Ringkasan",
      "Notula",
      "Keputusan",
      "Tindak lanjut",
      "Referensi",
      "Panduan",
      "Catatan",
    ],
    subjects: [
      "rapat tinjauan rilis bulanan",
      "struktur folder proyek aktif",
      "format dokumen serah terima",
      "daftar periksa kualitas kode",
      "prosedur cadangan arsip tahunan",
      "standar penamaan berkas gambar",
      "evaluasi alat bantu tim kecil",
      "jadwal pemeliharaan server lokal",
      "catatan wawancara pengguna awal",
      "kebijakan retensi lampiran besar",
    ],
    qualifiers: [
      "untuk arsip jangka panjang",
      "setelah revisi kedua",
      "tanpa duplikasi berkas",
      "sebagai rujukan cepat",
      "pada akhir kuartal",
      "untuk tim inti",
      "sebelum migrasi folder",
      "berdasarkan audit internal",
      "versi ringkas",
      "dengan indeks lengkap",
    ],
  },
  {
    slug: "catatan-baca",
    name: "Catatan Bacaan",
    isProject: false,
    count: 95,
    // 8 linked (~8%, almost all loose notes): 4 pairs
    components: [2, 2, 2, 2],
    chords: 0,
    leadPhrases: [
      "Intisari",
      "Kutipan",
      "Gagasan",
      "Catatan",
      "Refleksi",
      "Ringkasan",
    ],
    subjects: [
      "arsitektur perangkat lunak tahan lama",
      "desain antarmuka yang tenang",
      "sejarah sistem katalog perpustakaan",
      "prinsip penyimpanan lokal utama",
      "metode menulis catatan atomik",
      "komposisi tipografi buku cetak",
      "ekonomi perhatian pekerja pengetahuan",
      "struktur jaringan sosial kecil",
      "rekayasa keandalan sistem berkas",
      "cara merawat alat kerja digital",
    ],
    qualifiers: [
      "bab pembuka",
      "dari esai pilihan",
      "untuk dibaca ulang",
      "tentang kesederhanaan",
      "dari buku desain",
      "pada catatan pinggir",
      "sebagai pembanding",
      "dari makalah lama",
      "tentang ketahanan data",
      "untuk kerangka pikir",
    ],
  },
  {
    slug: "perjalanan",
    name: "Rencana Perjalanan",
    isProject: false,
    count: 90,
    // 10 linked (~11%): small trees & pairs
    components: [3, 3, 2, 2],
    chords: 0,
    leadPhrases: [
      "Rute",
      "Daftar",
      "Pilihan",
      "Catatan",
      "Jadwal",
      "Rekomendasi",
    ],
    subjects: [
      "kereta pagi lintas Jawa",
      "penginapan tenang dekat stasiun",
      "perlengkapan tas kabin ringkas",
      "kedai kopi sekitar kota tua",
      "waktu tempuh jalur selatan",
      "museum arsitektur tradisional",
      "anggaran makan selama lima hari",
      "cadangan baterai dan pengisi daya",
      "peta luring jalur pejalan kaki",
      "daftar oleh-oleh keluarga",
    ],
    qualifiers: [
      "akhir pekan panjang",
      "musim liburan sekolah",
      "berangkat pagi",
      "untuk dua orang",
      "tanpa bagasi besar",
      "hari pertama",
      "hari kedua",
      "jalur pulang",
      "opsi cadangan hujan",
      "dekat pusat kota",
    ],
  },
  {
    slug: "kesehatan",
    name: "Kesehatan Harian",
    isProject: false,
    count: 65,
    // 4 linked (~6%, almost all loose notes): 2 pairs
    components: [2, 2],
    chords: 0,
    leadPhrases: [
      "Kebiasaan",
      "Catatan",
      "Target",
      "Jadwal",
      "Pengamatan",
      "Evaluasi",
    ],
    subjects: [
      "jalan pagi tiga puluh menit",
      "jam tidur teratur sebelum tengah malam",
      "peregangan punggung setelah duduk lama",
      "asupan air putih sepanjang hari",
      "menu sarapan rendah gula",
      "latihan kekuatan ringan di rumah",
      "jeda mata setiap empat puluh menit",
      "pemeriksaan kesehatan tahunan",
    ],
    qualifiers: [
      "hari kerja",
      "akhir pekan",
      "bulan ini",
      "setelah makan malam",
      "sebelum mulai kerja",
      "dengan pencahayaan hangat",
      "tanpa gawai di kamar",
      "secara bertahap",
      "selama dua pekan",
    ],
  },
];

function uniqueTitle(domain: TopicDomain, index: number): string {
  const leads = domain.leadPhrases;
  const subjects = domain.subjects;
  const quals = domain.qualifiers;
  const lead = leads[index % leads.length];
  const subject = subjects[Math.floor(index / leads.length) % subjects.length];
  const qual = quals[Math.floor(index / (leads.length * subjects.length)) % quals.length];
  // Vary length naturally across notes while guaranteeing uniqueness (no "#12" suffixes).
  const cycle = Math.floor(index / (leads.length * subjects.length * quals.length));
  if (cycle === 0) return `${lead} ${subject} ${qual}`;
  return `${lead} ${subject} (${qual}, bagian ${cycle + 1})`;
}

/**
 * Build the realistic synthetic Constellation graph specified in WP16 visual round 1:
 * - 10 topics from 170 down to 65 notes (1,200 notes total)
 * - 390 links, 0 cross-topic links
 * - ~60% unlinked notes, ~107 separate linked groups (half pairs, largest 70 notes)
 * - Tree-like structure with hubs of 10 to 26 links
 * - Varied, believable titles without "#12" suffixes.
 */
export function buildRealisticConstellationFixture(options: {
  nodesTruncated?: boolean;
  edgesTruncated?: boolean;
} = {}): ConstellationGraph {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const degreeByKey = new Map<string, number>();

  for (let dIdx = 0; dIdx < REALISTIC_DOMAINS.length; dIdx += 1) {
    const domain = REALISTIC_DOMAINS[dIdx];
    const topicKeys: string[] = [];

    for (let i = 0; i < domain.count; i += 1) {
      const kind = KINDS[(i + dIdx * 3) % KINDS.length];
      const key = `${domain.slug}/${kind}/note-${String(i).padStart(4, "0")}`;
      const title = uniqueTitle(domain, i);
      const status = i > 0 && i % 23 === 0 ? "superseded" : "active";
      topicKeys.push(key);
      nodes.push({
        key,
        topic_slug: domain.slug,
        topic_name: domain.name,
        kind,
        title,
        summary: `Curated note covering ${title.toLowerCase()}.`,
        status,
        degree: 0,
      });
    }

    // Wire tree-like linked components inside this topic.
    let cursor = 0;
    const seenEdge = new Set<string>();
    const addEdge = (fromIdx: number, toIdx: number, relSeed: number): boolean => {
      if (fromIdx === toIdx) return false;
      const from = topicKeys[fromIdx];
      const to = topicKeys[toIdx];
      const rel = RELS[relSeed % RELS.length];
      const sig = `${from}|${rel}|${to}`;
      const revSig = `${to}|${rel}|${from}`;
      if (seenEdge.has(sig) || seenEdge.has(revSig)) return false;
      seenEdge.add(sig);
      edges.push({ from_key: from, rel, to_key: to });
      degreeByKey.set(from, (degreeByKey.get(from) ?? 0) + 1);
      degreeByKey.set(to, (degreeByKey.get(to) ?? 0) + 1);
      return true;
    };

    let relCounter = dIdx * 17;
    const compRanges: Array<[number, number]> = [];
    for (const compSize of domain.components) {
      const start = cursor;
      const end = Math.min(domain.count, start + compSize);
      cursor = end;
      if (end - start < 2) continue;
      compRanges.push([start, end]);
      const sz = end - start;
      if (sz === 2) {
        addEdge(start, start + 1, relCounter++);
        continue;
      }
      if (sz <= 6) {
        // Small star / short chain.
        const hubCount = Math.min(sz - 1, 3);
        for (let k = 1; k <= hubCount; k += 1) {
          addEdge(start, start + k, relCounter++);
        }
        for (let k = hubCount + 1; k < sz; k += 1) {
          addEdge(start + 1 + ((k - hubCount - 1) % hubCount), start + k, relCounter++);
        }
        continue;
      }
      // Larger tree-like component with a prominent hub (10..24 direct links) and sub-hubs.
      const primaryHubLeaves = Math.min(sz - 1, Math.min(24, Math.max(10, Math.round(sz * 0.34))));
      for (let k = 1; k <= primaryHubLeaves; k += 1) {
        addEdge(start, start + k, relCounter++);
      }
      // Attach remaining nodes to 2-3 sub-hubs (creating organic branching depth 2-3).
      const subHubCount = Math.min(primaryHubLeaves, sz >= 40 ? 4 : 2);
      for (let k = primaryHubLeaves + 1; k < sz; k += 1) {
        const subIdx = (k - primaryHubLeaves - 1) % subHubCount;
        const parent = k % 5 === 0 && k > primaryHubLeaves + subHubCount
          ? start + primaryHubLeaves + 1 + ((k - primaryHubLeaves) % Math.max(1, k - primaryHubLeaves - 1))
          : start + 1 + subIdx;
        addEdge(parent, start + k, relCounter++);
      }
    }

    // Add a tiny number of intra-component chords for realistic tree-like topology.
    let chordsAdded = 0;
    for (const [start, end] of compRanges) {
      const sz = end - start;
      if (sz < 8 || chordsAdded >= domain.chords) continue;
      for (let k = 2; k + 3 < sz && chordsAdded < domain.chords; k += 5) {
        if (addEdge(start + k, start + k + 3, relCounter++)) {
          chordsAdded += 1;
        }
      }
    }
  }

  for (const node of nodes) {
    node.degree = degreeByKey.get(node.key) ?? 0;
  }

  const topics = REALISTIC_DOMAINS.map((domain) => ({
    slug: domain.slug,
    name: domain.name,
    is_project: domain.isProject,
    node_count: nodes.filter((n) => n.topic_slug === domain.slug && n.status === "active").length,
  }));

  const nodesTruncated = Boolean(options.nodesTruncated);
  const edgesTruncated = Boolean(options.edgesTruncated);

  return {
    topics,
    topics_truncated: false,
    topic_order: REALISTIC_DOMAINS.map((d) => d.slug),
    nodes,
    edges,
    nodes_truncated: nodesTruncated,
    edges_truncated: edgesTruncated,
    truncated: nodesTruncated || edgesTruncated,
    store_empty: false,
  };
}

/** Uneven synthetic dataset: 1 topic of 1,000 notes + 20 topics of 10 notes. */
export function buildUnevenConstellationFixture(): ConstellationGraph {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const degreeByKey = new Map<string, number>();

  const specs = [
    { slug: "arsitektur-utama", name: "Arsitektur Utama", count: 1000, isProject: true },
    ...Array.from({ length: 20 }, (_, i) => ({
      slug: `topik-kecil-${String(i + 1).padStart(2, "0")}`,
      name: `Topik Kecil ${i + 1}`,
      count: 10,
      isProject: false,
    })),
  ];

  const base = REALISTIC_DOMAINS[0];
  for (let sIdx = 0; sIdx < specs.length; sIdx += 1) {
    const spec = specs[sIdx];
    const keys: string[] = [];
    for (let i = 0; i < spec.count; i += 1) {
      const kind = KINDS[(i + sIdx) % KINDS.length];
      const key = `${spec.slug}/${kind}/item-${String(i).padStart(4, "0")}`;
      keys.push(key);
      nodes.push({
        key,
        topic_slug: spec.slug,
        topic_name: spec.name,
        kind,
        title: `${uniqueTitle(base, i + sIdx * 11)}`,
        summary: `Synthetic note in ${spec.name}.`,
        status: i > 0 && i % 25 === 0 ? "superseded" : "active",
        degree: 0,
      });
    }
    // Tree-like intra-topic links (~32% of notes linked).
    const linked = Math.floor(spec.count * 0.32);
    let cursor = 0;
    while (cursor + 1 < linked) {
      const groupSize = spec.count > 100 ? Math.min(20, linked - cursor) : Math.min(3, linked - cursor);
      for (let k = 1; k < groupSize; k += 1) {
        const from = keys[cursor];
        const to = keys[cursor + k];
        edges.push({ from_key: from, rel: RELS[(cursor + k) % RELS.length], to_key: to });
        degreeByKey.set(from, (degreeByKey.get(from) ?? 0) + 1);
        degreeByKey.set(to, (degreeByKey.get(to) ?? 0) + 1);
      }
      cursor += groupSize;
    }
  }
  for (const node of nodes) node.degree = degreeByKey.get(node.key) ?? 0;
  return {
    topics: specs.map((s) => ({
      slug: s.slug,
      name: s.name,
      is_project: s.isProject,
      node_count: nodes.filter((n) => n.topic_slug === s.slug && n.status === "active").length,
    })),
    topics_truncated: false,
    topic_order: specs.map((s) => s.slug),
    nodes,
    edges,
    nodes_truncated: false,
    edges_truncated: false,
    truncated: false,
    store_empty: false,
  };
}

/** Stress dataset: 5,000 notes and 10,000 links across 10 topics. */
export function buildStress5kConstellationFixture(): ConstellationGraph {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const degreeByKey = new Map<string, number>();
  const specs = Array.from({ length: 10 }, (_, i) => ({
    slug: `cluster-${String(i + 1).padStart(2, "0")}`,
    name: `Cluster ${i + 1}`,
    count: 500,
    isProject: i < 3,
  }));
  const base = REALISTIC_DOMAINS[1];
  for (let sIdx = 0; sIdx < specs.length; sIdx += 1) {
    const spec = specs[sIdx];
    const keys: string[] = [];
    for (let i = 0; i < spec.count; i += 1) {
      const kind = KINDS[(i + sIdx) % KINDS.length];
      const key = `${spec.slug}/${kind}/item-${String(i).padStart(4, "0")}`;
      keys.push(key);
      nodes.push({
        key,
        topic_slug: spec.slug,
        topic_name: spec.name,
        kind,
        title: uniqueTitle(base, i + sIdx * 7),
        summary: `Stress note in ${spec.name}.`,
        status: i > 0 && i % 29 === 0 ? "superseded" : "active",
        degree: 0,
      });
    }
    // 1,000 intra-topic links per 500-note cluster = 10,000 links total.
    for (let i = 0; i < spec.count; i += 1) {
      const from = keys[i];
      const to1 = keys[(i + 1) % spec.count];
      const to2 = keys[(i + 3) % spec.count];
      edges.push({ from_key: from, rel: "related_to", to_key: to1 });
      edges.push({ from_key: from, rel: "supports", to_key: to2 });
      degreeByKey.set(from, (degreeByKey.get(from) ?? 0) + 2);
      degreeByKey.set(to1, (degreeByKey.get(to1) ?? 0) + 1);
      degreeByKey.set(to2, (degreeByKey.get(to2) ?? 0) + 1);
    }
  }
  for (const node of nodes) node.degree = degreeByKey.get(node.key) ?? 0;
  return {
    topics: specs.map((s) => ({
      slug: s.slug,
      name: s.name,
      is_project: s.isProject,
      node_count: nodes.filter((n) => n.topic_slug === s.slug && n.status === "active").length,
    })),
    topics_truncated: false,
    topic_order: specs.map((s) => s.slug),
    nodes,
    edges,
    nodes_truncated: false,
    edges_truncated: false,
    truncated: false,
    store_empty: false,
  };
}
