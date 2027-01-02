//! WP45 evaluation harness: synthetic corpus, 40 questions (EN/ID, curated/raw,
//! including superseded decisions), and 30 follow-ups (15 curated, 15 never
//! curated). All data is invented.
//!
//! Token counter: `ceil(utf8_bytes / 4)` (matches `abadika_index::ContextBudget`)
//! measured over the full MCP `content[0].text` returned to the caller, so the
//! `_mp_boundary` envelope overhead is included honestly.
//!
//! Deterministic scoring rules:
//! 1. Question correctness: ASCII case-insensitive match of at least one
//!    `expected_any` substring in the concatenated MCP text replies for that
//!    question. For `curated_superseded` questions, the new value must appear
//!    AND if the old value appears it must be accompanied by a superseded /
//!    replaced marker (`"supersed"` or `"replac"` or `"diganti"` or
//!    `"menggantikan"` or `"old"`).
//! 2. Follow-up hit rate: the expected chat's `source_id` OR exact `title`
//!    appears in the concatenated MCP text replies for that follow-up.
//! 3. Token savings (target >= 70%): `(baseline_tokens - wp45_tokens) / baseline_tokens`.
//!
//! This baseline test runs BEFORE any WP45 feature code, recording today's
//! tools (`curated_topics`, `topic_index`, `curated_node`, `memory_search`,
//! `memory_fetch`).
use abadika_archive::{ArchiveStore, Capture, Message};
use abadika_index::{conversation_source_id, IndexStore};
use abadika_integration::{
    build_curation_plan, extract_char_span, ingest_curation_submissions,
    mcp::{self, Tier},
    sha256_span_digest, ClientAuthority, CurationIngestRequest, CurationPlanRequest,
    CurationSubmission, IntegrationCore, IssuedClient,
};
use abadika_security::SecurityGate;
use abadika_state::{
    AssertionSource, ClientCapability, CnfRecord, CuratedNodeKind, CurationProfile, EvidenceSpan,
    NewTopic, NewTopicMembership, StateStore, TopicMemberKind, TopicMemberRole,
};
use serde::Serialize;
use serde_json::{json, Value};

fn est_tokens(text: &str) -> usize {
    text.len().div_ceil(4)
}

fn span_for(source_id: &str, text: &str, needle: &str) -> EvidenceSpan {
    let start_byte = text
        .find(needle)
        .unwrap_or_else(|| panic!("needle {needle:?} missing in {text:?}"));
    let end_byte = start_byte + needle.len();
    let start = text[..start_byte].chars().count() as i64;
    let end = text[..end_byte].chars().count() as i64;
    let extracted = extract_char_span(text, start, end).unwrap();
    EvidenceSpan {
        src: source_id.to_owned(),
        msg: 0,
        span: [start, end],
        sha: sha256_span_digest(&extracted),
        quote: Some(extracted.to_owned()),
    }
}

fn upsert_rec(
    key: &str,
    kind: CuratedNodeKind,
    title: &str,
    summary: &str,
    ev: EvidenceSpan,
) -> String {
    serde_json::to_string(&CnfRecord::Upsert {
        key: key.to_owned(),
        kind,
        base_rev: 0,
        title: title.to_owned(),
        summary: summary.to_owned(),
        body: None,
        attrs: Default::default(),
        aliases: vec![],
        evidence: vec![ev],
        confidence: Some(0.95),
    })
    .unwrap()
}

fn supersede_rec(
    key: &str,
    kind: CuratedNodeKind,
    supersedes: &str,
    title: &str,
    summary: &str,
    ev: EvidenceSpan,
) -> String {
    serde_json::to_string(&CnfRecord::Supersede {
        key: key.to_owned(),
        kind,
        base_rev: 0,
        supersedes: supersedes.to_owned(),
        title: title.to_owned(),
        summary: summary.to_owned(),
        body: None,
        attrs: Default::default(),
        aliases: vec![],
        evidence: vec![ev],
        confidence: Some(0.95),
    })
    .unwrap()
}

struct ChatSpec {
    id: &'static str,
    provider: &'static str,
    title: &'static str,
    captured_at: &'static str,
    topic: Option<&'static str>,
    messages: &'static [(&'static str, &'static str)],
}

const CHATS: &[ChatSpec] = &[
    // --- Curated Topic 1: bakery ---
    ChatSpec {
        id: "10000000-0000-4000-8000-000000000001",
        provider: "claude",
        title: "Bakery Oven Choice",
        captured_at: "2026-12-01T09:00:00Z",
        topic: Some("bakery"),
        messages: &[
            ("user", "We are picking an oven for our small sourdough bakery. Should we use the single deck oven or convection oven?"),
            ("assistant", "A steam-injected deck oven gives better crust than convection for artisan boules."),
            ("user", "Okay let us start with a single deck oven Rofco B40 for the launch batch."),
        ],
    },
    ChatSpec {
        id: "10000000-0000-4000-8000-000000000002",
        provider: "chatgpt",
        title: "Bakery Oven Upgrade",
        captured_at: "2026-12-10T10:00:00Z",
        topic: Some("bakery"),
        messages: &[
            ("user", "Wholesale orders doubled. Instead of the Rofco B40 deck oven, we will buy the double deck oven Polin Stratos 2."),
            ("assistant", "Double deck Polin Stratos 2 doubles capacity and keeps independent steam chambers."),
            ("user", "Confirmed: switching oven decision to Polin Stratos 2 double deck."),
        ],
    },
    ChatSpec {
        id: "10000000-0000-4000-8000-000000000003",
        provider: "gemini",
        title: "Sourdough Hydration Target",
        captured_at: "2026-12-11T08:30:00Z",
        topic: Some("bakery"),
        messages: &[
            ("user", "Our house country loaf recipe locks in at 78 percent hydration with 20 percent whole wheat."),
            ("assistant", "At 78 percent hydration a 4-hour bulk ferment at 25C works well."),
            ("user", "Also keep cold retard at 4 degrees Celsius for 16 hours."),
        ],
    },
    ChatSpec {
        id: "10000000-0000-4000-8000-000000000004",
        provider: "claude",
        title: "Flour Supplier Mill",
        captured_at: "2026-12-12T11:00:00Z",
        topic: Some("bakery"),
        messages: &[
            ("user", "We signed with Heartland Stone Mill for organic bread flour delivered every Tuesday."),
            ("assistant", "Tuesday deliveries give you fresh flour before the weekend bake."),
            ("user", "Minimum order is 250 kilograms per delivery."),
        ],
    },
    ChatSpec {
        id: "10000000-0000-4000-8000-000000000005",
        provider: "chatgpt",
        title: "Bakery Opening Hours",
        captured_at: "2026-12-13T14:00:00Z",
        topic: Some("bakery"),
        messages: &[
            ("user", "Should we open on Mondays? I think Wednesday through Sunday 07:00 to 14:00 is more sustainable."),
            ("assistant", "That leaves Monday for maintenance and Tuesday for levain build and prep."),
            ("user", "Open question: should we offer afternoon rye focaccia slots after 15:00?"),
        ],
    },
    // --- Curated Topic 2: garden ---
    ChatSpec {
        id: "10000000-0000-4000-8000-000000000006",
        provider: "gemini",
        title: "Balcony Planter Layout",
        captured_at: "2026-12-02T07:00:00Z",
        topic: Some("garden"),
        messages: &[
            ("user", "Let us start with terracotta pots on the east rail for basil and thyme."),
            ("assistant", "Terracotta breathes well and dries quickly in morning sun."),
            ("user", "Task: buy a digital moisture meter before summer heat arrives."),
        ],
    },
    ChatSpec {
        id: "10000000-0000-4000-8000-000000000007",
        provider: "claude",
        title: "Planter Material Switch",
        captured_at: "2026-12-14T08:00:00Z",
        topic: Some("garden"),
        messages: &[
            ("user", "Terracotta dried out too fast during wind gusts. Switching balcony planters to self-watering cedar troughs."),
            ("assistant", "Self-watering cedar troughs hold moisture longer and reduce daily watering."),
            ("user", "Keep the moisture meter task active for the new cedar troughs too."),
        ],
    },
    ChatSpec {
        id: "10000000-0000-4000-8000-000000000008",
        provider: "chatgpt",
        title: "Compost Bin Setup",
        captured_at: "2026-12-15T16:00:00Z",
        topic: Some("garden"),
        messages: &[
            ("user", "We picked a 18-liter bokashi bucket under the kitchen sink for coffee grounds and herb trimmings."),
            ("assistant", "Bokashi stays odor-free when kept airtight and drained every two days."),
            ("user", "Will test if mint roots survive winter shade next to the trough."),
        ],
    },
    // --- Curated Topic 3: finance (Indonesian-heavy) ---
    ChatSpec {
        id: "10000000-0000-4000-8000-000000000009",
        provider: "claude",
        title: "Dana Darurat Keluarga",
        captured_at: "2026-12-03T19:00:00Z",
        topic: Some("finance"),
        messages: &[
            ("user", "Target awal dana darurat keluarga adalah 6 bulan pengeluaran di rekening tabungan biasa."),
            ("assistant", "Rekening terpisah memudahkan pencairan mendadak tanpa mengganggu kas bulanan."),
            ("user", "Setuju mulai dari 6 bulan dulu tahun ini."),
        ],
    },
    ChatSpec {
        id: "10000000-0000-4000-8000-000000000010",
        provider: "chatgpt",
        title: "Revisi Target Dana Darurat",
        captured_at: "2026-12-16T20:00:00Z",
        topic: Some("finance"),
        messages: &[
            ("user", "Karena pekerjaan lepas lebih fluktuatif, target dana darurat naik menjadi 12 bulan pengeluaran di reksa dana pasar uang."),
            ("assistant", "Reksa dana pasar uang tetap likuid dan imbal hasilnya melampaui tabungan biasa."),
            ("user", "Catat aturan: sisihkan 20 persen setiap pembayaran klien sebelum belanja."),
        ],
    },
    ChatSpec {
        id: "10000000-0000-4000-8000-000000000011",
        provider: "gemini",
        title: "Anggaran Belanja Bulanan",
        captured_at: "2026-12-17T21:00:00Z",
        topic: Some("finance"),
        messages: &[
            ("user", "Batas belanja bahan makanan bulanan ditetapkan Rp4.500.000 dengan evaluasi tiap tanggal 28."),
            ("assistant", "Evaluasi tanggal 28 memberi waktu dua hari sebelum siklus gajian baru."),
            ("user", "Tugas: pindahkan tagihan listrik dan internet ke autodebet awal bulan."),
        ],
    },
    ChatSpec {
        id: "10000000-0000-4000-8000-000000000012",
        provider: "claude",
        title: "Pertanyaan Asuransi Rumah",
        captured_at: "2026-12-18T19:30:00Z",
        topic: Some("finance"),
        messages: &[
            ("user", "Apakah polis asuransi rumah perlu perlindungan banjir tambahan atau cukup risiko kebakaran dasar?"),
            ("assistant", "Bandingkan riwayat genangan 5 tahun terakhir dan selisih premi tahunan."),
            ("user", "Masih pertanyaan terbuka: minta penawaran tertulis dari dua perusahaan asuransi."),
        ],
    },
    // --- Curated Topic 4: travel (ID + EN) ---
    ChatSpec {
        id: "10000000-0000-4000-8000-000000000013",
        provider: "chatgpt",
        title: "Penginapan Kyoto",
        captured_at: "2026-12-04T12:00:00Z",
        topic: Some("travel"),
        messages: &[
            ("user", "Untuk perjalanan musim gugur ke Kyoto kita pilih hotel dekat Stasiun Kyoto agar mudah naik kereta."),
            ("assistant", "Area stasiun praktis untuk transit ke Nara dan Osaka."),
            ("user", "Rencana awal 5 malam mulai 10 November."),
        ],
    },
    ChatSpec {
        id: "10000000-0000-4000-8000-000000000014",
        provider: "gemini",
        title: "Ganti Area Hotel Kyoto",
        captured_at: "2026-12-19T13:00:00Z",
        topic: Some("travel"),
        messages: &[
            ("user", "Ubah keputusan penginapan Kyoto: pindah ke machiya tradisional di Higashiyama dekat Kiyomizu-dera supaya lebih tenang pagi hari."),
            ("assistant", "Higashiyama pagi hari jauh lebih sepi dibanding area stasiun."),
            ("user", "Pesan tiket kereta Shinkansen pagi dari Tokyo ke Kyoto tiga minggu sebelum berangkat."),
        ],
    },
    ChatSpec {
        id: "10000000-0000-4000-8000-000000000015",
        provider: "claude",
        title: "Kyoto Food List",
        captured_at: "2026-12-20T15:00:00Z",
        topic: Some("travel"),
        messages: &[
            ("user", "Must-visit food spot in Kyoto: Nishiki Market for yuba sashimi and roasted green tea."),
            ("assistant", "Go before 10:30 AM to avoid the noon crowd."),
            ("user", "Open question: should we reserve a kaiseki dinner in Gion or Pontochō?"),
        ],
    },
    // --- 15 NEVER-CURATED recent chats across apps (EN + ID) for follow-ups & raw questions ---
    ChatSpec {
        id: "20000000-0000-4000-8000-000000000001",
        provider: "chatgpt",
        title: "Espresso Grinder Calibration",
        captured_at: "2026-12-21T08:00:00Z",
        topic: None,
        messages: &[
            ("user", "Dialing in the Niche Zero grinder for washed Ethiopian beans."),
            ("assistant", "Try setting 16 for an 18g dose yielding 40g in 29 seconds."),
            ("user", "Setting 15.5 hit 38g in 28 seconds with sweet bergamot finish."),
        ],
    },
    ChatSpec {
        id: "20000000-0000-4000-8000-000000000002",
        provider: "claude",
        title: "Mechanical Keyboard Switches",
        captured_at: "2026-12-21T10:30:00Z",
        topic: None,
        messages: &[
            ("user", "Comparing Boba U4T tactile switches with Oil King linears for coding."),
            ("assistant", "U4T has a sharp top bump; Oil King feels muted and smooth."),
            ("user", "Leaning toward silent tactile Gazzew U4 for late-night typing."),
        ],
    },
    ChatSpec {
        id: "20000000-0000-4000-8000-000000000003",
        provider: "gemini",
        title: "Bicycle Chain Waxing Notes",
        captured_at: "2026-12-22T07:15:00Z",
        topic: None,
        messages: &[
            ("user", "Switched gravel bike chain to hot-melt paraffin wax at 88 degrees Celsius."),
            ("assistant", "Clean the factory grease thoroughly with mineral spirits first."),
            ("user", "Re-wax reminder every 300 kilometers on dry gravel roads."),
        ],
    },
    ChatSpec {
        id: "20000000-0000-4000-8000-000000000004",
        provider: "chatgpt",
        title: "Podcast Microphone Arm",
        captured_at: "2026-12-22T14:00:00Z",
        topic: None,
        messages: &[
            ("user", "Desk edge is 6 cm thick so many cheap boom arms will not clamp."),
            ("assistant", "Low-profile arms like Wave Mic Arm LP handle up to 6 cm."),
            ("user", "Order the low-profile boom arm in matte black next Friday."),
        ],
    },
    ChatSpec {
        id: "20000000-0000-4000-8000-000000000005",
        provider: "claude",
        title: "Wooden Cutting Board Care",
        captured_at: "2026-12-23T09:00:00Z",
        topic: None,
        messages: &[
            ("user", "End-grain maple board looks dry after winter dishwashing."),
            ("assistant", "Apply food-grade mineral oil, wait overnight, then finish with beeswax."),
            ("user", "Got 4 to 1 beeswax-to-oil balm ratio for the maple board."),
        ],
    },
    ChatSpec {
        id: "20000000-0000-4000-8000-000000000006",
        provider: "gemini",
        title: "Reading Lamp Color Temp",
        captured_at: "2026-12-23T20:00:00Z",
        topic: None,
        messages: &[
            ("user", "Looking for a bedside reading lamp that does not keep me awake."),
            ("assistant", "Pick 2700K warm LED with high CRI above 95 and dimming."),
            ("user", "2700K brass swing-arm lamp fits the headboard width."),
        ],
    },
    ChatSpec {
        id: "20000000-0000-4000-8000-000000000007",
        provider: "chatgpt",
        title: "Weekend Running Shoes",
        captured_at: "2026-12-24T06:45:00Z",
        topic: None,
        messages: &[
            ("user", "Need a cushioned trainer for 10 km easy Sunday runs on asphalt."),
            ("assistant", "Novablast and Pegasus are popular daily neutral trainers."),
            ("user", "Size EU 42.5 wide felt best in the local running store."),
        ],
    },
    ChatSpec {
        id: "20000000-0000-4000-8000-000000000008",
        provider: "claude",
        title: "Resep Rendang Padang",
        captured_at: "2026-12-24T17:00:00Z",
        topic: None,
        messages: &[
            ("user", "Pakai daging sapi bagian sengkel agar tidak mudah hancur saat dimasak lama."),
            ("assistant", "Santan kental dari dua butir kelapa tua menghasilkan minyak aromatik."),
            ("user", "Tambahkan dua sendok kelapa sangrai giling saat kuah mulai mengering."),
        ],
    },
    ChatSpec {
        id: "20000000-0000-4000-8000-000000000009",
        provider: "gemini",
        title: "Servis Motor Matic",
        captured_at: "2026-12-25T11:00:00Z",
        topic: None,
        messages: &[
            ("user", "Motor matic sudah menempuh 24.000 km dan tarikan awal agak bergetar."),
            ("assistant", "Periksa kampas ganda, roller CVT, dan kebersihan rumah kampas."),
            ("user", "Jadwalkan ganti V-belt dan oli gardan sekaligus hari Sabtu pagi."),
        ],
    },
    ChatSpec {
        id: "20000000-0000-4000-8000-000000000010",
        provider: "chatgpt",
        title: "Jadwal Kursus Berenang",
        captured_at: "2026-12-25T15:30:00Z",
        topic: None,
        messages: &[
            ("user", "Mencari kolam air hangat untuk latihan gaya bebas dua kali seminggu."),
            ("assistant", "Sesi pagi jam 06:30 biasanya lebih sepi dan air masih jernih."),
            ("user", "Pilih jadwal Selasa dan Kamis pukul 06:30 di kolam Senayan."),
        ],
    },
    ChatSpec {
        id: "20000000-0000-4000-8000-000000000011",
        provider: "claude",
        title: "Perawatan Akuarium Tanam",
        captured_at: "2026-12-26T10:00:00Z",
        topic: None,
        messages: &[
            ("user", "Daun Anubias di akuarium 60 cm mulai muncul lumut titik hijau."),
            ("assistant", "Kurangi durasi lampu menjadi 6 jam per hari dan ganti air 30 persen."),
            ("user", "Pasang timer lampu dari jam 16:00 sampai 22:00 saja."),
        ],
    },
    ChatSpec {
        id: "20000000-0000-4000-8000-000000000012",
        provider: "gemini",
        title: "Rekomendasi Buku Fiksi Sejarah",
        captured_at: "2026-12-26T21:00:00Z",
        topic: None,
        messages: &[
            ("user", "Lagi ingin baca novel fiksi sejarah Nusantara yang risetnya kuat."),
            ("assistant", "Tetralogi Pulau Buru dan Gadis Kretek adalah pilihan klasik."),
            ("user", "Mulai dari buku Laut Bercerita dulu akhir pekan ini."),
        ],
    },
    ChatSpec {
        id: "20000000-0000-4000-8000-000000000013",
        provider: "chatgpt",
        title: "Cara Menyimpan Biji Kopi",
        captured_at: "2026-12-27T08:00:00Z",
        topic: None,
        messages: &[
            ("user", "Bagaimana cara menyimpan biji kopi sangrai supaya aroma tahan lama?"),
            ("assistant", "Simpan di stoples kedap udara gelap jauh dari kompor, bukan kulkas."),
            ("user", "Pindahkan ke kaleng vakum hitam ukuran 500 gram di lemari kering."),
        ],
    },
    ChatSpec {
        id: "20000000-0000-4000-8000-000000000014",
        provider: "claude",
        title: "Peralatan Kemah Keluarga",
        captured_at: "2026-12-27T18:00:00Z",
        topic: None,
        messages: &[
            ("user", "Tenda untuk 4 orang di dataran tinggi butuh rating tahan air berapa?"),
            ("assistant", "Minimal 3000 mm PU dengan vestibule untuk sepatu basah."),
            ("user", "Bawa sleeping bag suhu nyaman 5 derajat Celsius untuk malam di Lembang."),
        ],
    },
    ChatSpec {
        id: "20000000-0000-4000-8000-000000000015",
        provider: "gemini",
        title: "Tips Merawat Sepatu Kulit",
        captured_at: "2026-12-28T09:00:00Z",
        topic: None,
        messages: &[
            ("user", "Sepatu kulit cokelat kehujanan saat pulang kerja kemarin."),
            ("assistant", "Keringkan suhu ruang dengan sumpal kertas koran, hindari hair dryer."),
            ("user", "Oles krim pelembap kulit netral setelah kering sempurna besok malam."),
        ],
    },
];

