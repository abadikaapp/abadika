/**
 * MP-WP43: the generator of the visual reference
 * (docs/ui/evidence/living-constellation/index.html) as shared test data for
 * WP43 to WP49. Same seed, same random sequence, same 9,000 chats, topics,
 * states and links. Everything here is invented. Do not "improve" it: the
 * pictures and the tests compare against the prototype.
 */
export const FIXTURE_CHATS = 9_000;

export type FixtureState = "raw" | "live" | "part" | "dead";
export type FixtureOrigin = "chat" | "file" | "note";
export type FixtureLinkKind = "related" | "continues" | "replaced" | "supports" | "conflicts";

export interface FixtureChat {
  id: string;
  title: string;
  /** Product name as the prototype shows it. */
  app: string;
  dateMs: number;
  /** Index into `topics`, or -1 for a chat nobody curated. */
  topic: number;
  state: FixtureState;
  origin: FixtureOrigin;
}

export interface FixtureTopic {
  name: string;
  /** Chat indexes, newest first. */
  members: number[];
  /** Place of the topic in the prototype: distance and angle. */
  distance: number;
  angle: number;
}

export interface LivingMapFixture {
  /** Newest first, like `read_living_map`. */
  chats: FixtureChat[];
  topics: FixtureTopic[];
  links: { from: number; to: number; kind: FixtureLinkKind }[];
}

const SUNS = 128;
const TILT = 0.74;
const T0 = Date.UTC(2026, 11, 31);
const TOPIC_NAMES = ["Aplikasi kasir", "Renovasi dapur", "Belajar Rust", "Rencana Jepang", "Skripsi", "Kebun balkon", "Podcast mingguan", "Pajak usaha", "Toko daring", "Riset pasar", "Anggaran rumah", "Game kecil", "Tesis adik", "Resep mingguan", "Desain logo", "Robot Telegram", "Catatan rapat", "Terjemahan", "Foto keluarga", "Latihan wawancara"];
const VERBS = ["Bandingkan pilihan", "Rapikan daftar", "Kenapa gagal", "Susun jadwal", "Perbaiki kesalahan", "Hitung biaya", "Tanya cepat", "Ringkas catatan", "Pilih bahan", "Rancang ulang"];
const THINGS = ["untuk minggu ini", "versi kedua", "sebelum rapat", "dengan anggaran kecil", "bagian terakhir", "untuk pemula", "setelah revisi", "yang tersisa"];
const APPS = ["Claude", "ChatGPT", "Gemini", "Claude Code"];
const STATES: FixtureState[] = ["raw", "live", "part", "dead"];
const ORIGINS: FixtureOrigin[] = ["chat", "file", "note"];
const LINKS: FixtureLinkKind[] = ["related", "continues", "replaced", "supports", "conflicts"];
const [LIVE, PART, DEAD] = [1, 2, 3];

