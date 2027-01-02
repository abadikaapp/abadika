/**
 * MP-WP43 and WP44: the cards of the map. A chat's card has what applies now,
 * why, open questions, tasks, its connections in words, every note's quote one
 * click away, then "Show full chat". A topic's card has what applies now, how
 * many chats it holds and how many are not curated.
 */
import { displayTitle } from "../../chats/display-text.js";
import { providerName } from "../../chats/format.js";
import type { Ui2I18nController, Ui2TranslationKey } from "../../i18n/index.js";
import { createUi2Button, createUi2Tag } from "../../ui-kit/index.js";
import {
  LINK_CONFLICTS, LINK_CONTINUES, LINK_RELATED, LINK_REPLACED, LINK_SUPPORTS, STATE_PARTLY_REPLACED,
  STATE_REPLACED, STATE_UNCURATED, type LivingCardData, type LivingChats, type LivingNote,
} from "./data.js";

/** Connections listed on a card before the rest are only counted. */
const LINKS_SHOWN = 8;

const DATE_KEYS = [
  "livingMap.date.saved",
  "livingMap.date.updated",
  "livingMap.date.message",
  "livingMap.date.created",
] as const;

/** The notes of a card, or how far reading them has come. */
export type CardNotes = LivingCardData | "loading" | "failed";

export interface CardActions {
  close(): void;
  /** Opens the card of another point (a chat or a topic's sun). */
  go(node: number): void;
}

/** Product names are not translated. */
export function appName(provider: string): string {
  return provider === "claude-code" ? "Claude Code" : providerName(provider);
}

export function chatTitle(i18n: Ui2I18nController, chats: LivingChats, node: number): string {
  return displayTitle(chats.titles[node] ?? "", chats.apps[chats.app[node]!] ?? "") || i18n.t("arch.untitled");
}

export function chatDate(i18n: Ui2I18nController, chats: LivingChats, node: number): string {
  return i18n.t(DATE_KEYS[chats.dateSource[node]!] ?? DATE_KEYS[0], {
    date: i18n.formatDate(chats.dateMs[node]!, "medium"),
  });
}

/** The name of any point: a chat's title, or a topic's name. */
export function pointName(i18n: Ui2I18nController, chats: LivingChats, node: number): string {
  return node >= chats.count ? (chats.topics.names[node - chats.count] ?? "") : chatTitle(i18n, chats, node);
}

function element<K extends keyof HTMLElementTagNameMap>(
  doc: Document, tag: K, className: string, text?: string,
): HTMLElementTagNameMap[K] {
  const made = doc.createElement(tag);
  made.className = className;
  if (text !== undefined) made.textContent = text;
  return made;
}

function frame(doc: Document, i18n: Ui2I18nController, label: Ui2TranslationKey, name: string, close: () => void) {
  const card = element(doc, "aside", "ui2-living-card");
  card.setAttribute("aria-label", i18n.t(label));
  const head = element(doc, "div", "ui2-living-card-head");
  const title = element(doc, "h2", "ui2-h2", name);
  title.tabIndex = -1;
  head.append(title, createUi2Button(doc, {
    label: i18n.t("livingMap.card.close"), variant: "ghost", size: "sm", onClick: close,
  }));
  const body = element(doc, "div", "ui2-living-card-body");
  card.append(head, body);
  return { card, body };
}

const subhead = (doc: Document, i18n: Ui2I18nController, key: Ui2TranslationKey) =>
  element(doc, "h3", "ui2-living-subhead", i18n.t(key));

/** One note: its words, and its quotes one click away. */
function noteItem(doc: Document, i18n: Ui2I18nController, note: LivingNote): HTMLLIElement {
  const item = element(doc, "li", "ui2-living-note");
  item.append(element(doc, "p", note.superseded ? "ui2-living-old" : "ui2-living-note-title", note.title));
  if (note.summary && !note.superseded) item.append(element(doc, "p", "ui2-living-meta", note.summary));
  if (note.replacedBy) {
    item.append(element(doc, "p", "ui2-living-meta", i18n.t("livingMap.card.replacedBy", { title: note.replacedBy })));
  }
  if (note.quotes.length) {
    const quotes = element(doc, "details", "ui2-living-quotes");
    quotes.append(element(doc, "summary", "ui2-living-meta", i18n.t("livingMap.card.quote")));
    for (const quote of note.quotes) quotes.append(element(doc, "blockquote", "ui2-living-quote", quote));
    item.append(quotes);
  }
  return item;
}