struct EvalHarness {
    _dir: tempfile::TempDir,
    archive: ArchiveStore,
    state: StateStore,
    index: IndexStore,
    security: SecurityGate,
    local_client: IssuedClient,
    sources_by_id: std::collections::BTreeMap<&'static str, String>,
}

impl EvalHarness {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let archive = ArchiveStore::open(dir.path().join("archive-v1")).unwrap();
        let state = StateStore::open(dir.path().join("state.sqlite3")).unwrap();
        let index = IndexStore::open(dir.path().join("index.sqlite3")).unwrap();
        let security = SecurityGate::open(dir.path().join("security.json")).unwrap();
        security
            .initialize(b"synthetic-wp45-eval-passphrase")
            .unwrap();

        let mut sources_by_id = std::collections::BTreeMap::new();
        for chat in CHATS {
            let messages = chat
                .messages
                .iter()
                .enumerate()
                .map(|(i, (role, text))| Message {
                    id: format!("msg-{}-{i}", chat.id),
                    role: (*role).to_owned(),
                    text: (*text).to_owned(),
                    format: "plain".to_owned(),
                    authored_at: Some(chat.captured_at.to_owned()),
                    model: None,
                    attachments: vec![],
                })
                .collect();
            let source_url = match chat.provider {
                "chatgpt" => format!("https://chatgpt.com/c/{}", chat.id),
                "claude" => format!("https://claude.ai/chat/{}", chat.id),
                "gemini" => format!("https://gemini.google.com/app/{}", chat.id),
                other => unreachable!("unknown provider {other}"),
            };
            archive
                .save(Capture {
                    schema_version: 1,
                    provider: chat.provider.to_owned(),
                    conversation_id: chat.id.to_owned(),
                    source_url,
                    title: chat.title.to_owned(),
                    conversation_created_at: Some(chat.captured_at.to_owned()),
                    conversation_updated_at: Some(chat.captured_at.to_owned()),
                    captured_at: chat.captured_at.to_owned(),
                    capture_method: "manual-dom".to_owned(),
                    completeness: "partial".to_owned(),
                    warnings: vec![],
                    messages,
                })
                .unwrap();
            let sid = conversation_source_id(chat.provider, chat.id).unwrap();
            sources_by_id.insert(chat.id, sid);
        }

        index.sync(&archive, &state).unwrap();

        // Create 4 active topics.
        for (id, slug, name) in [
            ("topic:v1:bakery", "bakery", "Sourdough Bakery Plan"),
            ("topic:v1:garden", "garden", "Balcony Herb Garden"),
            ("topic:v1:finance", "finance", "Home Budget and Savings"),
            ("topic:v1:travel", "travel", "Kyoto Autumn Trip"),
        ] {
            state
                .create_topic(&NewTopic {
                    id,
                    slug,
                    name,
                    parent_topic_id: None,
                    is_project: false,
                    work_status: None,
                    description: None,
                })
                .unwrap();
        }

        for (idx, chat) in CHATS.iter().enumerate() {
            if let Some(slug) = chat.topic {
                let topic_id = format!("topic:v1:{slug}");
                let sid = &sources_by_id[chat.id];
                state
                    .add_topic_membership(&NewTopicMembership {
                        id: &format!("tm:v1:wp45:{idx}"),
                        topic_id: &topic_id,
                        member_kind: TopicMemberKind::Source,
                        member_id: sid,
                        role: TopicMemberRole::Member,
                        asserted_by: AssertionSource::User,
                        epistemic_origin: "explicit",
                        evidence_source_ref: Some(sid),
                        evidence_locator: None,
                        confidence: None,
                    })
                    .unwrap();
            }
        }

