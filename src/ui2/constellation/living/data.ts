/**
 * MP-WP43: the data of the living map, as `read_living_map` answers it. Column
 * `i` of every array is one chat; newest first. Nothing here draws or places.
 */
export const LIVING_MAP_MAX_CHATS = 100_000;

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
}

function strings(value: unknown, length: number): string[] {
  if (!Array.isArray(value) || value.length !== length || !value.every((entry) => typeof entry === "string")) {
    throw new Error("living map: bad column");
  }
  return value as string[];
}

function numbers(value: unknown, length: number, max: number): number[] {
  if (!Array.isArray(value) || value.length !== length ||
      !value.every((entry) => Number.isInteger(entry) && (entry as number) >= 0 && (entry as number) <= max)) {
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
  return {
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
  chats.count = 0;
  chats.total = 0;
}