export function livingMapFixture(count = FIXTURE_CHATS, full = false): LivingMapFixture {
  let seed = 7;
  const rnd = (): number => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  // The prototype numbers chats from SUNS upwards, oldest first.
  const end = count + SUNS;
  const rankR = (i: number): number => 11.5 * Math.sqrt(count) * Math.pow((count - 1 - (i - SUNS)) / count, 0.68);
  const rmax = rankR(SUNS);
  const topics: { name: string; R: number; A: number; ext: number; mem: number[] }[] = [];
  const links: [number, number, number][] = [];
  const meta = new Map<number, { topic: number; state: number; src: number }>();
  const link = (a: number, b: number, k: number): void => {
    if (a !== b) links.push([a, b, k]);
  };

  for (let i = SUNS; i < end; i += 1) {
    // Angle, paper-pile place and point size: drawn to keep the sequence.
    for (let k = 0; k < 6; k += 1) rnd();
  }

  function addTopic(name: string, size: number, k: number): void {
    const from = SUNS + Math.floor((count - 1) * (full ? rnd() * 0.6 : 0.05 + 0.55 * rnd()));
    const span = Math.max(size * 3, Math.floor(count * 0.4));
    const mem: number[] = [];
    let guard = 0;
    while (mem.length < size && guard++ < 9999) {
      const i = Math.min(end - 2, from + Math.floor(rnd() * span));
      if (!meta.has(i)) {
        meta.set(i, { topic: k, state: LIVE, src: 0 });
        mem.push(i);
      }
    }
    mem.sort((a, b) => b - a);
    const ext = 16 + 8.5 * Math.sqrt(size);
    let best: { g: number; R: number; A: number } | null = null;
    for (let q = 0; q < (full ? 900 : 220); q += 1) {
      const R = Math.min(rmax * (full ? 1.35 : 0.9), Math.max(ext + 22, rankR(mem[0]!)) * (1 + q / (full ? 420 : 130)));
      const a = rnd() * 6.2832;
      const x = R * Math.cos(a);
      const y = R * Math.sin(a);
      let g = 1e9;
      for (const o of topics) g = Math.min(g, Math.hypot(x - o.R * Math.cos(o.A), y - o.R * Math.sin(o.A)) - o.ext - ext);
      if (!best || g > best.g) best = { g, R, A: a };
      if (g > 16) break;
    }
    topics.push({ name, R: best!.R, A: best!.A, ext, mem });
    mem.forEach((i, j) => {
      const state = j > 2 && rnd() < 0.2 ? DEAD : rnd() < 0.2 ? PART : LIVE;
      const m = meta.get(i)!;
      m.state = state;
      m.src = state === DEAD ? 0 : ((q: number) => (q < 0.1 ? 1 : q < 0.2 ? 2 : 0))(rnd());
      rnd(); // orbit radius
      rnd(); // orbit angle
      if (state !== DEAD) rnd(); // point size
      rnd(); // paper rotation
      if (j) {
        const parent = mem[Math.floor(rnd() * j)]!;
        const to = state === DEAD ? mem[Math.floor(rnd() * 3)]! : parent;
        link(i, to, state === DEAD ? 2 : [0, 0, 0, 1, 1, 3, 3, 4][Math.floor(rnd() * 8)]!);
      }
      if (rnd() < 0.25 && j > 2) link(i, mem[Math.floor(rnd() * j)]!, 0);
    });
    if (topics.length > 1 && mem.length) {
      for (let q = 0; q < 2; q += 1) {
        const o = topics[Math.floor(rnd() * (topics.length - 1))]!;
        if (o.mem.length) link(mem[Math.floor(rnd() * mem.length)]!, o.mem[Math.floor(rnd() * o.mem.length)]!, 0);
      }
    }
  }

  const many = full ? 100 : count > 3000 ? 20 : 8;
  for (let k = 0; k < many; k += 1) {
    const size = full
      ? Math.floor((count * 0.9) / many * (0.5 + rnd()))
      : Math.min(12 + Math.floor(rnd() * (count > 3000 ? 60 : 26)), Math.floor(count / 14));
    addTopic(TOPIC_NAMES[k] || `Topik ${k + 1}`, size, k);
  }

  const index = (i: number): number => end - 1 - i; // newest first
  const chats: FixtureChat[] = [];
  for (let i = end - 1; i >= SUNS; i -= 1) {
    const m = meta.get(i);
    chats.push({
      id: `chat-${String(i).padStart(6, "0")}`,
      title: `${VERBS[(i * 7) % 10]} ${THINGS[(i * 13) % 8]}`,
      app: APPS[(i * 3) % 4]!,
      dateMs: Math.trunc(T0 - 864e5 * 900 * Math.pow(1 - (i - SUNS) / (count - 1), 1.3)),
      topic: m ? m.topic : -1,
      state: STATES[m ? m.state : 0]!,
      origin: ORIGINS[m ? m.src : 0]!,
    });
  }
  return {
    chats,
    topics: topics.map((t) => ({ name: t.name, members: t.mem.map(index), distance: t.R, angle: t.A })),
    links: links.map(([a, b, k]) => ({ from: index(a), to: index(b), kind: LINKS[k]! })),
  };
}

const PROVIDERS: Record<string, string> = { Claude: "claude", ChatGPT: "chatgpt", Gemini: "gemini", "Claude Code": "claude-code" };

/** The answer `read_living_map` would give for this data. */
export function livingMapColumns(fixture: LivingMapFixture = livingMapFixture()) {
  const apps: string[] = [];
  const app = fixture.chats.map((chat) => {
    const name = PROVIDERS[chat.app]!;
    if (!apps.includes(name)) apps.push(name);
    return apps.indexOf(name);
  });
  return {
    total: fixture.chats.length,
    apps,
    ids: fixture.chats.map((chat) => chat.id),
    titles: fixture.chats.map((chat) => chat.title),
    app,
    date_ms: fixture.chats.map((chat) => chat.dateMs),
    // Every 97th chat has no date of its own, and every 53rd is private.
    date_source: fixture.chats.map((_, i) => (i % 97 === 5 ? 0 : 2)),
    private: fixture.chats.map((_, i) => (i % 53 === 7 ? 1 : 0)),
    topic: fixture.chats.map((chat) => chat.topic),
    state: fixture.chats.map((chat) => STATES.indexOf(chat.state)),
    topic_keys: fixture.topics.map((topic) => topic.name.toLowerCase().replaceAll(" ", "-")),
    topic_names: fixture.topics.map((topic) => topic.name),
    topic_order: fixture.topics.map((_, i) => i),
    topic_parent: fixture.topics.map(() => -1),
    link_from: fixture.links.map((link) => link.from),
    link_to: fixture.links.map((link) => link.to),
    link_kind: fixture.links.map((link) => LINKS.indexOf(link.kind)),
  };
}