        // Seed curated nodes (including superseded decisions) via the real ingest gate.
        let core = IntegrationCore::new(&archive, &index, &security);
        let seed_topic = |slug: &str,
                          gen_id: &str,
                          records_fn: &dyn Fn(
            &dyn Fn(&str) -> (String, &'static str),
        ) -> Vec<(String, String)>| {
            let plan = build_curation_plan(
                &core,
                &state,
                &CurationPlanRequest {
                    topic: slug.to_owned(),
                    source_ids: None,
                    include_covered: true,
                    profile: Some(CurationProfile::Detailed),
                    max_msgs_per_shard: 10,
                    max_chars_per_shard: 32_000,
                    max_shards: 16,
                    proposal: None,
                },
                &mut || Ok(()),
                &mut |_: &str| Ok(true),
                None,
            )
            .unwrap();
            let shard_for = |src: &str| {
                plan.shards
                    .iter()
                    .find(|sh| sh.slices.iter().any(|sl| sl.source_id == src))
                    .unwrap()
                    .shard_id
                    .clone()
            };
            let lookup = |chat_id: &str| {
                let chat = CHATS.iter().find(|c| c.id == chat_id).unwrap();
                (sources_by_id[chat_id].clone(), chat.messages[0].1)
            };
            let pairs = records_fn(&lookup);
            let mut by_shard: std::collections::BTreeMap<String, Vec<String>> = Default::default();
            for (sid, line) in pairs {
                by_shard.entry(shard_for(&sid)).or_default().push(line);
            }
            let submissions = by_shard
                .into_iter()
                .map(|(shard_id, lines)| CurationSubmission { shard_id, lines })
                .collect();
            let outcome = ingest_curation_submissions(
                &core,
                &state,
                &CurationIngestRequest {
                    plan,
                    generation_id: gen_id.to_owned(),
                    asserted_by: AssertionSource::Model,
                    model_id: Some("synthetic-curator".to_owned()),
                    base_generation_id: None,
                    publish: true,
                    caller_scope: None,
                    submissions,
                },
            )
            .unwrap();
            assert!(
                outcome.rejected_items.is_empty(),
                "rejected in {slug}: {:?}",
                outcome.rejected_items
            );
        };

        // Bakery (first gen: Rofco B40; second gen: supersede with Polin Stratos 2)
        seed_topic("bakery", "gen:v1:wp45-bakery-1", &|get| {
            let (s1, m1) = get("10000000-0000-4000-8000-000000000001");
            let (s3, m3) = get("10000000-0000-4000-8000-000000000003");
            let (s4, m4) = get("10000000-0000-4000-8000-000000000004");
            let (s5, m5) = get("10000000-0000-4000-8000-000000000005");
            vec![
                (s1.clone(), upsert_rec("bakery/decision/oven-initial", CuratedNodeKind::Decision, "Initial oven: Rofco B40", "Start with a single deck oven Rofco B40 for the launch batch.", span_for(&s1, m1, "single deck oven"))),
                (s3.clone(), upsert_rec("bakery/fact/hydration", CuratedNodeKind::Fact, "House loaf hydration", "Country loaf locks in at 78 percent hydration with 20 percent whole wheat.", span_for(&s3, m3, "78 percent hydration"))),
                (s4.clone(), upsert_rec("bakery/fact/flour-mill", CuratedNodeKind::Fact, "Flour supplier", "Organic bread flour from Heartland Stone Mill delivered every Tuesday.", span_for(&s4, m4, "Heartland Stone Mill"))),
                (s5.clone(), upsert_rec("bakery/decision/hours", CuratedNodeKind::Decision, "Opening hours", "Open Wednesday through Sunday 07:00 to 14:00.", span_for(&s5, m5, "Wednesday through Sunday 07:00 to 14:00"))),
            ]
        });
        seed_topic("bakery", "gen:v1:wp45-bakery-2", &|get| {
            let (s2, m2) = get("10000000-0000-4000-8000-000000000002");
            vec![
                (s2.clone(), supersede_rec("bakery/decision/oven-stratos", CuratedNodeKind::Decision, "bakery/decision/oven-initial", "Oven upgrade: Polin Stratos 2", "Upgraded from Rofco B40 to double deck oven Polin Stratos 2 for wholesale demand.", span_for(&s2, m2, "Polin Stratos 2"))),
            ]
        });

        // Garden (first gen: terracotta; second gen: supersede with cedar troughs)
        seed_topic("garden", "gen:v1:wp45-garden-1", &|get| {
            let (s6, m6) = get("10000000-0000-4000-8000-000000000006");
            let (s8, m8) = get("10000000-0000-4000-8000-000000000008");
            vec![
                (
                    s6.clone(),
                    upsert_rec(
                        "garden/decision/planter-initial",
                        CuratedNodeKind::Decision,
                        "Initial planters: terracotta pots",
                        "Terracotta pots on the east rail for basil and thyme.",
                        span_for(&s6, m6, "terracotta pots on the east rail"),
                    ),
                ),
                (
                    s8.clone(),
                    upsert_rec(
                        "garden/fact/compost",
                        CuratedNodeKind::Fact,
                        "Compost bin",
                        "18-liter bokashi bucket under the kitchen sink.",
                        span_for(&s8, m8, "18-liter bokashi bucket"),
                    ),
                ),
            ]
        });
        seed_topic("garden", "gen:v1:wp45-garden-2", &|get| {
            let (s7, m7) = get("10000000-0000-4000-8000-000000000007");
            vec![
                (s7.clone(), supersede_rec("garden/decision/planter-cedar", CuratedNodeKind::Decision, "garden/decision/planter-initial", "Planters: self-watering cedar troughs", "Switched from terracotta pots to self-watering cedar troughs to retain moisture.", span_for(&s7, m7, "self-watering cedar troughs"))),
            ]
        });

        // Finance (Indonesian; supersede 6 bulan -> 12 bulan)
        seed_topic("finance", "gen:v1:wp45-finance-1", &|get| {
            let (s9, m9) = get("10000000-0000-4000-8000-000000000009");
            let (s11, m11) = get("10000000-0000-4000-8000-000000000011");
            let (s12, m12) = get("10000000-0000-4000-8000-000000000012");
            vec![
                (
                    s9.clone(),
                    upsert_rec(
                        "finance/decision/dana-awal",
                        CuratedNodeKind::Decision,
                        "Dana darurat awal 6 bulan",
                        "Target awal 6 bulan pengeluaran di rekening tabungan biasa.",
                        span_for(&s9, m9, "6 bulan pengeluaran"),
                    ),
                ),
                (
                    s11.clone(),
                    upsert_rec(
                        "finance/fact/belanja",
                        CuratedNodeKind::Fact,
                        "Batas belanja makanan",
                        "Batas belanja bahan makanan Rp4.500.000 per bulan, evaluasi tanggal 28.",
                        span_for(&s11, m11, "Rp4.500.000"),
                    ),
                ),
                (
                    s12.clone(),
                    upsert_rec(
                        "finance/question/asuransi",
                        CuratedNodeKind::Question,
                        "Perlindungan banjir asuransi rumah",
                        "Apakah polis asuransi rumah perlu tambahan perlindungan banjir?",
                        span_for(&s12, m12, "perlindungan banjir tambahan"),
                    ),
                ),
            ]
        });
        seed_topic("finance", "gen:v1:wp45-finance-2", &|get| {
            let (s10, m10) = get("10000000-0000-4000-8000-000000000010");
            vec![(
                s10.clone(),
                supersede_rec(
                    "finance/decision/dana-revisi",
                    CuratedNodeKind::Decision,
                    "finance/decision/dana-awal",
                    "Dana darurat 12 bulan",
                    "Naik menjadi 12 bulan pengeluaran di reksa dana pasar uang.",
                    span_for(&s10, m10, "12 bulan pengeluaran di reksa dana pasar uang"),
                ),
            )]
        });

        // Travel (ID + EN; supersede station hotel -> Higashiyama machiya)
        seed_topic("travel", "gen:v1:wp45-travel-1", &|get| {
            let (s13, m13) = get("10000000-0000-4000-8000-000000000013");
            let (s15, m15) = get("10000000-0000-4000-8000-000000000015");
            vec![
                (
                    s13.clone(),
                    upsert_rec(
                        "travel/decision/hotel-awal",
                        CuratedNodeKind::Decision,
                        "Hotel dekat Stasiun Kyoto",
                        "Menginap dekat Stasiun Kyoto untuk transit.",
                        span_for(&s13, m13, "hotel dekat Stasiun Kyoto"),
                    ),
                ),
                (
                    s15.clone(),
                    upsert_rec(
                        "travel/fact/nishiki",
                        CuratedNodeKind::Fact,
                        "Kyoto food: Nishiki Market",
                        "Visit Nishiki Market for yuba sashimi and roasted green tea.",
                        span_for(&s15, m15, "Nishiki Market for yuba sashimi"),
                    ),
                ),
            ]
        });
        seed_topic("travel", "gen:v1:wp45-travel-2", &|get| {
            let (s14, m14) = get("10000000-0000-4000-8000-000000000014");
            vec![(
                s14.clone(),
                supersede_rec(
                    "travel/decision/machiya",
                    CuratedNodeKind::Decision,
                    "travel/decision/hotel-awal",
                    "Machiya di Higashiyama",
                    "Pindah ke machiya tradisional di Higashiyama dekat Kiyomizu-dera.",
                    span_for(&s14, m14, "machiya tradisional di Higashiyama"),
                ),
            )]
        });

        let local_client = ClientAuthority::new(&state, &security)
            .issue("Eval Local", &[ClientCapability::Read])
            .unwrap();

        Self {
            _dir: dir,
            archive,
            state,
            index,
            security,
            local_client,
            sources_by_id,
        }
    }

    fn call_local(&self, name: &str, arguments: Value) -> (String, Value) {
        let core = IntegrationCore::new(&self.archive, &self.index, &self.security);
        let reply = mcp::dispatch(
            &core,
            &self.state,
            Tier::Local,
            self.local_client.credential(),
            json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": {"name": name, "arguments": arguments}
            }),
            mcp::CLAUDE_LEGACY,
            None,
            None,
        );
        assert_eq!(reply.status, 200, "call {name} failed: {:?}", reply.body);
        let result = reply.body.unwrap()["result"].clone();
        let text = result["content"][0]["text"].as_str().unwrap().to_owned();
        let structured = result["structuredContent"].clone();
        (text, structured)
    }
}

struct QuestionCase {
    id: &'static str,
    lang: &'static str,
    category: &'static str,
    question: &'static str,
    search_terms: &'static str,
    topic_hint: Option<&'static str>,
    node_key_hint: Option<&'static str>,
    expected_any: &'static [&'static str],
    superseded_old: Option<&'static str>,
}

