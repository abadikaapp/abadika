/**
 * MP-WP43 and WP44: the living map page. It reads the map, keeps titles out of
 * the engine, shows the card of a chat or a topic and opens the existing reader
 * in place, so that going back finds the same view. When the notes change the
 * map is read again and points travel to their new places. Lock destroys the
 * page: titles, notes, buffers and canvases are cleared and a late answer
 * changes nothing.
 */
import type { ConversationSummary } from "../../../contracts.js";
import type { ClipboardWriter, Invoke } from "../../../reader.js";
import { createChatReader, type ChatReaderHandle } from "../../chats/chat-reader.js";
import type { Ui2PageContext, Ui2PageHandle } from "../../shell/page.js";
import {
  createUi2Button, createUi2EmptyState, createUi2LoadingSkeleton, createUi2Segmented,
} from "../../ui-kit/index.js";
import {
  chatDate, chatTitle, createLegend, createLivingCard, createTopicCard, pointName, type CardNotes,
} from "./card.js";
import { asLivingCard, asLivingChats, STATE_UNCURATED, wipeLivingChats, type LivingChats } from "./data.js";
import { createLivingEngine, type LivingEngine, type LivingEngineOptions, type LivingMode } from "./engine.js";
import { buildLivingScene } from "./layout.js";

const PAN_STEP = 60;
const CARD_WIDTH = 360;
/** The map is read again on return to the window, but not more often than this. */
const REFRESH_AFTER_MS = 15_000;

export interface LivingMapPageDeps extends Ui2PageContext {
  invoke: Invoke;
  clipboard?: ClipboardWriter;
  /** The map was read (again); its topics may have changed. */
  onRead?(): void;
  /** Test seams. */
  createFull?: LivingEngineOptions["createFull"];
  createLight?: LivingEngineOptions["createLight"];
}

export interface LivingMapPageHandle extends Ui2PageHandle {
  /** Present once the map is drawn; used by measurements and pictures. */
  engine(): LivingEngine | null;
  /** Reads the map again (notes were published). */
  refresh(): Promise<void>;
  /** The topics on the map, by the key the List view uses too. */
  topics(): { slug: string; name: string }[];
  /**
   * Keeps what fits the search words and the topic bright; the rest is faint.
   * Says how many chats fit, or null without a filter.
   */
  filter(search: string, topic: string | null): number | null;
  /** Opens the card of the first topic or chat that fits the filter. */
  openMatch(): void;
  /** Brings a topic into view. */
  showTopic(slug: string): void;
  showAll(): void;
  /** Off while another view covers the map: it then draws nothing. */
  setShown(shown: boolean): void;
}