function section(
  doc: Document, i18n: Ui2I18nController, card: HTMLElement, key: Ui2TranslationKey, notes: readonly LivingNote[],
): void {
  if (!notes.length) return;
  const list = element(doc, "ul", "ui2-living-list");
  list.append(...notes.map((note) => noteItem(doc, i18n, note)));
  card.append(subhead(doc, i18n, key), list);
}

function noteSections(
  doc: Document, i18n: Ui2I18nController, card: HTMLElement, notes: CardNotes, nothing: Ui2TranslationKey,
): void {
  if (typeof notes === "string") {
    const message = element(doc, "p", "ui2-living-meta",
      i18n.t(notes === "loading" ? "livingMap.card.loading" : "livingMap.card.failed"));
    message.setAttribute("role", "status");
    card.append(message);
    return;
  }
  const applying = notes.notes.filter((note) => !note.superseded);
  const facts = applying.filter((note) => note.kind !== "question" && note.kind !== "task");
  if (facts.length) section(doc, i18n, card, "livingMap.card.applies", facts);
  else card.append(element(doc, "p", "ui2-living-meta", i18n.t(nothing)));
  const reasons = facts.filter((note) => note.why);
  if (reasons.length) {
    card.append(subhead(doc, i18n, "livingMap.card.why"));
    for (const note of reasons) card.append(element(doc, "p", "ui2-living-why", note.why!));
  }
  section(doc, i18n, card, "livingMap.card.questions", applying.filter((note) => note.kind === "question"));
  section(doc, i18n, card, "livingMap.card.tasks", applying.filter((note) => note.kind === "task"));
  section(doc, i18n, card, "livingMap.card.replaced", notes.notes.filter((note) => note.superseded));
  if (notes.total > notes.notes.length) {
    card.append(element(doc, "p", "ui2-living-meta",
      i18n.t("livingMap.card.moreNotes", { count: i18n.formatNumber(notes.total - notes.notes.length) })));
  }
}

/** The lines of a chat, in words. */
function connections(chats: LivingChats, node: number): { other: number; key: Ui2TranslationKey }[] {
  const { from, to, kind } = chats.links;
  const found: { other: number; key: Ui2TranslationKey }[] = [];
  for (let k = 0; k < kind.length; k += 1) {
    const out = from[k] === node;
    if (!out && to[k] !== node) continue;
    const other = out ? to[k]! : from[k]!;
    const words: Record<number, Ui2TranslationKey> = {
      [LINK_RELATED]: other >= chats.count ? "livingMap.card.link.alsoIn" : "livingMap.card.link.related",
      [LINK_CONTINUES]: out ? "livingMap.card.link.continuedBy" : "livingMap.card.link.continues",
      // A "replaced" line runs from the old chat to the new one.
      [LINK_REPLACED]: out ? "livingMap.card.link.replacedBy" : "livingMap.card.link.replaces",
      [LINK_SUPPORTS]: out ? "livingMap.card.link.supports" : "livingMap.card.link.supportedBy",
      [LINK_CONFLICTS]: "livingMap.card.link.conflicts",
    };
    found.push({ other, key: words[kind[k]!]! });
  }
  // What replaced what comes first.
  return found.sort((a, b) => Number(b.key.includes("eplace")) - Number(a.key.includes("eplace")));
}