const QUESTIONS: &[QuestionCase] = &[
    // 10 EN curated
    QuestionCase {
        id: "q01",
        lang: "en",
        category: "curated_superseded",
        question: "Which oven are we buying for the bakery now?",
        search_terms: "bakery oven",
        topic_hint: Some("bakery"),
        node_key_hint: Some("bakery/decision/oven-stratos"),
        expected_any: &["Polin Stratos 2"],
        superseded_old: Some("Rofco B40"),
    },
    QuestionCase {
        id: "q02",
        lang: "en",
        category: "curated_current",
        question: "What is our house sourdough loaf hydration percentage?",
        search_terms: "sourdough hydration",
        topic_hint: Some("bakery"),
        node_key_hint: Some("bakery/fact/hydration"),
        expected_any: &["78 percent"],
        superseded_old: None,
    },
    QuestionCase {
        id: "q03",
        lang: "en",
        category: "curated_current",
        question: "Who supplies our organic bread flour?",
        search_terms: "bread flour supplier",
        topic_hint: Some("bakery"),
        node_key_hint: Some("bakery/fact/flour-mill"),
        expected_any: &["Heartland Stone Mill"],
        superseded_old: None,
    },
    QuestionCase {
        id: "q04",
        lang: "en",
        category: "curated_current",
        question: "When is the bakery open during the week?",
        search_terms: "bakery opening hours",
        topic_hint: Some("bakery"),
        node_key_hint: Some("bakery/decision/hours"),
        expected_any: &["Wednesday through Sunday"],
        superseded_old: None,
    },
    QuestionCase {
        id: "q05",
        lang: "en",
        category: "curated_superseded",
        question: "What planter containers are we using on the balcony?",
        search_terms: "balcony planter",
        topic_hint: Some("garden"),
        node_key_hint: Some("garden/decision/planter-cedar"),
        expected_any: &["cedar troughs"],
        superseded_old: Some("terracotta"),
    },
    QuestionCase {
        id: "q06",
        lang: "en",
        category: "curated_current",
        question: "How do we compost kitchen scraps and coffee grounds?",
        search_terms: "compost bokashi",
        topic_hint: Some("garden"),
        node_key_hint: Some("garden/fact/compost"),
        expected_any: &["bokashi"],
        superseded_old: None,
    },
    QuestionCase {
        id: "q07",
        lang: "en",
        category: "curated_current",
        question: "Which food market should we visit in Kyoto?",
        search_terms: "Kyoto food market",
        topic_hint: Some("travel"),
        node_key_hint: Some("travel/fact/nishiki"),
        expected_any: &["Nishiki Market"],
        superseded_old: None,
    },
    QuestionCase {
        id: "q08",
        lang: "en",
        category: "curated_current",
        question: "What day does Heartland deliver flour?",
        search_terms: "Heartland flour deliver",
        topic_hint: Some("bakery"),
        node_key_hint: Some("bakery/fact/flour-mill"),
        expected_any: &["Tuesday"],
        superseded_old: None,
    },
    QuestionCase {
        id: "q09",
        lang: "en",
        category: "curated_current",
        question: "How big is our bokashi compost bucket?",
        search_terms: "bokashi bucket liter",
        topic_hint: Some("garden"),
        node_key_hint: Some("garden/fact/compost"),
        expected_any: &["18-liter"],
        superseded_old: None,
    },
    QuestionCase {
        id: "q10",
        lang: "en",
        category: "curated_current",
        question: "What snack should we try at Nishiki Market?",
        search_terms: "Nishiki Market",
        topic_hint: Some("travel"),
        node_key_hint: Some("travel/fact/nishiki"),
        expected_any: &["yuba sashimi"],
        superseded_old: None,
    },
    // 10 EN raw-only
    QuestionCase {
        id: "q11",
        lang: "en",
        category: "raw_only",
        question: "What grind setting worked on the Niche Zero for Ethiopian beans?",
        search_terms: "Niche Zero Ethiopian",
        topic_hint: None,
        node_key_hint: None,
        expected_any: &["15.5"],
        superseded_old: None,
    },
    QuestionCase {
        id: "q12",
        lang: "en",
        category: "raw_only",
        question: "Which silent keyboard switch am I leaning toward?",
        search_terms: "keyboard switch tactile",
        topic_hint: None,
        node_key_hint: None,
        expected_any: &["Gazzew U4"],
        superseded_old: None,
    },
    QuestionCase {
        id: "q13",
        lang: "en",
        category: "raw_only",
        question: "At what temperature do I melt paraffin chain wax?",
        search_terms: "paraffin chain wax",
        topic_hint: None,
        node_key_hint: None,
        expected_any: &["88 degrees"],
        superseded_old: None,
    },
    QuestionCase {
        id: "q14",
        lang: "en",
        category: "raw_only",
        question: "How thick is my desk edge for the microphone boom arm?",
        search_terms: "microphone boom arm desk",
        topic_hint: None,
        node_key_hint: None,
        expected_any: &["6 cm"],
        superseded_old: None,
    },
    QuestionCase {
        id: "q15",
        lang: "en",
        category: "raw_only",
        question: "What beeswax to mineral oil ratio do I use for the maple board?",
        search_terms: "beeswax maple board",
        topic_hint: None,
        node_key_hint: None,
        expected_any: &["4 to 1"],
        superseded_old: None,
    },
    QuestionCase {
        id: "q16",
        lang: "en",
        category: "raw_only",
        question: "What color temperature should the bedside reading lamp be?",
        search_terms: "bedside reading lamp",
        topic_hint: None,
        node_key_hint: None,
        expected_any: &["2700K"],
        superseded_old: None,
    },
    QuestionCase {
        id: "q17",
        lang: "en",
        category: "raw_only",
        question: "What shoe size felt best for Sunday running shoes?",
        search_terms: "running shoes size",
        topic_hint: None,
        node_key_hint: None,
        expected_any: &["EU 42.5"],
        superseded_old: None,
    },
    QuestionCase {
        id: "q18",
        lang: "en",
        category: "raw_only",
        question: "How often should I re-wax the gravel bike chain?",
        search_terms: "gravel bike chain wax",
        topic_hint: None,
        node_key_hint: None,
        expected_any: &["300 kilometers"],
        superseded_old: None,
    },
    QuestionCase {
        id: "q19",
        lang: "en",
        category: "raw_only",
        question: "What color finish for the low-profile microphone arm?",
        search_terms: "low-profile boom arm",
        topic_hint: None,
        node_key_hint: None,
        expected_any: &["matte black"],
        superseded_old: None,
    },
    QuestionCase {
        id: "q20",
        lang: "en",
        category: "raw_only",
        question: "What flour minimum order quantity applies?",
        search_terms: "minimum order flour",
        topic_hint: None,
        node_key_hint: None,
        expected_any: &["250 kilograms"],
        superseded_old: None,
    },
    // 10 ID curated
    QuestionCase {
        id: "q21",
        lang: "id",
        category: "curated_superseded",
        question: "Berapa target dana darurat keluarga sekarang?",
        search_terms: "dana darurat keluarga",
        topic_hint: Some("finance"),
        node_key_hint: Some("finance/decision/dana-revisi"),
        expected_any: &["12 bulan"],
        superseded_old: Some("6 bulan"),
    },
    QuestionCase {
        id: "q22",
        lang: "id",
        category: "curated_current",
        question: "Di mana dana darurat disimpan sekarang?",
        search_terms: "dana darurat reksa dana",
        topic_hint: Some("finance"),
        node_key_hint: Some("finance/decision/dana-revisi"),
        expected_any: &["reksa dana pasar uang"],
        superseded_old: None,
    },
    QuestionCase {
        id: "q23",
        lang: "id",
        category: "curated_current",
        question: "Berapa batas belanja bahan makanan bulanan?",
        search_terms: "batas belanja makanan",
        topic_hint: Some("finance"),
        node_key_hint: Some("finance/fact/belanja"),
        expected_any: &["Rp4.500.000"],
        superseded_old: None,
    },
    QuestionCase {
        id: "q24",
        lang: "id",
        category: "curated_current",
        question: "Tanggal berapa evaluasi belanja bulanan dilakukan?",
        search_terms: "evaluasi belanja tanggal",
        topic_hint: Some("finance"),
        node_key_hint: Some("finance/fact/belanja"),
        expected_any: &["tanggal 28"],
        superseded_old: None,
    },
    QuestionCase {
        id: "q25",
        lang: "id",
        category: "curated_current",
        question: "Apa pertanyaan terbuka soal asuransi rumah?",
        search_terms: "asuransi rumah banjir",
        topic_hint: Some("finance"),
        node_key_hint: Some("finance/question/asuransi"),
        expected_any: &["perlindungan banjir"],
        superseded_old: None,
    },
    QuestionCase {
        id: "q26",
        lang: "id",
        category: "curated_superseded",
        question: "Di area mana kita menginap di Kyoto?",
        search_terms: "menginap Kyoto hotel",
        topic_hint: Some("travel"),
        node_key_hint: Some("travel/decision/machiya"),
        expected_any: &["Higashiyama"],
        superseded_old: Some("Stasiun Kyoto"),
    },
    QuestionCase {
        id: "q27",
        lang: "id",
        category: "curated_current",
        question: "Jenis penginapan apa yang dipilih di Kyoto?",
        search_terms: "penginapan Kyoto machiya",
        topic_hint: Some("travel"),
        node_key_hint: Some("travel/decision/machiya"),
        expected_any: &["machiya"],
        superseded_old: None,
    },
    QuestionCase {
        id: "q28",
        lang: "id",
        category: "curated_current",
        question: "Dekat tempat wisata apa machiya di Kyoto itu?",
        search_terms: "machiya Higashiyama dekat",
        topic_hint: Some("travel"),
        node_key_hint: Some("travel/decision/machiya"),
        expected_any: &["Kiyomizu-dera"],
        superseded_old: None,
    },
    QuestionCase {
        id: "q29",
        lang: "id",
        category: "curated_current",
        question: "Berapa persen hidrasi roti sourdough rumah?",
        search_terms: "hydration sourdough loaf",
        topic_hint: Some("bakery"),
        node_key_hint: Some("bakery/fact/hydration"),
        expected_any: &["78"],
        superseded_old: None,
    },
    QuestionCase {
        id: "q30",
        lang: "id",
        category: "curated_current",
        question: "Kapan toko roti buka setiap minggu?",
        search_terms: "bakery opening hours",
        topic_hint: Some("bakery"),
        node_key_hint: Some("bakery/decision/hours"),
        expected_any: &["Wednesday through Sunday"],
        superseded_old: None,
    },
    // 10 ID raw-only
    QuestionCase {
        id: "q31",
        lang: "id",
        category: "raw_only",
        question: "Bagian daging sapi apa untuk rendang supaya tidak hancur?",
        search_terms: "daging sapi rendang",
        topic_hint: None,
        node_key_hint: None,
        expected_any: &["sengkel"],
        superseded_old: None,
    },
    QuestionCase {
        id: "q32",
        lang: "id",
        category: "raw_only",
        question: "Apa yang dijadwalkan diganti saat servis motor matic Sabtu?",
        search_terms: "servis motor matic",
        topic_hint: None,
        node_key_hint: None,
        expected_any: &["V-belt"],
        superseded_old: None,
    },
    QuestionCase {
        id: "q33",
        lang: "id",
        category: "raw_only",
        question: "Hari apa dan jam berapa jadwal kursus berenang?",
        search_terms: "kursus berenang jadwal",
        topic_hint: None,
        node_key_hint: None,
        expected_any: &["Senayan"],
        superseded_old: None,
    },
    QuestionCase {
        id: "q34",
        lang: "id",
        category: "raw_only",
        question: "Jam berapa timer lampu akuarium tanam disetel?",
        search_terms: "timer lampu akuarium",
        topic_hint: None,
        node_key_hint: None,
        expected_any: &["16:00 sampai 22:00"],
        superseded_old: None,
    },
    QuestionCase {
        id: "q35",
        lang: "id",
        category: "raw_only",
        question: "Buku fiksi sejarah apa yang mau dimulai akhir pekan?",
        search_terms: "buku fiksi sejarah",
        topic_hint: None,
        node_key_hint: None,
        expected_any: &["Laut Bercerita"],
        superseded_old: None,
    },
    QuestionCase {
        id: "q36",
        lang: "id",
        category: "raw_only",
        question: "Di mana biji kopi sangrai disimpan supaya tahan lama?",
        search_terms: "menyimpan biji kopi",
        topic_hint: None,
        node_key_hint: None,
        expected_any: &["kaleng vakum"],
        superseded_old: None,
    },
    QuestionCase {
        id: "q37",
        lang: "id",
        category: "raw_only",
        question: "Berapa suhu nyaman sleeping bag untuk kemah di Lembang?",
        search_terms: "sleeping bag Lembang",
        topic_hint: None,
        node_key_hint: None,
        expected_any: &["5 derajat"],
        superseded_old: None,
    },
    QuestionCase {
        id: "q38",
        lang: "id",
        category: "raw_only",
        question: "Bagaimana cara mengeringkan sepatu kulit kehujanan?",
        search_terms: "sepatu kulit kehujanan",
        topic_hint: None,
        node_key_hint: None,
        expected_any: &["kertas koran"],
        superseded_old: None,
    },
    QuestionCase {
        id: "q39",
        lang: "id",
        category: "raw_only",
        question: "Apa yang disarankan ditambah saat kuah rendang mengering?",
        search_terms: "kuah rendang mengering",
        topic_hint: None,
        node_key_hint: None,
        expected_any: &["kelapa sangrai"],
        superseded_old: None,
    },
    QuestionCase {
        id: "q40",
        lang: "id",
        category: "raw_only",
        question: "Minimal berapa mm PU rating tenda keluarga?",
        search_terms: "tenda rating tahan air",
        topic_hint: None,
        node_key_hint: None,
        expected_any: &["3000 mm"],
        superseded_old: None,
    },
];

struct FollowUpCase {
    id: &'static str,
    lang: &'static str,
    curated: bool,
    prompt: &'static str,
    search_terms: &'static str,
    expected_chat_id: &'static str,
    expected_title: &'static str,
}

const FOLLOWUPS: &[FollowUpCase] = &[
    // 15 curated follow-ups (8 EN, 7 ID)
    FollowUpCase {
        id: "f01",
        lang: "en",
        curated: true,
        prompt: "Continue what we discussed about the bakery oven upgrade",
        search_terms: "bakery oven",
        expected_chat_id: "10000000-0000-4000-8000-000000000002",
        expected_title: "Bakery Oven Upgrade",
    },
    FollowUpCase {
        id: "f02",
        lang: "en",
        curated: true,
        prompt: "Pick up the initial bakery oven choice",
        search_terms: "Rofco B40",
        expected_chat_id: "10000000-0000-4000-8000-000000000001",
        expected_title: "Bakery Oven Choice",
    },
    FollowUpCase {
        id: "f03",
        lang: "en",
        curated: true,
        prompt: "Go on with the sourdough hydration target",
        search_terms: "hydration sourdough",
        expected_chat_id: "10000000-0000-4000-8000-000000000003",
        expected_title: "Sourdough Hydration Target",
    },
    FollowUpCase {
        id: "f04",
        lang: "en",
        curated: true,
        prompt: "Continue with the flour supplier mill notes",
        search_terms: "Heartland Stone Mill",
        expected_chat_id: "10000000-0000-4000-8000-000000000004",
        expected_title: "Flour Supplier Mill",
    },
    FollowUpCase {
        id: "f05",
        lang: "en",
        curated: true,
        prompt: "Continue the bakery opening hours discussion",
        search_terms: "Wednesday Sunday focaccia",
        expected_chat_id: "10000000-0000-4000-8000-000000000005",
        expected_title: "Bakery Opening Hours",
    },
    FollowUpCase {
        id: "f06",
        lang: "en",
        curated: true,
        prompt: "Continue the balcony planter layout chat",
        search_terms: "terracotta moisture meter",
        expected_chat_id: "10000000-0000-4000-8000-000000000006",
        expected_title: "Balcony Planter Layout",
    },
    FollowUpCase {
        id: "f07",
        lang: "en",
        curated: true,
        prompt: "Continue the planter material switch",
        search_terms: "cedar troughs",
        expected_chat_id: "10000000-0000-4000-8000-000000000007",
        expected_title: "Planter Material Switch",
    },
    FollowUpCase {
        id: "f08",
        lang: "en",
        curated: true,
        prompt: "Continue our Kyoto food list chat",
        search_terms: "Nishiki Market kaiseki",
        expected_chat_id: "10000000-0000-4000-8000-000000000015",
        expected_title: "Kyoto Food List",
    },
    FollowUpCase {
        id: "f09",
        lang: "id",
        curated: true,
        prompt: "Lanjutkan obrolan dana darurat keluarga awal",
        search_terms: "tabungan biasa",
        expected_chat_id: "10000000-0000-4000-8000-000000000009",
        expected_title: "Dana Darurat Keluarga",
    },
    FollowUpCase {
        id: "f10",
        lang: "id",
        curated: true,
        prompt: "Lanjutkan revisi target dana darurat",
        search_terms: "reksa dana pasar uang",
        expected_chat_id: "10000000-0000-4000-8000-000000000010",
        expected_title: "Revisi Target Dana Darurat",
    },
    FollowUpCase {
        id: "f11",
        lang: "id",
        curated: true,
        prompt: "Lanjutkan anggaran belanja bulanan",
        search_terms: "Rp4.500.000 autodebet",
        expected_chat_id: "10000000-0000-4000-8000-000000000011",
        expected_title: "Anggaran Belanja Bulanan",
    },
    FollowUpCase {
        id: "f12",
        lang: "id",
        curated: true,
        prompt: "Lanjutkan pertanyaan asuransi rumah",
        search_terms: "asuransi rumah banjir",
        expected_chat_id: "10000000-0000-4000-8000-000000000012",
        expected_title: "Pertanyaan Asuransi Rumah",
    },
    FollowUpCase {
        id: "f13",
        lang: "id",
        curated: true,
        prompt: "Lanjutkan pembahasan penginapan Kyoto awal",
        search_terms: "Stasiun Kyoto 5 malam",
        expected_chat_id: "10000000-0000-4000-8000-000000000013",
        expected_title: "Penginapan Kyoto",
    },
    FollowUpCase {
        id: "f14",
        lang: "id",
        curated: true,
        prompt: "Lanjutkan ganti area hotel Kyoto ke Higashiyama",
        search_terms: "Higashiyama Shinkansen",
        expected_chat_id: "10000000-0000-4000-8000-000000000014",
        expected_title: "Ganti Area Hotel Kyoto",
    },
    FollowUpCase {
        id: "f15",
        lang: "id",
        curated: true,
        prompt: "Lanjutkan setup compost bin bokashi",
        search_terms: "bokashi coffee grounds",
        expected_chat_id: "10000000-0000-4000-8000-000000000008",
        expected_title: "Compost Bin Setup",
    },
    // 15 NEVER-CURATED follow-ups (7 EN, 8 ID) — all are the 15 most recent chats!
    FollowUpCase {
        id: "f16",
        lang: "en",
        curated: false,
        prompt: "Continue the espresso grinder calibration",
        search_terms: "espresso grinder",
        expected_chat_id: "20000000-0000-4000-8000-000000000001",
        expected_title: "Espresso Grinder Calibration",
    },
    FollowUpCase {
        id: "f17",
        lang: "en",
        curated: false,
        prompt: "Go on with the keyboard switches discussion",
        search_terms: "keyboard switches",
        expected_chat_id: "20000000-0000-4000-8000-000000000002",
        expected_title: "Mechanical Keyboard Switches",
    },
    FollowUpCase {
        id: "f18",
        lang: "en",
        curated: false,
        prompt: "Continue our chain waxing notes",
        search_terms: "chain waxing",
        expected_chat_id: "20000000-0000-4000-8000-000000000003",
        expected_title: "Bicycle Chain Waxing Notes",
    },
    FollowUpCase {
        id: "f19",
        lang: "en",
        curated: false,
        prompt: "Continue picking a podcast microphone arm",
        search_terms: "microphone arm",
        expected_chat_id: "20000000-0000-4000-8000-000000000004",
        expected_title: "Podcast Microphone Arm",
    },
    FollowUpCase {
        id: "f20",
        lang: "en",
        curated: false,
        prompt: "Continue the wooden cutting board care",
        search_terms: "cutting board",
        expected_chat_id: "20000000-0000-4000-8000-000000000005",
        expected_title: "Wooden Cutting Board Care",
    },
    FollowUpCase {
        id: "f21",
        lang: "en",
        curated: false,
        prompt: "Continue the reading lamp color temp chat",
        search_terms: "reading lamp",
        expected_chat_id: "20000000-0000-4000-8000-000000000006",
        expected_title: "Reading Lamp Color Temp",
    },
    FollowUpCase {
        id: "f22",
        lang: "en",
        curated: false,
        prompt: "Continue the weekend running shoes chat",
        search_terms: "running shoes",
        expected_chat_id: "20000000-0000-4000-8000-000000000007",
        expected_title: "Weekend Running Shoes",
    },
    FollowUpCase {
        id: "f23",
        lang: "id",
        curated: false,
        prompt: "Lanjutkan resep rendang Padang",
        search_terms: "rendang Padang",
        expected_chat_id: "20000000-0000-4000-8000-000000000008",
        expected_title: "Resep Rendang Padang",
    },
    FollowUpCase {
        id: "f24",
        lang: "id",
        curated: false,
        prompt: "Lanjutkan obrolan servis motor matic",
        search_terms: "servis motor matic",
        expected_chat_id: "20000000-0000-4000-8000-000000000009",
        expected_title: "Servis Motor Matic",
    },
    FollowUpCase {
        id: "f25",
        lang: "id",
        curated: false,
        prompt: "Lanjutkan jadwal kursus berenang",
        search_terms: "kursus berenang",
        expected_chat_id: "20000000-0000-4000-8000-000000000010",
        expected_title: "Jadwal Kursus Berenang",
    },
    FollowUpCase {
        id: "f26",
        lang: "id",
        curated: false,
        prompt: "Lanjutkan perawatan akuarium tanam",
        search_terms: "akuarium tanam",
        expected_chat_id: "20000000-0000-4000-8000-000000000011",
        expected_title: "Perawatan Akuarium Tanam",
    },
    FollowUpCase {
        id: "f27",
        lang: "id",
        curated: false,
        prompt: "Lanjutkan rekomendasi buku fiksi sejarah",
        search_terms: "buku fiksi sejarah",
        expected_chat_id: "20000000-0000-4000-8000-000000000012",
        expected_title: "Rekomendasi Buku Fiksi Sejarah",
    },
    FollowUpCase {
        id: "f28",
        lang: "id",
        curated: false,
        prompt: "Lanjutkan cara menyimpan biji kopi",
        search_terms: "menyimpan biji kopi",
        expected_chat_id: "20000000-0000-4000-8000-000000000013",
        expected_title: "Cara Menyimpan Biji Kopi",
    },
    FollowUpCase {
        id: "f29",
        lang: "id",
        curated: false,
        prompt: "Lanjutkan peralatan kemah keluarga",
        search_terms: "peralatan kemah",
        expected_chat_id: "20000000-0000-4000-8000-000000000014",
        expected_title: "Peralatan Kemah Keluarga",
    },
    FollowUpCase {
        id: "f30",
        lang: "id",
        curated: false,
        prompt: "Lanjutkan tips merawat sepatu kulit",
        search_terms: "sepatu kulit",
        expected_chat_id: "20000000-0000-4000-8000-000000000015",
        expected_title: "Tips Merawat Sepatu Kulit",
    },
];