export function createLivingMapPage(deps: LivingMapPageDeps): LivingMapPageHandle {
  const { doc, i18n, invoke } = deps;
  const win = doc.defaultView!;
  const root = doc.createElement("div");
  root.className = "ui2-living";

  const view = doc.createElement("div");
  view.className = "ui2-living-view";
  const head = doc.createElement("div");
  head.className = "ui2-living-head";
  const lead = doc.createElement("p");
  lead.className = "ui2-lead ui2-living-lead";
  const toolbar = doc.createElement("div");
  toolbar.className = "ui2-living-toolbar";
  head.append(lead, toolbar);
  const note = doc.createElement("p");
  note.className = "ui2-living-meta";
  const stateHost = doc.createElement("div");
  const stage = doc.createElement("div");
  stage.className = "ui2-living-stage";
  stage.tabIndex = 0;
  stage.hidden = true;
  stage.setAttribute("role", "application");
  const hint = doc.createElement("p");
  hint.className = "ui2-living-sr";
  hint.id = "ui2-living-hint";
  stage.setAttribute("aria-describedby", hint.id);
  const tip = doc.createElement("div");
  tip.className = "ui2-living-tip";
  tip.hidden = true;
  const live = doc.createElement("p");
  live.className = "ui2-living-sr";
  live.setAttribute("role", "status");
  const cardHost = doc.createElement("div");
  cardHost.className = "ui2-living-card-host";
  // The card is not part of the map: a press on it must not move the map.
  for (const type of ["pointerdown", "pointermove", "pointerup", "wheel", "keydown"]) {
    cardHost.addEventListener(type, (event) => {
      if (type === "keydown" && (event as KeyboardEvent).key === "Escape") return;
      event.stopPropagation();
    });
  }
  const chrome = doc.createElement("div");
  chrome.className = "ui2-living-chrome";
  stateHost.className = "ui2-living-state";
  chrome.append(head, note, stateHost);
  stage.append(tip, cardHost);
  view.append(chrome, stage, hint, live);
  root.append(view);

  let alive = true;
  let loading = true;
  let failed = false;
  let chats: LivingChats | null = null;
  let engine: LivingEngine | null = null;
  let reader: ChatReaderHandle | null = null;
  let cardNode = -1;
  let cardNotes: CardNotes = "loading";
  /** Counts card reads, so that a late answer is dropped. */
  let cardRead = 0;
  let legendOpen = false;
  let shown = true;
  let search = "";
  let topicFilter: string | null = null;
  let readAt = 0;
  let answered = "";

  function paintText(): void {
    stage.setAttribute("aria-label", i18n.t("livingMap.stage.aria"));
    hint.textContent = i18n.t("livingMap.stage.hint");
    if (chats?.count) {
      lead.textContent = chats.total > chats.count
        ? i18n.t("livingMap.capped", { shown: i18n.formatNumber(chats.count), total: i18n.formatNumber(chats.total) })
        : i18n.t("livingMap.lead", { chats: i18n.tPlural("count.chats", chats.count) });
    } else {
      lead.textContent = "";
    }
  }

  function paintToolbar(): void {
    // Rebuilding must not drop the keyboard: focus goes back to the same control.
    const focused = toolbar.contains(doc.activeElement) ? (doc.activeElement as HTMLElement) : null;
    const onModes = focused?.dataset.ui2SegValue !== undefined;
    toolbar.replaceChildren();
    note.textContent = "";
    if (!engine) return;
    const modes = createUi2Segmented<LivingMode>(doc, {
      ariaLabel: i18n.t("livingMap.mode.aria"),
      options: [
        { value: "full", label: i18n.t("livingMap.mode.full") },
        { value: "light", label: i18n.t("livingMap.mode.light") },
      ],
      value: engine.mode(),
      onChange: (mode) => engine?.setMode(mode),
    });
    if (!engine.canMove()) {
      const moving = modes.querySelector<HTMLButtonElement>('[data-ui2-seg-value="full"]');
      if (moving) moving.disabled = true;
    }
    const fit = createUi2Button(doc, { label: i18n.t("livingMap.fit"), variant: "secondary", onClick: () => engine?.fit() });
    const meanings = createUi2Button(doc, {
      label: i18n.t("livingMap.legend.button"), variant: "ghost", onClick: () => showLegend(!legendOpen),
    });
    meanings.dataset.ui2Control = "legend";
    meanings.setAttribute("aria-expanded", String(legendOpen));
    toolbar.append(modes, fit, meanings);
    if (focused) {
      (onModes ? modes.querySelector<HTMLButtonElement>('[aria-checked="true"]')
        : focused.dataset.ui2Control === "legend" ? meanings : fit)?.focus();
    }
    const reason = engine.lightReason();
    if (reason === "reducedMotion") note.textContent = i18n.t("livingMap.light.reducedMotion");
    else if (reason === "noWebgl") note.textContent = i18n.t("livingMap.light.noWebgl");
    else if (reason === "lost") note.textContent = i18n.t("livingMap.light.lost");
    else if (reason === "slow") note.textContent = i18n.t("livingMap.light.slow");
  }

  function paintState(): void {
    stateHost.replaceChildren();
    if (loading) {
      stateHost.append(createUi2LoadingSkeleton(doc, i18n.t("livingMap.loading"), i18n));
    } else if (failed) {
      stateHost.append(createUi2EmptyState(doc, {
        icon: "info", title: i18n.t("livingMap.error.title"), body: i18n.t("livingMap.error.body"),
        actionLabel: i18n.t("livingMap.error.retry"), onAction: () => { void load(); },
      }));
    } else if (!chats?.count) {
      stateHost.append(createUi2EmptyState(doc, {
        icon: "map", title: i18n.t("livingMap.empty.title"), body: i18n.t("livingMap.empty.body"),
      }));
    }
    stage.hidden = loading || failed || !chats?.count;
  }

  function showTip(node: number, x: number, y: number): void {
    tip.hidden = node < 0 || !chats;
    if (tip.hidden) {
      tip.textContent = "";
      return;
    }
    tip.textContent = node >= chats!.count
      ? pointName(i18n, chats!, node)
      : `${chatTitle(i18n, chats!, node)} · ${i18n.formatDate(chats!.dateMs[node]!, "medium")}`;
    tip.style.left = `${Math.max(0, Math.min(x + 12, stage.clientWidth - tip.offsetWidth - 8))}px`;
    tip.style.top = `${y + 16}px`;
  }

  /** One rule for where the card is; the style sheet follows it. */
  function placeCard(): { right: number; bottom: number } {
    const below = stage.clientWidth <= CARD_WIDTH * 2;
    stage.dataset.card = below ? "bottom" : "side";
    return below
      ? { right: 0, bottom: Math.round(stage.clientHeight * 0.6) }
      : { right: CARD_WIDTH + 24, bottom: 0 };
  }

  function keepClear(): void {
    const { right, bottom } = placeCard();
    const covered = cardNode >= 0 || legendOpen;
    engine?.setCover(covered ? right : 0, covered ? bottom : 0);
    if (cardNode >= 0) engine?.reveal(cardNode, right, bottom);
  }

  function closeCard(): void {
    const had = cardNode >= 0;
    cardNode = -1;
    cardRead += 1;
    cardNotes = "loading";
    cardHost.replaceChildren();
    engine?.setCover(0, 0);
    engine?.select(-1);
    if (had) stage.focus({ preventScroll: true });
  }

  /** The legend stands where a card stands, one at a time. */
  function showLegend(open: boolean): void {
    if (open && cardNode >= 0) closeCard();
    legendOpen = open;
    paintCard();
    const button = toolbar.querySelector<HTMLButtonElement>('[data-ui2-control="legend"]');
    button?.setAttribute("aria-expanded", String(open));
    if (open) {
      placeCard();
      cardHost.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
    } else {
      button?.focus({ preventScroll: true });
    }
    keepClear();
  }

  function paintCard(): void {
    const focused = cardHost.contains(doc.activeElement);
    cardHost.replaceChildren();
    if (legendOpen && cardNode < 0) {
      cardHost.append(createLegend(doc, i18n, () => showLegend(false)));
      return;
    }
    if (cardNode < 0 || !chats) return;
    const actions = { open: openReader, close: closeCard, go };
    cardHost.append(cardNode >= chats.count
      ? createTopicCard(doc, i18n, chats, cardNode - chats.count, cardNotes, actions)
      : createLivingCard(doc, i18n, chats, cardNode, cardNotes, actions));
    // Repainting must not drop the keyboard.
    if (focused) cardHost.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
  }

  async function readCard(): Promise<void> {
    const node = cardNode;
    const read = ++cardRead;
    if (!chats || node < 0) return;
    const topic = node >= chats.count;
    // A chat without notes has nothing to read.
    if (!topic && chats.state[node] === STATE_UNCURATED) return;
    const name = topic ? "read_living_topic" : "read_living_card";
    const args = topic ? { topic: chats.topics.keys[node - chats.count]! } : { id: chats.ids[node]! };
    let notes: CardNotes;
    try {
      notes = asLivingCard(await invoke<unknown>(name, args));
    } catch {
      notes = "failed";
    }
    if (!alive || read !== cardRead) return;
    cardNotes = notes;
    paintCard();
  }

  function openCard(node: number, focus: boolean): void {
    showTip(-1, 0, 0);
    if (node < 0 || !chats || node >= chats.count + chats.topics.names.length) {
      closeCard();
      return;
    }
    legendOpen = false;
    toolbar.querySelector('[data-ui2-control="legend"]')?.setAttribute("aria-expanded", "false");
    cardNode = node;
    cardNotes = "loading";
    engine?.select(node);
    paintCard();
    // The card never covers what was chosen.
    if (node >= chats.count) showTopic(node - chats.count);
    else keepClear();
    if (focus) cardHost.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
    void readCard();
  }

  /** The whole topic, in the part of the map beside or above the card. */
  function showTopic(topic: number): void {
    const { right, bottom } = placeCard();
    engine?.setCover(right, bottom);
    engine?.focusTopic(topic, right, bottom);
  }

  /** From a card to another point. */
  function go(node: number): void {
    openCard(node, true);
  }

  function step(delta: number): void {
    if (!chats?.count || !engine) return;
    const from = engine.selected();
    const node = from < 0 ? 0 : Math.min(chats.count - 1, Math.max(0, from + delta));
    engine.select(node);
    engine.reveal(node);
    live.textContent = `${chatTitle(i18n, chats, node)}. ${chatDate(i18n, chats, node)}`;
    if (cardNode >= 0) openCard(node, false);
  }

  function closeReader(): void {
    if (!reader) return;
    reader.destroy();
    reader.element.remove();
    reader = null;
    view.hidden = false;
    deps.setDetail?.(null);
    if (shown) engine?.resume();
    cardHost.querySelector<HTMLButtonElement>(".ui2-living-open")?.focus({ preventScroll: true });
  }

  function openReader(): void {
    if (reader || cardNode < 0 || !chats) return;
    const provider = chats.apps[chats.app[cardNode]!] ?? "";
    const summary: ConversationSummary = {
      id: chats.ids[cardNode]!, conversation_id: "", provider, title: chats.titles[cardNode]!,
      source_url: "", captured_at: "", message_count: 0, snapshot_count: 0, completeness: "partial", warnings: [],
    };
    engine?.pause();
    view.hidden = true;
    const detail = (title: string) =>
      deps.setDetail?.({ title: title || i18n.t("arch.untitled"), onBack: closeReader });
    reader = createChatReader({
      doc, i18n, invoke, clipboard: deps.clipboard, summary, onBack: closeReader, onTitle: detail,
      backLabel: () => i18n.t("livingMap.back"),
    });
    root.append(reader.element);
    detail(chatTitle(i18n, chats, cardNode));
    reader.focusTitle();
  }

  stage.addEventListener("keydown", (event) => {
    if (!engine) return;
    if (event.key === "Escape") {
      if (cardNode < 0 && engine.selected() < 0 && !legendOpen) return;
      event.preventDefault();
      event.stopPropagation();
      if (legendOpen) showLegend(false);
      else closeCard();
      return;
    }
    if (event.target !== stage || event.ctrlKey || event.metaKey || event.altKey) return;
    const actions: Record<string, () => void> = {
      ArrowLeft: () => engine?.panBy(-PAN_STEP, 0),
      ArrowRight: () => engine?.panBy(PAN_STEP, 0),
      ArrowUp: () => engine?.panBy(0, -PAN_STEP),
      ArrowDown: () => engine?.panBy(0, PAN_STEP),
      "+": () => engine?.zoomBy(1.25),
      "=": () => engine?.zoomBy(1.25),
      "-": () => engine?.zoomBy(0.8),
      "0": () => engine?.fit(),
      PageDown: () => step(1),
      PageUp: () => step(-1),
      Home: () => step(-Number.MAX_SAFE_INTEGER),
      Enter: () => { if (engine && engine.selected() >= 0) openCard(engine.selected(), true); },
    };
    const action = actions[event.key];
    if (!action) return;
    event.preventDefault();
    action();
  });

  function draw(next: LivingChats): void {
    const reducedMotion =
      doc.querySelector('[data-reduced-motion="true"]') !== null ||
      win.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
    engine = createLivingEngine({
      host: stage,
      scene: buildLivingScene(next),
      reducedMotion,
      text: {
        get newest() { return i18n.t("livingMap.newest"); },
        before: (year) => i18n.t("livingMap.before", { year: String(year) }),
        topic: (t) => ({ name: chats?.topics.names[t] ?? "", sub: (chats?.topics.parent[t] ?? -1) >= 0 }),
      },
      onHover: showTip,
      onSelect: (node) => openCard(node, false),
      onMode: () => paintToolbar(),
      onResize: keepClear,
      ...(deps.createFull ? { createFull: deps.createFull } : {}),
      ...(deps.createLight ? { createLight: deps.createLight } : {}),
    });
    if (!shown) engine.pause();
    paintToolbar();
  }

  /** Whether a point fits the filter; null when there is none. */
  function matcher(): ((node: number) => boolean) | null {
    const needle = search.trim().toLowerCase();
    if (!chats || (!needle && topicFilter === null)) return null;
    const { count, topics } = chats;
    const wanted = topicFilter === null ? -1 : topics.keys.indexOf(topicFilter);
    const named = topics.names.map((name) => needle !== "" && name.toLowerCase().includes(needle));
    const found = chats;
    return (node) => {
      const topic = node >= count ? node - count : found.topic[node]!;
      if (topicFilter !== null && topic !== wanted) return false;
      if (!needle || (topic >= 0 && named[topic])) return true;
      return node < count && chatTitle(i18n, found, node).toLowerCase().includes(needle);
    };
  }

  function applyFilter(): number | null {
    const fits = matcher();
    // A sun stays bright while one of its chats fits the words.
    const suns = new Set<number>();
    let matches = 0;
    if (fits && chats) {
      for (let i = 0; i < chats.count; i += 1) {
        if (!fits(i)) continue;
        matches += 1;
        if (chats.topic[i]! >= 0) suns.add(chats.count + chats.topic[i]!);
      }
    }
    engine?.setFilter(fits ? (node) => suns.has(node) || fits(node) : null);
    return fits ? matches : null;
  }

  async function load(): Promise<void> {
    loading = true;
    failed = false;
    paintState();
    try {
      const answer = await invoke<unknown>("read_living_map", {});
      // Locked or left meanwhile: the answer is dropped unread.
      if (!alive) return;
      answered = fingerprint(answer);
      readAt = Date.now();
      chats = asLivingChats(answer);
      loading = false;
      paintState();
      paintText();
      if (chats.count) draw(chats);
      applyFilter();
      deps.onRead?.();
    } catch {
      if (!alive) return;
      loading = false;
      failed = true;
      paintState();
    }
  }

  /** Tells two answers apart without keeping either. */
  function fingerprint(answer: unknown): string {
    const text = JSON.stringify(answer) ?? "";
    let h = 2166136261;
    for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
    return `${text.length}:${h >>> 0}`;
  }

  let refreshing = false;
  /** Notes were published: the map is read again and points travel, without a reload. */
  async function refresh(): Promise<void> {
    if (!alive || loading || refreshing) return;
    if (!chats?.count || !engine) {
      await load();
      return;
    }
    refreshing = true;
    try {
      const answer = await invoke<unknown>("read_living_map", {});
      if (!alive || !chats || !engine) return;
      readAt = Date.now();
      const mark = fingerprint(answer);
      if (mark === answered) return;
      const next = asLivingChats(answer);
      if (!next.count) {
        answered = mark;
        cardNode = -1;
        cardRead += 1;
        cardNotes = "loading";
        legendOpen = false;
        cardHost.replaceChildren();
        showTip(-1, 0, 0);
        live.textContent = "";
        engine.destroy();
        engine = null;
        wipeLivingChats(chats);
        chats = next;
        paintToolbar();
        paintText();
        paintState();
        deps.onRead?.();
        return;
      }
      answered = mark;
      const old = chats;
      const oldChat = new Map(old.ids.map((id, i) => [id, i]));
      const oldTopic = new Map(old.topics.keys.map((key, t) => [key, old.count + t]));
      const previous = Int32Array.from({ length: next.count + next.topics.keys.length }, (_, node) =>
        (node < next.count ? oldChat.get(next.ids[node]!) : oldTopic.get(next.topics.keys[node - next.count]!)) ?? -1);
      // The open card and the chosen point follow their chat or topic.
      const follow = (node: number) => (node < 0 ? -1 : previous.indexOf(node));
      const selected = follow(engine.selected());
      const card = follow(cardNode);
      chats = next;
      wipeLivingChats(old);
      engine.update(buildLivingScene(next), previous);
      paintText();
      if (cardNode >= 0 && card < 0) closeCard();
      else if (card >= 0) {
        cardNode = card;
        paintCard();
        void readCard();
      }
      engine.select(selected);
      applyFilter();
      deps.onRead?.();
    } catch {
      // The map on screen stays; the next return to the window tries again.
    } finally {
      refreshing = false;
    }
  }

  const onReturn = (): void => {
    if (doc.visibilityState !== "hidden" && !reader && Date.now() - readAt >= REFRESH_AFTER_MS) void refresh();
  };
  win.addEventListener("focus", onReturn);
  doc.addEventListener("visibilitychange", onReturn);

  const unsubscribe = i18n.subscribe(() => {
    paintText();
    paintState();
    paintToolbar();
    paintCard();
    showTip(-1, 0, 0);
    live.textContent = "";
    reader?.rebuild();
    engine?.redraw();
  });

  paintText();
  void load();

  return {
    element: root,
    engine: () => engine,
    refresh,
    topics: () => (chats ? chats.topics.keys.map((slug, t) => ({ slug, name: chats!.topics.names[t]! })) : []),
    filter(words, topic) {
      search = words;
      topicFilter = topic;
      const matches = applyFilter();
      live.textContent = matches === null ? "" : i18n.tPlural("count.chats", matches);
      return matches;
    },
    openMatch() {
      const fits = matcher();
      if (!fits || !chats) return;
      const needle = search.trim().toLowerCase();
      const topic = needle ? chats.topics.names.findIndex((name) => name.toLowerCase().includes(needle)) : -1;
      let node = topic >= 0 ? chats.count + topic : -1;
      for (let i = 0; node < 0 && i < chats.count; i += 1) if (fits(i)) node = i;
      if (node >= 0) openCard(node, true);
    },
    showTopic(slug) {
      const topic = chats?.topics.keys.indexOf(slug) ?? -1;
      if (topic >= 0) engine?.focusTopic(topic);
    },
    showAll: () => engine?.fit(),
    setShown(next) {
      if (next === shown) return;
      shown = next;
      if (!shown) engine?.pause();
      else if (!reader) engine?.resume();
    },
    destroy() {
      if (!alive) return;
      alive = false;
      unsubscribe();
      win.removeEventListener("focus", onReturn);
      doc.removeEventListener("visibilitychange", onReturn);
      cardNotes = "loading";
      reader?.destroy();
      reader = null;
      engine?.destroy();
      engine = null;
      if (chats) wipeLivingChats(chats);
      chats = null;
      cardNode = -1;
      cardHost.replaceChildren();
      tip.textContent = "";
      live.textContent = "";
      lead.textContent = "";
      root.replaceChildren();
      root.remove();
    },
  };
}
