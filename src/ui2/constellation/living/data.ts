/**
 * MP-WP43 and WP44: the data of the living map, as `read_living_map` answers it.
 * Column `i` of every chat array is one chat; newest first. Topics and lines
 * come from the curated notes. Nothing here draws or places.
 */
export const LIVING_MAP_MAX_CHATS = 100_000;

export const LIVING_MAP_MAX_TOPICS = 1_000;
export const LIVING_MAP_MAX_LINKS = 100_000;

/** What a chat's notes say about it. */
export const STATE_UNCURATED = 0;
export const STATE_LIVE = 1;
export const STATE_PARTLY_REPLACED = 2;
export const STATE_REPLACED = 3;

/** The kinds of line, in the order of the wire. */
export const LINK_RELATED = 0;
export const LINK_CONTINUES = 1;
export const LINK_REPLACED = 2;
export const LINK_SUPPORTS = 3;
export const LINK_CONFLICTS = 4;

export type DateSource = 0 | 1 | 2 | 3; // saved, provider update, newest message, provider creation

export interface LivingChats {
  /** Visible chats before the cap. */
  total: number;
  count: number;
  apps: string[];
  ids: string[];
  titles: string[];
  app: Uint16Array;
  dateMs: Float64Array;
  dateSource: Uint8Array;
  private: Uint8Array;
  /** Per chat: its topic, or -1 without notes. */
  topic: Int32Array;
  state: Uint8Array;
  topics: LivingTopics;
  links: LivingLinks;
}

/** Topics, oldest first. */
export interface LivingTopics {
  /** A stable key that is hashed for the place and never shown. */
  keys: string[];
  names: string[];
  /** Place among all topics ever published; drives the colour. */
  order: Uint32Array;
  /** The topic it sits under, or -1. */
  parent: Int32Array;
}

/** Lines between points. An end from `count` upwards is topic `end - count`. */
export interface LivingLinks {
  from: Uint32Array;
  to: Uint32Array;
  kind: Uint8Array;
}

function strings(value: unknown, length: number): string[] {
  if (!Array.isArray(value) || value.length !== length || !value.every((entry) => typeof entry === "string")) {
    throw new Error("living map: bad column");
  }
  return value as string[];
}

function numbers(value: unknown, length: number, max: number, min = 0): number[] {
  if (!Array.isArray(value) || value.length !== length ||
      !value.every((entry) => Number.isInteger(entry) && (entry as number) >= min && (entry as number) <= max)) {
    throw new Error("living map: bad column");
  }
  return value as number[];
}

/** Checks the answer completely before anything is placed or drawn. */
export function asLivingChats(value: unknown): LivingChats {
  const raw = (value ?? {}) as Record<string, unknown>;
  const ids = Array.isArray(raw.ids) ? raw.ids : null;
  if (!ids || ids.length > LIVING_MAP_MAX_CHATS) throw new Error("living map: bad column");
  const count = ids.length;
  const apps = Array.isArray(raw.apps) ? strings(raw.apps, raw.apps.length) : strings(null, 0);
  const dateMs = raw.date_ms;
  if (!Array.isArray(dateMs) || dateMs.length !== count || !dateMs.every((entry) => Number.isFinite(entry))) {
    throw new Error("living map: bad column");
  }
  const names = Array.isArray(raw.topic_names) ? raw.topic_names : null;
  const froms = Array.isArray(raw.link_from) ? raw.link_from : null;
  if (!names || names.length > LIVING_MAP_MAX_TOPICS || !froms || froms.length > LIVING_MAP_MAX_LINKS) {
    throw new Error("living map: bad column");
  }
  const topics = names.length;
  const ends = count + topics - 1;
  return {
    topic: Int32Array.from(numbers(raw.topic, count, topics - 1, -1)),
    state: Uint8Array.from(numbers(raw.state, count, 3)),
    topics: {
      keys: strings(raw.topic_keys, topics),
      names: strings(names, topics),
      order: Uint32Array.from(numbers(raw.topic_order, topics, 0xffffffff)),
      parent: Int32Array.from(numbers(raw.topic_parent, topics, topics - 1, -1)),
    },
    links: {
      from: Uint32Array.from(numbers(froms, froms.length, ends)),
      to: Uint32Array.from(numbers(raw.link_to, froms.length, ends)),
      kind: Uint8Array.from(numbers(raw.link_kind, froms.length, LINK_CONFLICTS)),
    },
    total: Number.isInteger(raw.total) && (raw.total as number) >= count ? (raw.total as number) : count,
    count,
    apps,
    ids: strings(raw.ids, count),
    titles: strings(raw.titles, count),
    app: Uint16Array.from(numbers(raw.app, count, Math.max(0, apps.length - 1))),
    dateMs: Float64Array.from(dateMs as number[]),
    dateSource: Uint8Array.from(numbers(raw.date_source, count, 3)),
    private: Uint8Array.from(numbers(raw.private, count, 1)),
  };
}

export interface LivingNote {
  kind: string;
  title: string;
  summary: string;
  why: string | null;
  superseded: boolean;
  replacedBy: string | null;
  quotes: string[];
}

/** What a card shows from the curated notes (`read_living_card`, `read_living_topic`). */
export interface LivingCardData {
  notes: LivingNote[];
  /** Notes before the limit. */
  total: number;
  notCurated: number;
}

export function asLivingCard(value: unknown): LivingCardData {
  const raw = (value ?? {}) as Record<string, unknown>;
  const text = (entry: unknown): string | null => (typeof entry === "string" && entry ? entry : null);
  const count = (entry: unknown): number => (Number.isInteger(entry) && (entry as number) > 0 ? (entry as number) : 0);
  if (!Array.isArray(raw.notes)) throw new Error("living map: bad card");
  const notes = raw.notes.map((entry): LivingNote => {
    const note = (entry ?? {}) as Record<string, unknown>;
    if (typeof note.title !== "string") throw new Error("living map: bad card");
    return {
      kind: String(note.kind),
      title: note.title,
      summary: text(note.summary) ?? "",
      why: text(note.why),
      superseded: note.superseded === true,
      replacedBy: text(note.replaced_by),
      quotes: Array.isArray(note.quotes) ? note.quotes.filter((q): q is string => typeof q === "string") : [],
    };
  });
  return { notes, total: Math.max(notes.length, count(raw.total)), notCurated: count(raw.not_curated) };
}

/** Takes every title and id out of memory (Lock, leaving the page). */
export function wipeLivingChats(chats: LivingChats): void {
  chats.titles.fill("");
  chats.ids.fill("");
  chats.titles.length = 0;
  chats.ids.length = 0;
  chats.apps.length = 0;
  chats.dateMs.fill(0);
  chats.dateSource.fill(0);
  chats.private.fill(0);
  chats.app.fill(0);
  chats.topic.fill(0);
  chats.state.fill(0);
  chats.topics.names.fill("");
  chats.topics.keys.fill("");
  chats.topics.names.length = 0;
  chats.topics.keys.length = 0;
  chats.topics.order.fill(0);
  chats.topics.parent.fill(0);
  chats.links.from.fill(0);
  chats.links.to.fill(0);
  chats.links.kind.fill(0);
  chats.count = 0;
  chats.total = 0;
}