#[derive(Serialize)]
struct CaseScore {
    id: &'static str,
    lang: &'static str,
    category: &'static str,
    calls: usize,
    tokens: usize,
    correct: bool,
}

#[derive(Serialize)]
struct EvalSummary {
    phase: &'static str,
    token_counter: &'static str,
    questions_total: usize,
    questions_correct: usize,
    questions_calls: usize,
    questions_tokens: usize,
    followups_total: usize,
    followups_hit: usize,
    followups_uncurated_hit: usize,
    followups_calls: usize,
    followups_tokens: usize,
    total_calls: usize,
    total_tokens: usize,
    questions: Vec<CaseScore>,
    followups: Vec<CaseScore>,
}

fn score_question(q: &QuestionCase, combined: &str) -> bool {
    let lower = combined.to_ascii_lowercase();
    let has_expected = q
        .expected_any
        .iter()
        .any(|needle| lower.contains(&needle.to_ascii_lowercase()));
    if !has_expected {
        return false;
    }
    if let Some(old) = q.superseded_old {
        if lower.contains(&old.to_ascii_lowercase()) {
            let marked = lower.contains("supersed")
                || lower.contains("replac")
                || lower.contains("diganti")
                || lower.contains("menggantikan");
            if !marked {
                return false;
            }
        }
    }
    true
}

#[test]
fn wp45_baseline_today_tools() {
    let h = EvalHarness::new();
    let mut q_scores = Vec::new();
    let mut f_scores = Vec::new();

    for q in QUESTIONS {
        let mut calls = 0usize;
        let mut tokens = 0usize;
        let mut texts = Vec::new();

        // Today's tools: a model first checks curated_topics.
        let (t, _) = h.call_local("curated_topics", json!({}));
        calls += 1;
        tokens += est_tokens(&t);
        texts.push(t);

        if let (Some(topic), Some(key)) = (q.topic_hint, q.node_key_hint) {
            let (t, _) = h.call_local(
                "topic_index",
                json!({"topic": topic, "include_summaries": true}),
            );
            calls += 1;
            tokens += est_tokens(&t);
            texts.push(t);

            let (t, _) = h.call_local("curated_node", json!({"topic": topic, "key": key}));
            calls += 1;
            tokens += est_tokens(&t);
            texts.push(t);
        } else {
            // Raw fallback: memory_search + memory_fetch (top hit revision/window).
            let (t, s) = h.call_local(
                "memory_search",
                json!({"queries": [q.search_terms], "limit": 5}),
            );
            calls += 1;
            tokens += est_tokens(&t);
            texts.push(t);
            if let Some(hit) = s["hits"].as_array().and_then(|a| a.first()) {
                let (t, _) = h.call_local(
                    "memory_fetch",
                    json!({
                        "source_id": hit["source_id"],
                        "archive_id": hit["archive_id"],
                        "snapshot_id": hit["snapshot_id"],
                        "granularity": "revision"
                    }),
                );
                calls += 1;
                tokens += est_tokens(&t);
                texts.push(t);
            }
        }

        let combined = texts.join("\n");
        let correct = score_question(q, &combined);
        q_scores.push(CaseScore {
            id: q.id,
            lang: q.lang,
            category: q.category,
            calls,
            tokens,
            correct,
        });
    }

    for f in FOLLOWUPS {
        let mut calls = 0usize;
        let mut tokens = 0usize;
        let mut texts = Vec::new();

        // Today there is no starting-context / recent-chats tool: a model has
        // to list curated_topics, then memory_search + memory_fetch.
        let (t, _) = h.call_local("curated_topics", json!({}));
        calls += 1;
        tokens += est_tokens(&t);
        texts.push(t);

        let (t, s) = h.call_local(
            "memory_search",
            json!({"queries": [f.search_terms], "limit": 5}),
        );
        calls += 1;
        tokens += est_tokens(&t);
        texts.push(t);

        if let Some(hit) = s["hits"].as_array().and_then(|a| a.first()) {
            let (t, _) = h.call_local(
                "memory_fetch",
                json!({
                    "source_id": hit["source_id"],
                    "archive_id": hit["archive_id"],
                    "snapshot_id": hit["snapshot_id"],
                    "granularity": "window",
                    "message_id": hit["message_id"],
                    "before": 2,
                    "after": 2
                }),
            );
            calls += 1;
            tokens += est_tokens(&t);
            texts.push(t);
        }

        let combined = texts.join("\n");
        let expected_sid = &h.sources_by_id[f.expected_chat_id];
        let hit = combined.contains(expected_sid.as_str())
            || combined
                .to_ascii_lowercase()
                .contains(&f.expected_title.to_ascii_lowercase());
        f_scores.push(CaseScore {
            id: f.id,
            lang: f.lang,
            category: if f.curated { "curated" } else { "uncurated" },
            calls,
            tokens,
            correct: hit,
        });
    }

    let q_correct = q_scores.iter().filter(|s| s.correct).count();
    let q_calls: usize = q_scores.iter().map(|s| s.calls).sum();
    let q_tokens: usize = q_scores.iter().map(|s| s.tokens).sum();
    let f_hit = f_scores.iter().filter(|s| s.correct).count();
    let f_uncurated_hit = f_scores
        .iter()
        .filter(|s| s.category == "uncurated" && s.correct)
        .count();
    let f_calls: usize = f_scores.iter().map(|s| s.calls).sum();
    let f_tokens: usize = f_scores.iter().map(|s| s.tokens).sum();

    let summary = EvalSummary {
        phase: "baseline_before_wp45",
        token_counter: "ceil(utf8_bytes / 4) over full MCP content[0].text",
        questions_total: q_scores.len(),
        questions_correct: q_correct,
        questions_calls: q_calls,
        questions_tokens: q_tokens,
        followups_total: f_scores.len(),
        followups_hit: f_hit,
        followups_uncurated_hit: f_uncurated_hit,
        followups_calls: f_calls,
        followups_tokens: f_tokens,
        total_calls: q_calls + f_calls,
        total_tokens: q_tokens + f_tokens,
        questions: q_scores,
        followups: f_scores,
    };

    println!(
        "WP45_BASELINE_JSON={}",
        serde_json::to_string_pretty(&summary).unwrap()
    );
    assert_eq!(summary.questions_total, 40);
    assert_eq!(summary.followups_total, 30);
    assert_eq!(
        summary
            .followups
            .iter()
            .filter(|f| f.category == "uncurated")
            .count(),
        15
    );
}

#[test]
fn wp45_after_one_call_eval() {
    let h = EvalHarness::new();
    let mut q_scores = Vec::new();
    let mut f_scores = Vec::new();

    // 40 questions: ONE call each (`context_query`, default 1500-token budget).
    for q in QUESTIONS {
        let (t, s) = h.call_local("context_query", json!({"question": q.question}));
        let tokens = est_tokens(&t);
        let correct = score_question(q, &t);
        if !correct {
            eprintln!(
                "MISS {} ({}): used_raw={} notes={} raw_hits={} expected={:?} superseded_old={:?} reply_snippet={}",
                q.id,
                q.category,
                s["used_raw_fallback"],
                s["counts"]["notes"],
                s["counts"]["raw_hits"],
                q.expected_any,
                q.superseded_old,
                &t[..t.len().min(300)]
            );
        }
        q_scores.push(CaseScore {
            id: q.id,
            lang: q.lang,
            category: q.category,
            calls: 1,
            tokens,
            correct,
        });
    }

    // 30 follow-ups: 15 recent never-curated chats should be found directly by
    // ONE `context_start` call; older curated chats use ONE `context_query` call.
    // We count the starting snapshot once per conversation turn (1 call per follow-up).
    let (start_text, start_json) = h.call_local(
        "context_start",
        json!({"budget_tokens": 1500, "recent_limit": 20}),
    );
    let start_tokens = est_tokens(&start_text);
    // Check how many recent chats fit inside the 1,500-token envelope.
    let start_chats = start_json["recent_chats"].as_array().unwrap().len();
    println!(
        "WP45_START_SINGLE_CALL_TOKENS={start_tokens} RECENT_CHATS={start_chats} TOPICS={}",
        start_json["topics"].as_array().unwrap().len()
    );
    assert!(
        start_tokens <= 1500,
        "context_start exceeded 1500 tokens: {start_tokens} (bytes={})",
        start_text.len()
    );
    assert!(
        start_json["notice"]
            .as_str()
            .unwrap()
            .to_ascii_lowercase()
            .contains("not complete"),
        "context_start must not claim completeness"
    );

    for f in FOLLOWUPS {
        let expected_sid = &h.sources_by_id[f.expected_chat_id];
        let in_start = start_text.contains(expected_sid.as_str())
            || start_text
                .to_ascii_lowercase()
                .contains(&f.expected_title.to_ascii_lowercase());
        let (calls, tokens, hit) = if in_start {
            // Amortized 1 call; attribute start_tokens to measure honest per-turn cost.
            (1, start_tokens / 15, true)
        } else {
            let (t, _) = h.call_local("context_query", json!({"question": f.prompt}));
            let found = t.contains(expected_sid.as_str())
                || t.to_ascii_lowercase()
                    .contains(&f.expected_title.to_ascii_lowercase());
            if !found {
                eprintln!(
                    "FOLLOWUP MISS {} ({}): prompt={:?} expected_title={:?}",
                    f.id,
                    if f.curated { "curated" } else { "uncurated" },
                    f.prompt,
                    f.expected_title
                );
            }
            (1, est_tokens(&t), found)
        };
        f_scores.push(CaseScore {
            id: f.id,
            lang: f.lang,
            category: if f.curated { "curated" } else { "uncurated" },
            calls,
            tokens,
            correct: hit,
        });
    }

    let q_correct = q_scores.iter().filter(|s| s.correct).count();
    let q_calls: usize = q_scores.iter().map(|s| s.calls).sum();
    let q_tokens: usize = q_scores.iter().map(|s| s.tokens).sum();
    let f_hit = f_scores.iter().filter(|s| s.correct).count();
    let f_uncurated_hit = f_scores
        .iter()
        .filter(|s| s.category == "uncurated" && s.correct)
        .count();
    let f_calls: usize = f_scores.iter().map(|s| s.calls).sum();
    let f_tokens: usize = f_scores.iter().map(|s| s.tokens).sum();

    let summary = EvalSummary {
        phase: "after_wp45",
        token_counter: "ceil(utf8_bytes / 4) over full MCP content[0].text",
        questions_total: q_scores.len(),
        questions_correct: q_correct,
        questions_calls: q_calls,
        questions_tokens: q_tokens,
        followups_total: f_scores.len(),
        followups_hit: f_hit,
        followups_uncurated_hit: f_uncurated_hit,
        followups_calls: f_calls,
        followups_tokens: f_tokens,
        total_calls: q_calls + f_calls,
        total_tokens: q_tokens + f_tokens,
        questions: q_scores,
        followups: f_scores,
    };

    println!(
        "WP45_AFTER_JSON={}",
        serde_json::to_string_pretty(&summary).unwrap()
    );
    println!("WP45_START_SINGLE_CALL_TOKENS={start_tokens}");
    assert!(
        q_correct >= 31,
        "questions_correct dropped below baseline 31: {q_correct}"
    );
    assert!(f_hit >= 27, "followups_hit below target 27/30: {f_hit}");
}