export function createLivingCard(
  doc: Document,
  i18n: Ui2I18nController,
  chats: LivingChats,
  node: number,
  notes: CardNotes,
  actions: CardActions & { open(): void },
): HTMLElement {
  const { card, body } = frame(doc, i18n, "livingMap.card.aria", chatTitle(i18n, chats, node), actions.close);
  body.append(
    element(doc, "p", "ui2-living-meta", appName(chats.apps[chats.app[node]!] ?? "")),
    element(doc, "p", "ui2-living-meta", chatDate(i18n, chats, node)),
  );
  const state = chats.state[node]!;
  const topic = chats.topic[node]!;
  if (state !== STATE_UNCURATED) {
    const key = state === STATE_REPLACED ? "livingMap.card.state.dead"
      : state === STATE_PARTLY_REPLACED ? "livingMap.card.state.part" : "livingMap.card.state.live";
    body.append(createUi2Tag(doc, { label: i18n.t(key) }));
  }
  if (chats.private[node]) body.append(createUi2Tag(doc, { label: i18n.t("livingMap.card.private") }));
  if (topic >= 0) {
    const chosen = createUi2Button(doc, {
      label: i18n.t("livingMap.card.topic", { name: chats.topics.names[topic]! }),
      variant: "ghost", size: "sm", onClick: () => actions.go(chats.count + topic),
    });
    chosen.classList.add("ui2-living-link");
    body.append(chosen);
  }

  if (state === STATE_UNCURATED) {
    body.append(
      subhead(doc, i18n, "livingMap.card.notCurated"),
      element(doc, "p", "ui2-living-meta", i18n.t("livingMap.card.notCuratedBody")),
    );
  } else {
    noteSections(doc, i18n, body, notes, "livingMap.card.nothingApplies");
    const links = connections(chats, node);
    if (links.length) {
      body.append(subhead(doc, i18n, "livingMap.card.links"));
      for (const { other, key } of links.slice(0, LINKS_SHOWN)) {
        const link = createUi2Button(doc, {
          label: i18n.t(key, { title: pointName(i18n, chats, other) }),
          variant: "ghost", size: "sm", onClick: () => actions.go(other),
        });
        link.classList.add("ui2-living-link");
        body.append(link);
      }
      if (links.length > LINKS_SHOWN) {
        body.append(element(doc, "p", "ui2-living-meta",
          i18n.t("livingMap.card.moreLinks", { count: i18n.formatNumber(links.length - LINKS_SHOWN) })));
      }
    }
  }
  const foot = element(doc, "div", "ui2-living-card-foot");
  const open = createUi2Button(doc, { label: i18n.t("livingMap.card.open"), variant: "primary", onClick: actions.open });
  open.classList.add("ui2-living-open");
  foot.append(open);
  card.append(foot);
  return card;
}

const LINE_SAMPLES = [
  ["related", "M0 6H40"],
  ["continues", "M0 6H40"],
  ["replaced", "M0 6H21"],
  ["supports", "M0 6H40"],
  ["conflicts", "M0 6l5-4 5 8 5-8 5 8 5-8 5 8 5-8 5 4"],
] as const;
const DOT_KEYS = ["dotRaw", "dotLive", "dotPart", "dotDead", "dotSun"] as const;

/** What the lines and points mean, each told by shape as well as colour. */
export function createLegend(doc: Document, i18n: Ui2I18nController, close: () => void): HTMLElement {
  const { card, body } = frame(doc, i18n, "livingMap.legend.title", i18n.t("livingMap.legend.title"), close);
  for (const [kind, shape] of LINE_SAMPLES) {
    const row = element(doc, "div", "ui2-living-legend-row");
    const svg = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 40 12");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("class", `ui2-living-sample ui2-living-sample-${kind}`);
    const path = doc.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", shape);
    svg.append(path);
    if (kind === "continues") {
      const dot = doc.createElementNS("http://www.w3.org/2000/svg", "circle");
      dot.setAttribute("cx", "20");
      dot.setAttribute("cy", "6");
      dot.setAttribute("r", "2.6");
      dot.setAttribute("class", "ui2-living-sample-dot");
      svg.append(dot);
    } else if (kind === "replaced") {
      const solid = doc.createElementNS("http://www.w3.org/2000/svg", "path");
      solid.setAttribute("d", "M21 6H40");
      solid.setAttribute("class", "ui2-living-sample-replaced-new");
      svg.append(solid);
    }
    const words = element(doc, "p", "ui2-living-why");
    words.append(
      element(doc, "strong", "", i18n.t(`livingMap.legend.${kind}`)),
      `: ${i18n.t(`livingMap.legend.${kind}Body`)}`,
    );
    row.append(svg, words);
    body.append(row);
  }
  body.append(subhead(doc, i18n, "livingMap.legend.dots"));
  for (const key of DOT_KEYS) body.append(element(doc, "p", "ui2-living-why", i18n.t(`livingMap.legend.${key}`)));
  return card;
}

export function createTopicCard(
  doc: Document,
  i18n: Ui2I18nController,
  chats: LivingChats,
  topic: number,
  notes: CardNotes,
  actions: CardActions,
): HTMLElement {
  const { card, body } = frame(doc, i18n, "livingMap.card.topicAria", chats.topics.names[topic] ?? "", actions.close);
  let members = 0;
  for (let i = 0; i < chats.count; i += 1) if (chats.topic[i] === topic) members += 1;
  body.append(element(doc, "p", "ui2-living-meta",
    i18n.t("livingMap.card.topicChats", { chats: i18n.tPlural("count.chats", members) })));
  if (typeof notes !== "string") {
    body.append(element(doc, "p", "ui2-living-meta",
      i18n.t("livingMap.card.topicWaiting", { chats: i18n.tPlural("count.chats", notes.notCurated) })));
  }
  noteSections(doc, i18n, body, notes, "livingMap.card.topicNothing");
  return card;
}
