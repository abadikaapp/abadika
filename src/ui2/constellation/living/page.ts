/**
 * MP-WP43: the living map page. It reads the map once, keeps titles out of the
 * engine, shows one chat's card and opens the existing reader in place, so that
 * going back finds the same view. Lock destroys the page: titles, buffers and
 * canvases are cleared and a late answer changes nothing.
 */
import type { ConversationSummary } from "../../../contracts.js";
import type { ClipboardWriter, Invoke } from "../../../reader.js";
import { createChatReader, type ChatReaderHandle } from "../../chats/chat-reader.js";
import type { Ui2PageContext, Ui2PageHandle } from "../../shell/page.js";
import {
  createUi2Button, createUi2EmptyState, createUi2LoadingSkeleton, createUi2Segmented,
} from "../../ui-kit/index.js";
import { chatDate, chatTitle, createLivingCard } from "./card.js";
import { asLivingChats, wipeLivingChats, type LivingChats } from "./data.js";
import { createLivingEngine, type LivingEngine, type LivingEngineOptions, type LivingMode } from "./engine.js";
import { buildLivingScene } from "./layout.js";

const PAN_STEP = 60;
const CARD_WIDTH = 360;

export interface LivingMapPageDeps extends Ui2PageContext {
  invoke: Invoke;
  clipboard?: ClipboardWriter;
  /** Test seams. */
  createFull?: LivingEngineOptions["createFull"];
  createLight?: LivingEngineOptions["createLight"];
}

export interface LivingMapPageHandle extends Ui2PageHandle {
  /** Present once the map is drawn; used by measurements and pictures. */
  engine(): LivingEngine | null;
}

export function createLivingMapPage(deps: LivingMapPageDeps): LivingMapPageHandle {
  const { doc, i18n, invoke } = deps;
  const win = doc.defaultView!;
  const root = doc.createElement("div");
  root.className = "ui2-living";

  const view = doc.createElement("div");
  view.className = "ui2-living-view";
  const lead = doc.createElement("p");
  lead.className = "ui2-lead ui2-living-lead";
  const toolbar = doc.createElement("div");
  toolbar.className = "ui2-living-toolbar";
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
  stage.append(tip, cardHost);
  view.append(lead, toolbar, note, stateHost, stage, hint, live);
  root.append(view);

  let alive = true;
  let loading = true;
  let failed = false;
  let chats: LivingChats | null = null;
  let engine: LivingEngine | null = null;
  let reader: ChatReaderHandle | null = null;
  let cardNode = -1;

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
    toolbar.append(modes, fit);
    if (focused) (onModes ? modes.querySelector<HTMLButtonElement>('[aria-checked="true"]') : fit)?.focus();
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
      ? chats!.topics.names[node - chats!.count]!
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
    engine?.setCover(cardNode >= 0 ? right : 0, cardNode >= 0 ? bottom : 0);
    if (cardNode >= 0) engine?.reveal(cardNode, right, bottom);
  }

  function closeCard(): void {
    const had = cardNode >= 0;
    cardNode = -1;
    cardHost.replaceChildren();
    engine?.setCover(0, 0);
    engine?.select(-1);
    if (had) stage.focus({ preventScroll: true });
  }

  function paintCard(): void {
    cardHost.replaceChildren();
    if (cardNode < 0 || !chats) return;
    cardHost.append(createLivingCard(doc, i18n, chats, cardNode, { open: openReader, close: closeCard }));
  }

  function openCard(node: number, focus: boolean): void {
    showTip(-1, 0, 0);
    if (node < 0 || !chats || node >= chats.count) {
      closeCard();
      return;
    }
    cardNode = node;
    engine?.select(node);
    paintCard();
    // The card never covers the point that was chosen.
    keepClear();
    if (focus) cardHost.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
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
    engine?.resume();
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
      if (cardNode < 0 && engine.selected() < 0) return;
      event.preventDefault();
      event.stopPropagation();
      closeCard();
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
        topic: (t) => ({ name: next.topics.names[t] ?? "", sub: (next.topics.parent[t] ?? -1) >= 0 }),
      },
      onHover: showTip,
      onSelect: (node) => openCard(node, false),
      onMode: () => paintToolbar(),
      onResize: keepClear,
      ...(deps.createFull ? { createFull: deps.createFull } : {}),
      ...(deps.createLight ? { createLight: deps.createLight } : {}),
    });
    paintToolbar();
  }

  async function load(): Promise<void> {
    loading = true;
    failed = false;
    paintState();
    try {
      const answer = await invoke<unknown>("read_living_map", {});
      // Locked or left meanwhile: the answer is dropped unread.
      if (!alive) return;
      chats = asLivingChats(answer);
      loading = false;
      paintState();
      paintText();
      if (chats.count) draw(chats);
    } catch {
      if (!alive) return;
      loading = false;
      failed = true;
      paintState();
    }
  }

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
    destroy() {
      if (!alive) return;
      alive = false;
      unsubscribe();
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