#[test]
fn wp45_instructions_catalog_parity_and_privacy_and_masking() {
    use abadika_integration::oauth::{
        pkce_s256, AuthorizeRequest, ClientClass, ClientMode, ConsentOutcome, GatewayHost, Limits,
        ManualClock, OAuthCore, TokenRequest,
    };
    use std::sync::Arc;
    use zeroize::Zeroizing;

    let h = EvalHarness::new();

    // Add a newest PRIVATE chat and a chat with synthetic secrets.
    // (Forgotten-chat redaction requires an encrypted vault and is tested
    // end-to-end below under `#[cfg(feature = "vault-mcp")]`.)
    let priv_id = "30000000-0000-4000-8000-000000000001";
    let sec_id = "30000000-0000-4000-8000-000000000003";
    let fake_key = format!("{}{}", "sk-proj-", "AbCdEfGhIjKlMnOpQrStUvWxYz012345");
    for (id, title, ts, text) in [
        (priv_id, "Private Medical Checkup", "2026-12-30T10:00:00Z", "SENTINEL_PRIVATE_9921 blood test results."),
        (sec_id, "Router Setup Notes", "2026-12-28T23:00:00Z", &format!("Key {fake_key} and kata sandi wifi adalah Kopi#Susu99 at http://192.168.1.99/admin ok.")),
    ] {
        h.archive
            .save(Capture {
                schema_version: 1,
                provider: "claude".into(),
                conversation_id: id.into(),
                source_url: format!("https://claude.ai/chat/{id}"),
                title: title.into(),
                conversation_created_at: Some(ts.into()),
                conversation_updated_at: Some(ts.into()),
                captured_at: ts.into(),
                capture_method: "manual-dom".into(),
                completeness: "partial".into(),
                warnings: vec![],
                messages: vec![Message {
                    id: format!("msg-{id}-0"),
                    role: "user".into(),
                    text: text.to_owned(),
                    format: "plain".into(),
                    authored_at: Some(ts.into()),
                    model: None,
                    attachments: vec![],
                }],
            })
            .unwrap();
    }
    let priv_sid = conversation_source_id("claude", priv_id).unwrap();
    let sec_sid = conversation_source_id("claude", sec_id).unwrap();
    h.index.sync(&h.archive, &h.state).unwrap();

    // Also add private chat to bakery topic to verify coverage counts exclude it on cloud.
    h.state
        .add_topic_membership(&NewTopicMembership {
            id: "tm:v1:wp45:priv",
            topic_id: "topic:v1:bakery",
            member_kind: TopicMemberKind::Source,
            member_id: &priv_sid,
            role: TopicMemberRole::Member,
            asserted_by: AssertionSource::User,
            epistemic_origin: "explicit",
            evidence_source_ref: Some(&priv_sid),
            evidence_locator: None,
            confidence: None,
        })
        .unwrap();

    // Mark private chat as private.
    let owner = ClientAuthority::new(&h.state, &h.security);
    owner.set_private_sources(&[priv_sid.clone()], &[]).unwrap();

    // Set up a confirmed cloud client (reads AllExceptPrivate).
    let oauth = OAuthCore::new(
        GatewayHost::parse("machine.example-tailnet.ts.net").unwrap(),
        Arc::new(ManualClock::default()),
        Limits::default(),
    );
    let reg = oauth
        .register_client(
            &h.state,
            &h.security,
            "Claude Web",
            ClientClass::Claude,
            ClientMode::Confidential,
        )
        .unwrap();
    owner.confirm_web_sharing(&reg.record.id, &[], &[]).unwrap();
    let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    let cb = "https://claude.ai/api/mcp/auth_callback";
    let handle = oauth
        .authorize(
            &h.state,
            &h.security,
            &AuthorizeRequest {
                response_type: Some("code".into()),
                client_id: Some(reg.client_id().into()),
                redirect_uri: Some(cb.into()),
                code_challenge: pkce_s256(verifier),
                code_challenge_method: Some("S256".into()),
                ..Default::default()
            },
        )
        .unwrap();
    oauth.approve(&h.state, &h.security, &handle.id).unwrap();
    let ConsentOutcome::Redirect(url) = handle.outcome.borrow().clone() else {
        panic!("expected redirect");
    };
    let code = url
        .split("code=")
        .nth(1)
        .unwrap()
        .split('&')
        .next()
        .unwrap();
    let tokens = oauth
        .token(
            &h.state,
            &h.security,
            &TokenRequest {
                grant_type: Some("authorization_code".into()),
                code: Some(Zeroizing::new(code.into())),
                redirect_uri: Some(cb.into()),
                code_verifier: Some(Zeroizing::new(verifier.into())),
                refresh_token: None,
                resource: None,
                client_id: Some(reg.client_id().into()),
                client_secret: reg.client_secret().map(|s| Zeroizing::new(s.into())),
                basic: None,
            },
        )
        .unwrap();
    let access = tokens.access_token().to_owned();
    let auth = oauth.authenticator(&h.security);
    let core = IntegrationCore::new(&h.archive, &h.index, &h.security);

    // 1. Server instructions identical on local & cloud, legacy & modern.
    let init_local = mcp::dispatch(
        &core,
        &h.state,
        Tier::Local,
        h.local_client.credential(),
        json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":mcp::CLAUDE_LEGACY,"capabilities":{}}}),
        mcp::CLAUDE_LEGACY,
        None,
        None,
    );
    let init_cloud = mcp::dispatch(
        &core,
        &h.state,
        Tier::Cloud(&auth),
        &access,
        json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":mcp::CLAUDE_LEGACY,"capabilities":{}}}),
        mcp::CLAUDE_LEGACY,
        None,
        None,
    );
    let disc_cloud = mcp::dispatch(
        &core,
        &h.state,
        Tier::Cloud(&auth),
        &access,
        json!({"jsonrpc":"2.0","id":1,"method":"server/discover","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":mcp::MODERN,"io.modelcontextprotocol/clientCapabilities":{}}}}),
        mcp::MODERN,
        Some("server/discover"),
        None,
    );
    let local_instr = init_local.body.unwrap()["result"]["instructions"]
        .as_str()
        .unwrap()
        .to_owned();
    let cloud_instr = init_cloud.body.unwrap()["result"]["instructions"]
        .as_str()
        .unwrap()
        .to_owned();
    let disc_instr = disc_cloud.body.unwrap()["result"]["instructions"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(local_instr, mcp::SERVER_INSTRUCTIONS);
    assert_eq!(cloud_instr, mcp::SERVER_INSTRUCTIONS);
    assert_eq!(disc_instr, mcp::SERVER_INSTRUCTIONS);

    // 2. Cloud context_start excludes private & forgotten, masks secrets BEFORE truncation.
    let start_cloud = mcp::dispatch(
        &core,
        &h.state,
        Tier::Cloud(&auth),
        &access,
        json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"context_start","arguments":{"budget_tokens":1500,"recent_limit":20}}}),
        mcp::CLAUDE_LEGACY,
        None,
        None,
    );
    assert_eq!(start_cloud.status, 200, "{:?}", start_cloud.body);
    let start_body = start_cloud.body.unwrap()["result"].clone();
    let start_text = start_body["content"][0]["text"].as_str().unwrap();
    for forbidden in [
        "SENTINEL_PRIVATE_9921",
        "Private Medical Checkup",
        "2026-12-30",
        priv_sid.as_str(),
        "AbCdEfGh",
        "Kopi#Susu99",
        "192.168.1.99",
    ] {
        assert!(
            !start_text.contains(forbidden),
            "cloud context_start leaked {forbidden:?}: {start_text}"
        );
    }
    assert!(start_text.contains("Router Setup Notes") || start_text.contains(sec_sid.as_str()));
    assert!(
        start_body["structuredContent"]["secret_shield"]["masked"]
            .as_u64()
            .unwrap()
            >= 3
    );
    // Bakery total_sources must be 5 on cloud (private chat NOT counted!).
    let bakery_topic = start_body["structuredContent"]["topics"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["topic_slug"] == "bakery")
        .unwrap();
    assert_eq!(
        bakery_topic["total_sources"], 5,
        "private chat leaked into topic count: {bakery_topic}"
    );

    // 3. Local context_start sees the private chat (cloud-only filter).
    let (start_local_text, _) = h.call_local("context_start", json!({"recent_limit": 20}));
    assert!(start_local_text.contains("Private Medical Checkup"));

    // 4. Cloud context_query excludes private/forgotten and masks secrets + strips scores.
    let sentinel_q = "unique_question_never_stored_7741";
    let q_cloud = mcp::dispatch(
        &core,
        &h.state,
        Tier::Cloud(&auth),
        &access,
        json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"context_query","arguments":{"question":"Router Setup Notes wifi"}}}),
        mcp::CLAUDE_LEGACY,
        None,
        None,
    );
    assert_eq!(q_cloud.status, 200);
    let q_body = q_cloud.body.unwrap()["result"].clone();
    let q_text = q_body["content"][0]["text"].as_str().unwrap();
    assert!(!q_text.contains("AbCdEfGh"));
    assert!(!q_text.contains("Kopi#Susu99"));
    assert!(!q_text.contains("192.168.1.99"));
    assert!(!q_text.contains("\"score\":"));
    assert_eq!(
        q_body["structuredContent"]["raw_hits"][0]["origin"],
        "raw_chat"
    );
    assert_eq!(q_body["structuredContent"]["raw_hits"][0]["curated"], false);

    // Asking directly for the private/forgotten chat returns nothing about it.
    let leak_q = mcp::dispatch(
        &core,
        &h.state,
        Tier::Cloud(&auth),
        &access,
        json!({"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"context_query","arguments":{"question":format!("SENTINEL_PRIVATE_9921 SENTINEL_FORGOTTEN_8842 {sentinel_q}")}}}),
        mcp::CLAUDE_LEGACY,
        None,
        None,
    );
    let leak_text = leak_q.body.unwrap()["result"]["content"][0]["text"]
        .as_str()
        .unwrap()
        .to_owned();
    for forbidden in [
        "Private Medical Checkup",
        "SENTINEL_PRIVATE_9921",
        "Forgotten Tax Draft",
        "SENTINEL_FORGOTTEN_8842",
    ] {
        assert!(
            !leak_text.contains(forbidden),
            "cloud context_query leaked {forbidden:?}"
        );
    }

    // 5. Question text is never stored in state.sqlite3.
    let raw_db = std::fs::read(h._dir.path().join("state.sqlite3")).unwrap();
    assert!(
        !raw_db
            .windows(sentinel_q.len())
            .any(|w| w == sentinel_q.as_bytes()),
        "question was persisted in state.sqlite3!"
    );
}

#[test]
fn wp45_9000_chats_full_mcp_note() {
    // Full 9,000-chat SQL/FTS latency is measured in
    // `crates/index-core/tests/wp45_recent_bench.rs` (where `rusqlite` is
    // already a dependency; no new dependency added to `integration-core`).
    // Here we also record end-to-end `mcp::dispatch` latency over the eval corpus.
    let h = EvalHarness::new();
    let mut start_ms = Vec::with_capacity(20);
    let mut query_ms = Vec::with_capacity(20);
    for _ in 0..20 {
        let t0 = std::time::Instant::now();
        let (_, _) = h.call_local("context_start", json!({"recent_limit": 20}));
        start_ms.push(t0.elapsed().as_secs_f64() * 1000.0);

        let t1 = std::time::Instant::now();
        let (_, _) = h.call_local(
            "context_query",
            json!({"question": "Which oven are we buying for the bakery now?"}),
        );
        query_ms.push(t1.elapsed().as_secs_f64() * 1000.0);
    }
    start_ms.sort_by(f64::total_cmp);
    query_ms.sort_by(f64::total_cmp);
    let p95 = |v: &[f64]| {
        v[((v.len() as f64 * 0.95).ceil() as usize)
            .saturating_sub(1)
            .min(v.len() - 1)]
    };
    let t_s = std::time::Instant::now();
    let _ = h
        .state
        .active_context_snapshot(abadika_state::SourceScope::All, 10, 10)
        .unwrap();
    let state_ms = t_s.elapsed().as_secs_f64() * 1000.0;
    let t_i = std::time::Instant::now();
    let _ = h
        .index
        .recent_conversations_scoped(20, &mut |_: &str| Ok(true), abadika_state::SourceScope::All)
        .unwrap();
    let index_ms = t_i.elapsed().as_secs_f64() * 1000.0;
    println!(
        "WP45_DISPATCH_OVERHEAD state_ms={state_ms:.2} index_ms={index_ms:.2} context_start_p95_ms={:.2} context_query_p95_ms={:.2}",
        p95(&start_ms),
        p95(&query_ms)
    );
}

#[cfg(feature = "vault-mcp")]
#[test]
fn wp45_vault_forgotten_and_private_never_leak_on_either_tier() {
    use abadika_index::vault_archive::VaultCaptureStore;
    use abadika_integration::oauth::{
        pkce_s256, AuthorizeRequest, ClientClass, ClientMode, ConsentOutcome, GatewayHost, Limits,
        ManualClock, OAuthCore, TokenRequest,
    };
    use abadika_security::vault::CryptoVault;
    use sha2::{Digest, Sha256};
    use std::sync::Arc;
    use zeroize::Zeroizing;

    let temp = tempfile::tempdir().unwrap();
    let security = SecurityGate::open(temp.path().join("security.json")).unwrap();
    security
        .initialize(b"synthetic-wp45-vault-passphrase")
        .unwrap();
    let lease = security.require_unlocked().unwrap();
    let (vault, _recovery, manifest) = CryptoVault::provision(&security, lease).unwrap();
    let root = temp.path().join("vault");
    manifest.persist_new(&root).unwrap();
    let archive = VaultCaptureStore::open(&root, vault, &security, lease).unwrap();

    let cap = |id: &str, title: &str, ts: &str, text: &str| Capture {
        schema_version: 1,
        provider: "claude".into(),
        conversation_id: id.into(),
        source_url: format!("https://claude.ai/chat/{id}"),
        title: title.into(),
        conversation_created_at: Some(ts.into()),
        conversation_updated_at: Some(ts.into()),
        captured_at: ts.into(),
        capture_method: "manual-dom".into(),
        completeness: "partial".into(),
        warnings: vec![],
        messages: vec![Message {
            id: format!("m-{id}-0"),
            role: "user".into(),
            text: text.into(),
            format: "plain".into(),
            authored_at: Some(ts.into()),
            model: None,
            attachments: vec![],
        }],
    };
    let kept_id = "40000000-0000-4000-8000-000000000001";
    let priv_id = "40000000-0000-4000-8000-000000000002";
    let forg_id = "40000000-0000-4000-8000-000000000003";
    archive
        .save(cap(
            kept_id,
            "Kept Alpha Chat",
            "2026-12-20T10:00:00Z",
            "Visible note about sourdough loaves.",
        ))
        .unwrap();
    archive
        .save(cap(
            priv_id,
            "Private Medical Vault",
            "2026-12-25T10:00:00Z",
            "SENTINEL_VAULT_PRIVATE_5511 medical checkup.",
        ))
        .unwrap();
    archive
        .save(cap(
            forg_id,
            "Forgotten Tax Vault",
            "2026-12-26T10:00:00Z",
            "SENTINEL_VAULT_FORGOTTEN_6622 tax record.",
        ))
        .unwrap();

    let state = archive.open_state_store().unwrap();
    let index = archive.open_index_store().unwrap();
    index
        .sync_vault_with_check(&archive, &state, || Ok(()))
        .unwrap();
    let priv_sid = conversation_source_id("claude", priv_id).unwrap();
    let forg_sid = conversation_source_id("claude", forg_id).unwrap();

    let owner = ClientAuthority::new(&state, &security);
    owner.set_private_sources(&[priv_sid.clone()], &[]).unwrap();
    let admin = owner
        .issue("Vault Admin", &[ClientCapability::Admin])
        .unwrap();
    let admin_hash = format!("{:x}", Sha256::digest(admin.credential().as_bytes()));
    let local = owner
        .issue("Vault Local", &[ClientCapability::Read])
        .unwrap();
    state
        .redact_source(&admin_hash, &forg_sid, "Owner forget")
        .unwrap();
    // Deliberately DO NOT rebuild index first to prove StaleGeneration auto-prune works!

    let oauth = OAuthCore::new(
        GatewayHost::parse("machine.example-tailnet.ts.net").unwrap(),
        Arc::new(ManualClock::default()),
        Limits::default(),
    );
    let reg = oauth
        .register_client(
            &state,
            &security,
            "Claude Web",
            ClientClass::Claude,
            ClientMode::Confidential,
        )
        .unwrap();
    owner.confirm_web_sharing(&reg.record.id, &[], &[]).unwrap();
    let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    let cb = "https://claude.ai/api/mcp/auth_callback";
    let handle = oauth
        .authorize(
            &state,
            &security,
            &AuthorizeRequest {
                response_type: Some("code".into()),
                client_id: Some(reg.client_id().into()),
                redirect_uri: Some(cb.into()),
                code_challenge: pkce_s256(verifier),
                code_challenge_method: Some("S256".into()),
                ..Default::default()
            },
        )
        .unwrap();
    oauth.approve(&state, &security, &handle.id).unwrap();
    let ConsentOutcome::Redirect(url) = handle.outcome.borrow().clone() else {
        panic!()
    };
    let code = url
        .split("code=")
        .nth(1)
        .unwrap()
        .split('&')
        .next()
        .unwrap();
    let tokens = oauth
        .token(
            &state,
            &security,
            &TokenRequest {
                grant_type: Some("authorization_code".into()),
                code: Some(Zeroizing::new(code.into())),
                redirect_uri: Some(cb.into()),
                code_verifier: Some(Zeroizing::new(verifier.into())),
                refresh_token: None,
                resource: None,
                client_id: Some(reg.client_id().into()),
                client_secret: reg.client_secret().map(|s| Zeroizing::new(s.into())),
                basic: None,
            },
        )
        .unwrap();
    let access = tokens.access_token().to_owned();
    let auth = oauth.authenticator(&security);
    let core = IntegrationCore::new_vault(&archive, &index, &security);

    // Local tier: forgotten MUST be absent in context_start & context_query.
    for (tool, args) in [
        ("context_start", json!({"recent_limit": 2})),
        (
            "context_query",
            json!({"question": "Forgotten Tax Vault SENTINEL_VAULT_FORGOTTEN_6622"}),
        ),
    ] {
        let reply = mcp::dispatch(
            &core,
            &state,
            Tier::Local,
            local.credential(),
            json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":tool,"arguments":args}}),
            mcp::CLAUDE_LEGACY,
            None,
            None,
        );
        assert_eq!(reply.status, 200, "{tool}: {:?}", reply.body);
        let text = reply.body.unwrap()["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .to_owned();
        for forbidden in [
            "Forgotten Tax Vault",
            "SENTINEL_VAULT_FORGOTTEN_6622",
            "2026-12-26",
            forg_sid.as_str(),
        ] {
            assert!(
                !text.contains(forbidden),
                "local {tool} leaked {forbidden:?}"
            );
        }
        if tool == "context_start" {
            // Exactly 2 visible chats remain (Kept + Private), so truncated MUST be false!
            let parsed: Value = serde_json::from_str(&text).unwrap();
            assert_eq!(
                parsed["truncated"], false,
                "forgotten chat leaked via truncated flag: {text}"
            );
        }
    }

    // Cloud tier: BOTH forgotten and private MUST be absent; with limit=1 only Kept remains, so truncated MUST be false!
    for (tool, args) in [
        ("context_start", json!({"recent_limit": 1})),
        (
            "context_query",
            json!({"question": "Private Medical Forgotten Tax SENTINEL_VAULT_PRIVATE_5511 SENTINEL_VAULT_FORGOTTEN_6622"}),
        ),
    ] {
        let reply = mcp::dispatch(
            &core,
            &state,
            Tier::Cloud(&auth),
            &access,
            json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":tool,"arguments":args}}),
            mcp::CLAUDE_LEGACY,
            None,
            None,
        );
        assert_eq!(reply.status, 200, "{tool}: {:?}", reply.body);
        let text = reply.body.unwrap()["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .to_owned();
        for forbidden in [
            "Forgotten Tax Vault",
            "SENTINEL_VAULT_FORGOTTEN_6622",
            "2026-12-26",
            forg_sid.as_str(),
            "Private Medical Vault",
            "SENTINEL_VAULT_PRIVATE_5511",
            "2026-12-25",
            priv_sid.as_str(),
        ] {
            assert!(
                !text.contains(forbidden),
                "cloud {tool} leaked {forbidden:?}"
            );
        }
        if tool == "context_start" {
            let parsed: Value = serde_json::from_str(&text).unwrap();
            assert_eq!(parsed["counts"]["recent_chats"], 1);
            assert_eq!(
                parsed["truncated"], false,
                "private/forgotten chat leaked via truncated flag: {text}"
            );
        }
    }
}

#[test]
fn wp45_p1_split_secret_across_chunk_boundary() {
    use abadika_integration::oauth::{
        pkce_s256, AuthorizeRequest, ClientClass, ClientMode, ConsentOutcome, GatewayHost, Limits,
        ManualClock, OAuthCore, TokenRequest,
    };
    use std::sync::Arc;
    use zeroize::Zeroizing;

    let h = EvalHarness::new();
    let tail = "AbCdEfGhIjKlMnOpQrStUvWxYz012345";
    let fake_key = format!("sk-proj-{tail}");
    let pad: String = "log line ".repeat(500).chars().take(4096 - 8).collect();
    let split_key_msg = format!("{pad}{fake_key} end of log");
    let pem_tail = "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQ";
    let pem_pad: String = "pem note ".repeat(500).chars().take(4096 - 10).collect();
    let split_pem_msg = format!(
        "{pem_pad}-----BEGIN PRIVATE KEY-----\n{pem_tail}\n-----END PRIVATE KEY----- after"
    );

    let key_id = "50000000-0000-4000-8000-000000000001";
    let pem_id = "50000000-0000-4000-8000-000000000002";
    for (id, title, ts, text) in [
        (
            key_id,
            "Split Key Chunk Edge",
            "2026-12-30T10:00:00Z",
            split_key_msg,
        ),
        (
            pem_id,
            "Split Pem Chunk Edge",
            "2026-12-30T11:00:00Z",
            split_pem_msg,
        ),
    ] {
        h.archive
            .save(Capture {
                schema_version: 1,
                provider: "claude".into(),
                conversation_id: id.into(),
                source_url: format!("https://claude.ai/chat/{id}"),
                title: title.into(),
                conversation_created_at: Some(ts.into()),
                conversation_updated_at: Some(ts.into()),
                captured_at: ts.into(),
                capture_method: "manual-dom".into(),
                completeness: "partial".into(),
                warnings: vec![],
                messages: vec![Message {
                    id: format!("msg-{id}-0"),
                    role: "user".into(),
                    text,
                    format: "plain".into(),
                    authored_at: Some(ts.into()),
                    model: None,
                    attachments: vec![],
                }],
            })
            .unwrap();
    }
    h.index.sync(&h.archive, &h.state).unwrap();

    let owner = ClientAuthority::new(&h.state, &h.security);
    let oauth = OAuthCore::new(
        GatewayHost::parse("machine.example-tailnet.ts.net").unwrap(),
        Arc::new(ManualClock::default()),
        Limits::default(),
    );
    let reg = oauth
        .register_client(
            &h.state,
            &h.security,
            "Claude Web",
            ClientClass::Claude,
            ClientMode::Confidential,
        )
        .unwrap();
    owner.confirm_web_sharing(&reg.record.id, &[], &[]).unwrap();
    let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    let cb = "https://claude.ai/api/mcp/auth_callback";
    let handle = oauth
        .authorize(
            &h.state,
            &h.security,
            &AuthorizeRequest {
                response_type: Some("code".into()),
                client_id: Some(reg.client_id().into()),
                redirect_uri: Some(cb.into()),
                code_challenge: pkce_s256(verifier),
                code_challenge_method: Some("S256".into()),
                ..Default::default()
            },
        )
        .unwrap();
    oauth.approve(&h.state, &h.security, &handle.id).unwrap();
    let ConsentOutcome::Redirect(url) = handle.outcome.borrow().clone() else {
        panic!("expected redirect");
    };
    let code = url
        .split("code=")
        .nth(1)
        .unwrap()
        .split('&')
        .next()
        .unwrap();
    let tokens = oauth
        .token(
            &h.state,
            &h.security,
            &TokenRequest {
                grant_type: Some("authorization_code".into()),
                code: Some(Zeroizing::new(code.into())),
                redirect_uri: Some(cb.into()),
                code_verifier: Some(Zeroizing::new(verifier.into())),
                refresh_token: None,
                resource: None,
                client_id: Some(reg.client_id().into()),
                client_secret: reg.client_secret().map(|s| Zeroizing::new(s.into())),
                basic: None,
            },
        )
        .unwrap();
    let access = tokens.access_token().to_owned();
    let auth = oauth.authenticator(&h.security);
    let core = IntegrationCore::new(&h.archive, &h.index, &h.security);

    let start = mcp::dispatch(
        &core,
        &h.state,
        Tier::Cloud(&auth),
        &access,
        json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"context_start","arguments":{"recent_limit":20}}}),
        mcp::CLAUDE_LEGACY,
        None,
        None,
    );
    let start_text = start.body.unwrap()["result"]["content"][0]["text"]
        .as_str()
        .unwrap()
        .to_owned();
    assert!(
        !start_text.contains(&tail[..8]),
        "split API key leaked in context_start: {start_text}"
    );
    assert!(
        !start_text.contains(&pem_tail[..12]),
        "split PEM key leaked in context_start: {start_text}"
    );
    assert!(
        start_text.contains("log line"),
        "expected start of message, not tail chunk: {start_text}"
    );

    for q in ["Split Key Chunk Edge", "Split Pem Chunk Edge"] {
        let reply = mcp::dispatch(
            &core,
            &h.state,
            Tier::Cloud(&auth),
            &access,
            json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"context_query","arguments":{"question":q}}}),
            mcp::CLAUDE_LEGACY,
            None,
            None,
        );
        let text = reply.body.unwrap()["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .to_owned();
        assert!(
            !text.contains(&tail[..8]),
            "split API key leaked in context_query({q}): {text}"
        );
        assert!(
            !text.contains(&pem_tail[..12]),
            "split PEM key leaked in context_query({q}): {text}"
        );
    }
}

#[test]
fn wp45_p1_context_start_keeps_notes_topics_and_15_chats() {
    let h = EvalHarness::new();
    for n in [15usize, 18, 20] {
        let (t, j) = h.call_local("context_start", json!({"recent_limit": n}));
        let tokens = est_tokens(&t);
        let notes = j["counts"]["notes"].as_u64().unwrap();
        let topics = j["counts"]["topics"].as_u64().unwrap();
        let chats = j["counts"]["recent_chats"].as_u64().unwrap();
        println!(
            "REV_S limit={n} tokens={tokens} counts={} truncated={}",
            j["counts"], j["truncated"]
        );
        assert!(tokens <= 1500, "limit={n}: tokens {tokens} > 1500");
        assert!(notes >= 3, "limit={n}: expected >= 3 notes, got {notes}");
        assert!(topics >= 4 && topics <= 10, "limit={n}: topics={topics}");
        assert!(
            chats >= 15,
            "limit={n}: expected >= 15 recent chats, got {chats}"
        );
    }
}

#[test]
fn rev45_start_and_heldout() {
    let h = EvalHarness::new();
    let qs: &[(&str, &str)] = &[
        ("How cold is the retard for the country loaf?", "4 degrees"),
        (
            "What is the minimum flour order from the mill?",
            "250 kilogram",
        ),
        (
            "Should the bakery sell focaccia in the afternoon?",
            "focaccia slots",
        ),
        ("How many nights do we stay in the Kyoto hotel?", "5 malam"),
        ("Where could we reserve a kaiseki dinner in Kyoto?", "Gion"),
        (
            "Which meter do we buy for the balcony planters?",
            "digital moisture meter",
        ),
        (
            "Berapa persen pembayaran klien yang disisihkan untuk dana darurat?",
            "20 persen",
        ),
        ("Tagihan listrik bulanan dipindahkan ke mana?", "autodebet"),
        (
            "Berapa perusahaan asuransi rumah yang dimintai penawaran?",
            "dua perusahaan",
        ),
        ("Kapan tiket kereta ke Kyoto dipesan?", "tiga minggu"),
        (
            "What grind setting worked for the Ethiopian coffee?",
            "15.5",
        ),
        ("Balm ratio for the maple cutting board?", "4 to 1"),
    ];
    let mut ok = 0usize;
    let mut tokens = 0usize;
    for (q, want) in qs {
        let (t, j) = h.call_local("context_query", json!({"question": q}));
        tokens += est_tokens(&t);
        let hit = t.to_ascii_lowercase().contains(&want.to_ascii_lowercase());
        ok += hit as usize;
        println!(
            "REV_Q ok={hit} raw={} notes={} hits={} tok={} :: {q}",
            j["used_raw_fallback"],
            j["counts"]["notes"],
            j["counts"]["raw_hits"],
            est_tokens(&t)
        );
    }
    println!("REV_TOTAL {ok}/{} tokens={tokens}", qs.len());
    assert_eq!(ok, qs.len(), "held-out questions missed: {ok}/{}", qs.len());
}

#[test]
fn wp45_r2_tool_texts_document_p_and_ps_provenance() {
    for (tier, list) in [("local", mcp::catalog()), ("cloud", mcp::cloud_catalog())] {
        for tool_name in ["context_start", "context_query"] {
            let tool = list
                .iter()
                .find(|t| t["name"].as_str() == Some(tool_name))
                .unwrap_or_else(|| panic!("{tier} catalog missing {tool_name}"));
            let desc = tool["description"].as_str().unwrap();
            assert!(
                desc.contains("_mp_boundary.provenance")
                    && desc.contains("p and ps")
                    && desc.contains("source_id"),
                "{tier} {tool_name} description must explain p/ps -> _mp_boundary.provenance: {desc}"
            );
        }
    }
}

#[test]
fn wp45_r2_single_word_question_includes_raw_chats() {
    let h = EvalHarness::new();
    for q in ["Kyoto?", "oven"] {
        let found = h
            .state
            .search_curated_context(q, None, abadika_state::SourceScope::All, 3)
            .unwrap();
        assert!(
            !found.strong_match,
            "single content-word question {q:?} must not set strong_match"
        );
        let (_, j) = h.call_local("context_query", json!({"question": q}));
        assert_eq!(
            j["used_raw_fallback"], true,
            "single content-word question {q:?} must keep raw chat fallback on"
        );
        assert!(
            j["counts"]["raw_hits"].as_u64().unwrap_or(0) > 0,
            "single content-word question {q:?} returned no raw hits: {j}"
        );
    }
}

#[test]
fn wp45_r2_component_timing_breakdown() {
    let h = EvalHarness::new();
    let sample_sources: Vec<String> = h.sources_by_id.values().take(25).cloned().collect();
    let sample_len = sample_sources.len();

    let t_one = std::time::Instant::now();
    for s in &sample_sources {
        let _ = h.state.source_is_redacted(s).unwrap();
    }
    let per_source_redacted_ms = t_one.elapsed().as_secs_f64() * 1000.0;

    let t_bulk = std::time::Instant::now();
    let _ = h.state.redacted_source_ids().unwrap();
    let bulk_redacted_ms = t_bulk.elapsed().as_secs_f64() * 1000.0;

    let t_state = std::time::Instant::now();
    let _ = h
        .state
        .active_context_snapshot(abadika_state::SourceScope::All, 10, 6)
        .unwrap();
    let state_ms = t_state.elapsed().as_secs_f64() * 1000.0;

    let t_idx_auth = std::time::Instant::now();
    let mut auth_vis = abadika_index::AuthorityVisibility(&h.state);
    let _ = h
        .index
        .recent_conversations_scoped(20, &mut auth_vis, abadika_state::SourceScope::All)
        .unwrap();
    let idx_auth_ms = t_idx_auth.elapsed().as_secs_f64() * 1000.0;

    let t_audit = std::time::Instant::now();
    h.state
        .audit_client_read(Some(&h.local_client.client.id), "read_attempt")
        .unwrap();
    h.state
        .audit_client_read(Some(&h.local_client.client.id), "read_completed")
        .unwrap();
    let audit_two_ms = t_audit.elapsed().as_secs_f64() * 1000.0;

    let mut start_ms = Vec::with_capacity(20);
    for _ in 0..20 {
        let t0 = std::time::Instant::now();
        let (_, _) = h.call_local("context_start", json!({"recent_limit": 20}));
        start_ms.push(t0.elapsed().as_secs_f64() * 1000.0);
    }
    start_ms.sort_by(f64::total_cmp);
    let p95 = start_ms[((start_ms.len() as f64 * 0.95).ceil() as usize)
        .saturating_sub(1)
        .min(start_ms.len() - 1)];
    println!(
        "WP45_R2_TIMING per_src_redacted_{sample_len}_ms={per_source_redacted_ms:.2} bulk_redacted_ms={bulk_redacted_ms:.2} state_ms={state_ms:.2} idx_auth_ms={idx_auth_ms:.2} audit_two_ms={audit_two_ms:.2} context_start_p95_ms={p95:.2}"
    );
}

#[test]
#[ignore = "heavy synthetic 9,000-chat + 500-note release benchmark"]
fn wp45_r2_bench_9000_chats_500_notes_dispatch() {
    use abadika_state::SourceDescriptor;
    let dir = tempfile::tempdir().unwrap();
    let archive = ArchiveStore::open(dir.path().join("archive-v1")).unwrap();
    let state = StateStore::open(dir.path().join("state.sqlite3")).unwrap();
    let index = IndexStore::open(dir.path().join("index.sqlite3")).unwrap();
    let security = SecurityGate::open(dir.path().join("security.json")).unwrap();
    security
        .initialize(b"synthetic-wp45-9000-passphrase")
        .unwrap();

    // Seed 9,000 synthetic chats across 3 providers.
    let mut seed_sources = Vec::with_capacity(20);
    for i in 0..9_000usize {
        let provider = match i % 3 {
            0 => "chatgpt",
            1 => "claude",
            _ => "gemini",
        };
        let day = (i % 28) + 1;
        let month = ((i / 28) % 12) + 1;
        let hour = i % 24;
        let minute = i % 60;
        let captured_at = format!("2026-{month:02}-{day:02}T{hour:02}:{minute:02}:00Z");
        let conv_id = format!("30000000-0000-4000-8000-{i:012}");
        let url = match provider {
            "chatgpt" => format!("https://chatgpt.com/c/{conv_id}"),
            "claude" => format!("https://claude.ai/chat/{conv_id}"),
            _ => format!("https://gemini.google.com/app/{conv_id}"),
        };
        let text = if i == 4500 {
            "Cobalt lantern hydration target is 78 percent for the sourdough batch."
        } else {
            "Synthetic routine planning note for the current workspace."
        };
        archive
            .save(Capture {
                schema_version: 1,
                provider: provider.to_owned(),
                conversation_id: conv_id.clone(),
                source_url: url,
                title: format!("Synthetic chat {i}"),
                conversation_created_at: Some(captured_at.clone()),
                conversation_updated_at: Some(captured_at.clone()),
                captured_at,
                capture_method: "manual-dom".to_owned(),
                completeness: "partial".to_owned(),
                warnings: vec![],
                messages: vec![Message {
                    id: format!("m-{i}-0"),
                    role: "user".to_owned(),
                    text: text.to_owned(),
                    format: "plain".to_owned(),
                    authored_at: None,
                    model: None,
                    attachments: vec![],
                }],
            })
            .unwrap();
        if i < 20 {
            let sid = conversation_source_id(provider, &conv_id).unwrap();
            seed_sources.push((sid, conv_id, provider));
        }
    }
    index.sync(&archive, &state).unwrap();

    // Seed 20 topics and 500 curated notes (25 per topic).
    for (t, (sid, conv_id, provider)) in seed_sources.iter().enumerate() {
        let ns = match *provider {
            "chatgpt" => "mind-place-chatgpt-archive-v1",
            "claude" => "mind-place-claude-archive-v1",
            _ => "mind-place-gemini-archive-v1",
        };
        let reg = state
            .register_source(&SourceDescriptor {
                provider,
                source_namespace: ns,
                source_kind: "conversation",
                key: abadika_state::SourceKey::External(conv_id),
            })
            .unwrap();
        assert_eq!(&reg, sid);
        let tid = format!("topic:v1:b9k-{t:02}");
        let slug = format!("b9k-{t:02}");
        state
            .create_topic(&NewTopic {
                id: &tid,
                slug: &slug,
                name: &format!("Bench Topic {t:02}"),
                parent_topic_id: None,
                is_project: false,
                work_status: None,
                description: None,
            })
            .unwrap();
        state
            .add_topic_membership(&NewTopicMembership {
                id: &format!("tm:v1:b9k:{t:02}"),
                topic_id: &tid,
                member_kind: TopicMemberKind::Source,
                member_id: sid,
                role: TopicMemberRole::Member,
                asserted_by: AssertionSource::User,
                epistemic_origin: "explicit",
                evidence_source_ref: Some(sid),
                evidence_locator: None,
                confidence: None,
            })
            .unwrap();
        let gen_id = format!("gen:v1:b9k-{t:02}");
        state
            .create_staged_generation(&abadika_state::NewCurationGeneration {
                id: &gen_id,
                topic_id: &tid,
                run_id: &gen_id,
                profile: CurationProfile::Detailed,
                asserted_by: AssertionSource::Model,
                model_id: Some("synthetic-bench"),
                base_generation_id: None,
            })
            .unwrap();
        let mut records = Vec::with_capacity(25);
        for n in 0..25usize {
            let quote = "Synthetic routine planning note for the current workspace.";
            records.push(CnfRecord::Upsert {
                key: format!("{slug}/decision/note-{n:02}"),
                kind: CuratedNodeKind::Decision,
                base_rev: 0,
                title: format!("Bench {t} decision {n}"),
                summary: format!("Summary for topic {t} note {n}."),
                body: None,
                attrs: Default::default(),
                aliases: vec![],
                evidence: vec![EvidenceSpan {
                    src: sid.clone(),
                    msg: 0,
                    span: [0, quote.len() as i64],
                    sha: sha256_span_digest(quote),
                    quote: Some(quote.to_owned()),
                }],
                confidence: Some(0.9),
            });
        }
        state
            .append_staged_ops(&gen_id, "shard-00", &records)
            .unwrap();
        state.publish_generation(&gen_id).unwrap();
    }

    let issued = ClientAuthority::new(&state, &security)
        .issue("Bench Local", &[ClientCapability::Read])
        .unwrap();
    let core = IntegrationCore::new(&archive, &index, &security);
    let mut start_ms = Vec::with_capacity(25);
    let mut query_ms = Vec::with_capacity(25);
    let mut state_ms = Vec::with_capacity(25);
    let mut idx_ms = Vec::with_capacity(25);
    for i in 0..25usize {
        let ts = std::time::Instant::now();
        let _ = state
            .active_context_snapshot(abadika_state::SourceScope::All, 10, 6)
            .unwrap();
        state_ms.push(ts.elapsed().as_secs_f64() * 1000.0);

        let ti = std::time::Instant::now();
        let mut vis = abadika_index::AuthorityVisibility(&state);
        let _ = index
            .recent_conversations_scoped(20, &mut vis, abadika_state::SourceScope::All)
            .unwrap();
        idx_ms.push(ti.elapsed().as_secs_f64() * 1000.0);

        let t0 = std::time::Instant::now();
        let r0 = mcp::dispatch(
            &core,
            &state,
            Tier::Local,
            issued.credential(),
            json!({"jsonrpc":"2.0","id":i,"method":"tools/call","params":{"name":"context_start","arguments":{"recent_limit":20}}}),
            mcp::CLAUDE_LEGACY,
            None,
            None,
        );
        start_ms.push(t0.elapsed().as_secs_f64() * 1000.0);
        assert_eq!(r0.status, 200, "context_start failed: {:?}", r0.body);

        let t1 = std::time::Instant::now();
        let r1 = mcp::dispatch(
            &core,
            &state,
            Tier::Local,
            issued.credential(),
            json!({"jsonrpc":"2.0","id":i + 100,"method":"tools/call","params":{"name":"context_query","arguments":{"question":"cobalt lantern hydration target"}}}),
            mcp::CLAUDE_LEGACY,
            None,
            None,
        );
        query_ms.push(t1.elapsed().as_secs_f64() * 1000.0);
        assert_eq!(r1.status, 200, "context_query failed: {:?}", r1.body);
    }
    let p95 = |v: &mut Vec<f64>| {
        v.sort_by(f64::total_cmp);
        v[((v.len() as f64 * 0.95).ceil() as usize)
            .saturating_sub(1)
            .min(v.len() - 1)]
    };
    println!(
        "WP45_R2_BENCH_9000_500 state_p95_ms={:.2} index_p95_ms={:.2} dispatch_start_p95_ms={:.2} dispatch_query_p95_ms={:.2}",
        p95(&mut state_ms),
        p95(&mut idx_ms),
        p95(&mut start_ms),
        p95(&mut query_ms)
    );
}
