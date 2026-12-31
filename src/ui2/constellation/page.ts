import type { Invoke } from "../../reader.js";
import type { Ui2PageContext, Ui2PageHandle } from "../shell/page.js";
import { ui2HashForPath } from "../shell/routes.js";
import {
  createUi2Banner,
  createUi2Button,
  createUi2ChipGroup,
  createUi2EmptyState,
  createUi2Field,
  createUi2LoadingSkeleton,
  createUi2Segmented,
} from "../ui-kit/index.js";
import { loadEvidenceChats } from "../memory/evidence-chats.js";
import type { EvidenceChat } from "../memory/types.js";
import { createListView, type ListView } from "./graph-view.js";
import { kindLabel } from "./labels.js";
import { createCanvasMapView, type CanvasMapView } from "./map/canvas-view.js";
import { createLayoutJob, type LayoutJob, type LayoutNode, type MapLayout } from "./map/layout.js";
import { computeVisibility, type FocusDepth, type FocusTarget, type VisibilityState } from "./map/visibility.js";
import { createNodeAside, type NodeAside } from "./node-aside.js";
import { createReviewView, type ReviewView } from "./review.js";
import { createTopicChips } from "./topic-chips.js";
import {
  asGraph,
  asNodeDetail,
  CONSTELLATION_MAP_MAX_EDGES,
  CONSTELLATION_MAP_MAX_NODES,
  type ConstellationGraph,
  type CuratedKind,
  type GraphNode,
  type NodeDetail,
  type StagedSummary,
} from "./types.js";

export interface ConstellationPageDeps extends Ui2PageContext {
  invoke: Invoke;
  /** Test seam for jsdom where HTMLCanvasElement.getContext returns null. */
  getContext?: (canvas: HTMLCanvasElement) => CanvasRenderingContext2D | null;
}

type ViewMode = "map" | "list";

const KIND_ORDER: readonly CuratedKind[] = [
  "decision",
  "fact",
  "concept",
  "question",
  "task",
  "entity",
  "event",
  "artifact",
  "topic",
];

function asStaged(value: unknown): StagedSummary[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is StagedSummary => !!entry && typeof entry.generation_id === "string")
    : [];
}

/** Estimate how many topic chips fit comfortably on one non-wrapping row. */
function computeMaxVisibleTopics(containerWidth: number, topics: readonly { name: string }[]): number {
  if (containerWidth <= 0) return 6;
  // Reserve room for "All topics" (~92px) + "N more topics" (~128px) + gaps.
  let used = 236;
  let count = 0;
  for (let i = 0; i < topics.length; i += 1) {
    const chipW = Math.max(76, topics[i].name.length * 7.8 + 30) + 8;
    if (count > 0 && used + chipW > containerWidth) break;
    used += chipW;
    count += 1;
  }
  return Math.max(1, count);
}

/**
 * MP-R1-WP07 & MP-CONST-02: the Constellation destination.
 * A zoomable Canvas 2D map of accepted curated memory, a paged accessible list
 * of the same items, an aside for one item, and the review-by-exception screen.
 * The map stays mounted across repaints, language/theme switches, resizes and
 * Map/List switches so camera, selection, filters and Focus survive intact.
 */
export function createConstellationPage(deps: ConstellationPageDeps): Ui2PageHandle {
  const { doc, i18n, invoke } = deps;
  const win = doc.defaultView;
  const root = doc.createElement("div");
  root.className = "ui2-constellation-root";

  let alive = true;
  let loading = true;
  let failed = false;
  let graph: ConstellationGraph | null = null;
  let overallNodesTruncated = false;
  let topicIsServerFiltered = false;
  let layout: MapLayout | null = null;
  let visibility: VisibilityState | null = null;
  let staged: StagedSummary[] = [];
  let topic: string | null = null;
  let allTopics = false;
  let maxTopicsVisible = 6;
  let search = "";
  let kind: CuratedKind | null = null;
  let kindOpen = false;
  let focus: FocusTarget | null = null;
  /** The item chosen in global Search, opened once the map is laid out. */
  let toOpen = deps.open?.kind === "map" ? deps.open.id : null;
  // A phone-sized window cannot read a map: start from the list there (Map stays one tap away).
  let viewMode: ViewMode = win?.matchMedia?.("(max-width: 780px)").matches ? "list" : "map";
  let selectedKey: string | null = null;
  let hoveredKey: string | null = null;
  let mapFittedWhileVisible = false;
  let detail: NodeDetail | null = null;
  let detailChats: EvidenceChat[] = [];
  let detailState: "idle" | "loading" | "gone" | "error" = "idle";
  let reviewing: ReviewView | null = null;
  let aside: NodeAside | null = null;
  let loadToken = 0;
  let nodeToken = 0;
  let layoutJob: LayoutJob | null = null;
  let layoutTimer: ReturnType<typeof setTimeout> | null = null;

  // Persistent DOM sections so the canvas map never tears down on repaints.
  const leadEl = doc.createElement("p");
  leadEl.className = "ui2-lead ui2-constellation-prose";

  const reviewBannerHost = doc.createElement("div");
  reviewBannerHost.className = "ui2-constellation-prose";
  reviewBannerHost.hidden = true;

  const stateHost = doc.createElement("div");
  stateHost.className = "ui2-constellation-prose";

  const workspaceEl = doc.createElement("div");
  workspaceEl.className = "ui2-constellation-workspace";
  workspaceEl.hidden = true;

  // Slim borderless toolbar above the map at full map width.
  const controlsBar = doc.createElement("div");
  controlsBar.className = "ui2-constellation-controls";
  const controlsRow = doc.createElement("div");
  controlsRow.className = "ui2-constellation-controls-row";

  const searchFieldHost = doc.createElement("div");
  searchFieldHost.className = "ui2-constellation-search";

  const controlsEnd = doc.createElement("div");
  controlsEnd.className = "ui2-constellation-controls-end";
  const kindToggleHost = doc.createElement("div");
  const viewSwitchHost = doc.createElement("div");
  controlsEnd.append(kindToggleHost, viewSwitchHost);
  controlsRow.append(searchFieldHost, controlsEnd);

  const searchHintEl = doc.createElement("p");
  searchHintEl.className = "ui2-field-hint";
  searchHintEl.hidden = true;

  const focusBarHost = doc.createElement("div");
  focusBarHost.hidden = true;

  const topicChipsHost = doc.createElement("div");
  topicChipsHost.className = "ui2-constellation-topics";

  const kindStripHost = doc.createElement("div");
  kindStripHost.className = "ui2-constellation-kind-strip";
  kindStripHost.dataset.ui2Control = "kind-filter";
  kindStripHost.hidden = true;

  controlsBar.append(controlsRow, searchHintEl, topicChipsHost, focusBarHost, kindStripHost);

  const layoutEl = doc.createElement("div");
  layoutEl.className = "ui2-constellation-layout";

  const stageEl = doc.createElement("div");
  stageEl.className = "ui2-constellation-stage";
  const truncationEl = doc.createElement("p");
  truncationEl.className = "ui2-field-hint";
  truncationEl.hidden = true;
  const mapHost = doc.createElement("div");
  mapHost.className = "ui2-constellation-map-host";
  const listHost = doc.createElement("div");
  stageEl.append(truncationEl, mapHost, listHost);

  const asideHost = doc.createElement("div");
  asideHost.className = "ui2-constellation-aside-host";
  asideHost.hidden = true;
  layoutEl.append(stageEl, asideHost);
  workspaceEl.append(controlsBar, layoutEl);

  const reviewHost = doc.createElement("div");
  reviewHost.className = "ui2-constellation-prose";
  reviewHost.hidden = true;

  root.append(leadEl, reviewBannerHost, stateHost, workspaceEl, reviewHost);

  // Persistent search input so typing never loses focus (label kept for screen readers, no tall stacked header).
  const searchField = createUi2Field(doc, {
    label: i18n.t("constellation.find.label"),
    placeholder: i18n.t("constellation.find.placeholder"),
    type: "search",
    value: search,
    onInput: (value) => {
      search = value;
      applyVisibility();
    },
  });
  const searchLabelEl = searchField.element.querySelector("label");
  if (searchLabelEl) searchLabelEl.className = "ui2-visually-hidden";
  searchField.input.autocomplete = "off";
  searchField.input.spellcheck = false;
  searchField.input.maxLength = 64;
  searchField.input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    if (!layout || !visibility || visibility.searchMatches.length === 0) return;
    event.preventDefault();
    const first = layout.nodes[visibility.searchMatches[0]];
    if (!first) return;
    if (viewMode === "map") canvasView.focusOnNode(first.key);
    void openNode(first.key, searchField.input);
  });
  searchFieldHost.append(searchField.element);

  // Persistent Canvas 2D map view and paged List view.
  const canvasView: CanvasMapView = createCanvasMapView({
    doc,
    i18n,
    ...(deps.getContext ? { getContext: deps.getContext } : {}),
    onSelectNode: (node, opener) => void openNode(node.key, opener),
    onSelectTopic: (slug) => pickTopic(slug),
    onHoverChange: (key) => {
      hoveredKey = key;
      applyVisibility();
    },
    onEscape: () => handleEscape(),
  });
  mapHost.append(canvasView.element);

  const listView: ListView = createListView({
    doc,
    i18n,
    onSelect: (node, opener) => void openNode(node.key, opener),
    onExitFocus: () => exitFocus(),
  });
  listHost.append(listView.element);

  // Dynamically keep collapsed topic chips on a single non-wrapping line as width changes.
  let topicsResizeObserver: ResizeObserver | null = null;
  if (win && typeof win.ResizeObserver === "function") {
    topicsResizeObserver = new win.ResizeObserver(() => {
      if (!alive || !graph || allTopics) return;
      const nextMax = computeMaxVisibleTopics(topicChipsHost.clientWidth, graph.topics);
      if (nextMax !== maxTopicsVisible) {
        maxTopicsVisible = nextMax;
        paintTopicChips();
      }
    });
    topicsResizeObserver.observe(topicChipsHost);
  }

  function cancelLayoutWork(): void {
    if (layoutTimer !== null) {
      clearTimeout(layoutTimer);
      layoutTimer = null;
    }
    layoutJob = null;
  }

  function handleEscape(): void {
    if (focus) {
      exitFocus();
      return;
    }
    if (aside?.aside.isOpen()) {
      aside.aside.close();
    }
  }

  // Section 4: Escape leaves Focus first, then closes the aside.
  const onRootKeyDownCapture = (event: KeyboardEvent): void => {
    if (!alive || event.key !== "Escape" || reviewing) return;
    if (focus) {
      event.preventDefault();
      event.stopImmediatePropagation();
      exitFocus();
    }
  };
  root.addEventListener("keydown", onRootKeyDownCapture, true);

  function enterFocus(key: string): void {
    if (!layout || !layout.nodeByKey.has(key)) return;
    focus = { key, depth: 1 };
    applyVisibility();
    paintFocusBar();
    aside?.repaint();
    if (viewMode === "map") canvasView.focusOnVisible();
  }

  function setFocusDepth(depth: FocusDepth): void {
    if (!focus) return;
    focus = { ...focus, depth };
    applyVisibility();
    paintFocusBar();
    if (viewMode === "map") canvasView.focusOnVisible();
  }

  function exitFocus(): void {
    if (!focus) return;
    focus = null;
    applyVisibility();
    paintFocusBar();
    aside?.repaint();
    if (viewMode === "map") {
      if (topic && !topicIsServerFiltered) canvasView.focusOnTopic(topic);
      else canvasView.fitAll();
    }
  }

  function pickTopic(slug: string | null): void {
    if (overallNodesTruncated) {
      // Decision 4: when notes were cut, picking a topic loads that topic alone.
      topic = slug;
      focus = null;
      void loadGraph(slug);
      return;
    }
    topic = slug;
    paintTopicChips();
    applyVisibility();
    if (viewMode === "map") {
      if (slug) canvasView.focusOnTopic(slug);
      else canvasView.fitAll();
    }
  }

  function currentFilterSignature(): string {
    return `${topic ?? ""}\u0000${kind ?? ""}\u0000${search.trim().toLowerCase()}\u0000${focus?.key ?? ""}:${focus?.depth ?? 0}`;
  }

  function applyVisibility(): void {
    if (!layout) return;
    visibility = computeVisibility(layout, {
      search,
      topicSlug: topic,
      topicIsServerFiltered,
      kind,
      focus,
      selectedKey,
      hoveredKey,
    });
    canvasView.setVisibility(visibility);
    listView.update({
      layout,
      visibility,
      focus,
      selectedKey,
      filterSignature: currentFilterSignature(),
    });
  }

  function startSlicedLayout(nextGraph: ConstellationGraph, token: number): void {
    cancelLayoutWork();
    const job = createLayoutJob(nextGraph);
    layoutJob = job;

    const finish = (): void => {
      if (!alive || token !== loadToken) return;
      layoutJob = null;
      layout = job.result();
      loading = false;
      if (selectedKey && !layout?.nodeByKey.has(selectedKey)) {
        if (detailState !== "loading" && !detail) closeSelection();
      }
      if (focus && !layout?.nodeByKey.has(focus.key)) {
        focus = null;
      }
      // Show the workspace before measuring canvas bounds so initial fit matches the real viewport.
      syncUi();
      if (graph) {
        maxTopicsVisible = computeMaxVisibleTopics(topicChipsHost.clientWidth, graph.topics);
        paintTopicChips();
      }
      if (layout) {
        canvasView.setLayout(layout, { preserveCamera: false });
        applyVisibility();
        if (viewMode === "map") {
          canvasView.fitAll(true);
          mapFittedWhileVisible = true;
        } else {
          mapFittedWhileVisible = false;
        }
      }

      const wanted = toOpen;
      toOpen = null;
      if (wanted && graph && graph.nodes.length > 0) {
        if (layout?.nodeByKey.has(wanted)) {
          canvasView.focusOnNode(wanted, true);
        }
        void openNode(wanted);
      }
    };

    if (job.done) {
      finish();
      return;
    }

    const tick = (): void => {
      layoutTimer = null;
      if (!alive || token !== loadToken || layoutJob !== job) return;
      if (job.step(8)) {
        finish();
      } else {
        layoutTimer = setTimeout(tick, 0);
      }
    };
    layoutTimer = setTimeout(tick, 0);
  }

  async function loadGraph(requestedTopic: string | null = null): Promise<void> {
    const token = ++loadToken;
    cancelLayoutWork();
    loading = true;
    failed = false;
    layout = null;
    visibility = null;
    syncUi();
    try {
      const value = await invoke<unknown>("read_constellation", {
        topic: requestedTopic,
        find: null,
        maxNodes: CONSTELLATION_MAP_MAX_NODES,
        maxEdges: CONSTELLATION_MAP_MAX_EDGES,
      });
      if (!alive || token !== loadToken) return;
      const parsed = asGraph(value);
      if (parsed === null) {
        graph = null;
        failed = true;
        loading = false;
        syncUi();
        return;
      }
      graph = parsed;
      failed = false;
      if (requestedTopic === null) {
        overallNodesTruncated = parsed.nodes_truncated;
        topicIsServerFiltered = false;
      } else {
        topicIsServerFiltered = true;
      }
      if (parsed.store_empty) {
        loading = false;
        syncUi();
        return;
      }
      startSlicedLayout(parsed, token);
    } catch {
      if (!alive || token !== loadToken) return;
      graph = null;
      failed = true;
      loading = false;
      syncUi();
    }
  }

  async function loadStaged(): Promise<void> {
    try {
      const value = await invoke<unknown>("list_staged_generations");
      if (!alive) return;
      staged = asStaged(value);
    } catch {
      if (!alive) return;
      staged = [];
    }
    paintReviewBanner();
  }

  function closeSelection(): void {
    selectedKey = null;
    detail = null;
    detailChats = [];
    detailState = "idle";
    nodeToken += 1;
    asideHost.hidden = true;
    listView.select(null);
    applyVisibility();
  }

  function ensureAside(): NodeAside {
    if (aside) return aside;
    aside = createNodeAside({
      doc,
      i18n,
      onOpen: (key) => void openNode(key),
      onClose: () => closeSelection(),
      onFocus: (key) => enterFocus(key),
      onExitFocus: () => exitFocus(),
      isFocused: (key) => focus?.key === key,
    });
    asideHost.replaceChildren(aside.aside.element);
    return aside;
  }

  function paintAside(key: string): void {
    if (!aside) return;
    if (detailState === "gone") aside.showGone();
    else if (detailState === "error") aside.showError(() => void openNode(key));
    else if (detail) aside.showDetail(detail, detailChats);
  }

  async function openNode(key: string, opener?: HTMLElement): Promise<void> {
    selectedKey = key;
    const token = ++nodeToken;
    const known: GraphNode | undefined = graph?.nodes.find((n) => n.key === key);
    detail = null;
    detailChats = [];
    detailState = "loading";
    listView.select(key);
    applyVisibility();
    const panel = ensureAside();
    asideHost.hidden = false;
    if (known) panel.showLoading(known);
    panel.aside.open(opener ?? null);
    if (viewMode === "map" && layout?.nodeByKey.has(key)) {
      // Keep the clicked note visible without making the map jump when the aside opens.
      canvasView.ensureNodeInView(key);
    }
    const chats = loadEvidenceChats(invoke, { kind: "node", nodeKey: key });
    try {
      const value = await invoke<unknown>("read_constellation_node", { key });
      if (!alive || token !== nodeToken) return;
      const parsed = asNodeDetail(value, key);
      if (parsed === "gone") {
        detail = null;
        detailState = "gone";
      } else if (parsed === null) {
        detail = null;
        detailState = "error";
      } else {
        detail = parsed;
        detailState = "idle";
      }
    } catch {
      if (!alive || token !== nodeToken) return;
      detailState = "error";
    }
    paintAside(key);
    if (detailState !== "idle" || !detail) return;
    const found = await chats;
    if (!alive || token !== nodeToken || found.length === 0) return;
    detailChats = found;
    paintAside(key);
  }

  function showReview(): void {
    if (staged.length === 0) return;
    reviewing?.destroy();
    reviewing = createReviewView(
      {
        doc,
        i18n,
        invoke,
        onDone: (changed) => {
          reviewing?.destroy();
          reviewing = null;
          reviewHost.replaceChildren();
          if (changed) {
            closeSelection();
            aside?.destroy();
            aside = null;
            focus = null;
            topic = null;
            void loadGraph(null);
          } else {
            syncUi();
          }
          void loadStaged();
        },
      },
      staged,
    );
    reviewHost.replaceChildren(reviewing.element);
    syncUi();
    reviewHost.querySelector<HTMLElement>('[data-ui2-control="review-title"]')?.focus();
  }

  function paintReviewBanner(): void {
    if (staged.length === 0 || reviewing) {
      reviewBannerHost.hidden = true;
      reviewBannerHost.replaceChildren();
      return;
    }
    reviewBannerHost.hidden = false;
    reviewBannerHost.replaceChildren(
      createUi2Banner(doc, {
        tone: "warn",
        title: i18n.t("constellation.review.bannerTitle"),
        message: i18n.t("constellation.review.bannerBody"),
        actionLabel: i18n.t("constellation.review.bannerAction"),
        onAction: showReview,
      }),
    );
  }

  function paintSearchLabels(): void {
    const label = searchFieldHost.querySelector("label");
    if (label) label.textContent = i18n.t("constellation.find.label");
    searchField.input.placeholder = i18n.t("constellation.find.placeholder");
    const showTruncatedHint = Boolean(graph?.nodes_truncated);
    searchHintEl.hidden = !showTruncatedHint;
    if (showTruncatedHint) {
      searchHintEl.textContent = i18n.t("constellation.find.truncatedHint");
    }
  }

  function paintViewSwitch(): void {
    viewSwitchHost.replaceChildren(
      createUi2Segmented<ViewMode>(doc, {
        ariaLabel: i18n.t("constellation.view.label"),
        options: [
          { value: "map", label: i18n.t("constellation.view.map") },
          { value: "list", label: i18n.t("constellation.view.list") },
        ],
        value: viewMode,
        onChange: (value) => {
          viewMode = value;
          syncViewHosts();
        },
      }),
    );
  }

  function paintTopicChips(): void {
    if (!graph || graph.topics.length <= 1) {
      topicChipsHost.hidden = true;
      topicChipsHost.replaceChildren();
      return;
    }
    // In Focus the Focus bar takes this row, so the map does not move down.
    topicChipsHost.hidden = focus !== null;
    topicChipsHost.dataset.expanded = String(allTopics);
    topicChipsHost.replaceChildren(
      createTopicChips({
        doc,
        i18n,
        topics: graph.topics,
        active: topic,
        expanded: allTopics,
        maxVisible: maxTopicsVisible,
        onPick: (slug) => pickTopic(slug),
        onExpand: (expanded) => {
          allTopics = expanded;
          paintTopicChips();
          topicChipsHost.querySelector<HTMLElement>("[data-ui2-topics-more]")?.focus();
        },
      }),
    );
  }

  function paintKindFilter(): void {
    if (!graph || graph.nodes.length === 0) {
      kindToggleHost.hidden = true;
      kindToggleHost.replaceChildren();
      kindStripHost.hidden = true;
      kindStripHost.replaceChildren();
      return;
    }
    const present = new Set<CuratedKind>(graph.nodes.map((n) => n.kind));
    const orderedKinds = KIND_ORDER.filter((k) => present.has(k));
    if (orderedKinds.length <= 1 && !kind) {
      kindToggleHost.hidden = true;
      kindToggleHost.replaceChildren();
      kindStripHost.hidden = true;
      kindStripHost.replaceChildren();
      return;
    }
    kindToggleHost.hidden = false;
    const summaryLabel = kind
      ? i18n.t("constellation.kind.filterSummaryActive", { kind: kindLabel(i18n.t, kind) })
      : i18n.t("constellation.kind.filterSummary");
    const toggleBtn = createUi2Button(doc, {
      label: summaryLabel,
      variant: "secondary",
      size: "sm",
      onClick: () => {
        kindOpen = !kindOpen;
        paintKindFilter();
      },
    });
    toggleBtn.dataset.ui2Control = "kind-filter-toggle";
    toggleBtn.setAttribute("aria-expanded", String(kindOpen));
    kindToggleHost.replaceChildren(toggleBtn);

    kindStripHost.hidden = !kindOpen;
    if (kindOpen) {
      const chips = createUi2ChipGroup(doc, {
        ariaLabel: i18n.t("constellation.kind.groupAria"),
        activeId: kind ?? "",
        items: [
          { id: "", label: i18n.t("constellation.kind.all") },
          ...orderedKinds.map((k) => ({ id: k, label: kindLabel(i18n.t, k) })),
        ],
        onChange: (id) => {
          kind = id === "" ? null : (id as CuratedKind);
          paintKindFilter();
          applyVisibility();
        },
      });
      kindStripHost.replaceChildren(chips);
    } else {
      kindStripHost.replaceChildren();
    }
  }

  function paintFocusBar(): void {
    topicChipsHost.hidden = !graph || graph.topics.length <= 1 || focus !== null;
    if (!focus || !layout) {
      focusBarHost.hidden = true;
      focusBarHost.replaceChildren();
      return;
    }
    const rootNode: LayoutNode | undefined = layout.nodeByKey.get(focus.key);
    if (!rootNode) {
      focusBarHost.hidden = true;
      focusBarHost.replaceChildren();
      return;
    }
    focusBarHost.hidden = false;
    const bar = doc.createElement("div");
    bar.className = "ui2-constellation-focus-bar";
    bar.dataset.ui2Control = "focus-bar";

    const title = doc.createElement("p");
    title.className = "ui2-constellation-focus-title";
    title.textContent = i18n.t("constellation.focus.bannerTitle", { title: rootNode.title });

    const actions = doc.createElement("div");
    actions.className = "ui2-constellation-focus-actions";
    const depthControl = createUi2Segmented<"1" | "2">(doc, {
      ariaLabel: i18n.t("constellation.focus.depthAria"),
      options: [
        { value: "1", label: i18n.t("constellation.focus.step1") },
        { value: "2", label: i18n.t("constellation.focus.step2") },
      ],
      value: String(focus.depth) as "1" | "2",
      onChange: (v) => setFocusDepth(v === "2" ? 2 : 1),
    });
    const exitBtn = createUi2Button(doc, {
      label: i18n.t("constellation.focus.exit"),
      variant: "secondary",
      size: "sm",
      onClick: () => exitFocus(),
    });
    exitBtn.dataset.ui2Control = "focus-bar-exit";
    actions.append(depthControl, exitBtn);
    bar.append(title, actions);
    focusBarHost.replaceChildren(bar);
  }

  function paintFootnotes(): void {
    if (!graph) {
      truncationEl.hidden = true;
      return;
    }
    if (graph.nodes_truncated && graph.edges_truncated) {
      truncationEl.hidden = false;
      truncationEl.textContent = i18n.t("constellation.truncatedBoth");
    } else if (graph.nodes_truncated) {
      truncationEl.hidden = false;
      truncationEl.textContent = i18n.t("constellation.truncatedNodes");
    } else if (graph.edges_truncated) {
      truncationEl.hidden = false;
      truncationEl.textContent = i18n.t("constellation.truncatedEdges");
    } else {
      truncationEl.hidden = true;
    }
  }

  function syncViewHosts(): void {
    root.dataset.view = viewMode;
    mapHost.hidden = viewMode !== "map";
    listHost.hidden = viewMode !== "list";
    paintFootnotes();
    if (viewMode === "map") {
      if (layout && !mapFittedWhileVisible) {
        canvasView.fitAll(true);
        mapFittedWhileVisible = true;
      } else {
        canvasView.refreshLabels();
      }
    }
  }

  function syncUi(): void {
    if (!alive) return;
    leadEl.textContent = i18n.t("constellation.lead");

    if (reviewing) {
      leadEl.hidden = true;
      reviewBannerHost.hidden = true;
      stateHost.hidden = true;
      workspaceEl.hidden = true;
      reviewHost.hidden = false;
      return;
    }

    reviewHost.hidden = true;
    paintReviewBanner();

    if (loading) {
      leadEl.hidden = false;
      stateHost.hidden = false;
      workspaceEl.hidden = true;
      stateHost.replaceChildren(createUi2LoadingSkeleton(doc, i18n.t("state.loading"), i18n));
      return;
    }
    if (failed || !graph) {
      leadEl.hidden = false;
      stateHost.hidden = false;
      workspaceEl.hidden = true;
      stateHost.replaceChildren(
        createUi2EmptyState(doc, {
          icon: "info",
          title: i18n.t("state.error"),
          body: i18n.t("state.errorHint"),
          actionLabel: i18n.t("action.retry"),
          onAction: () => void loadGraph(topic),
        }),
      );
      return;
    }
    if (graph.store_empty) {
      leadEl.hidden = false;
      stateHost.hidden = false;
      workspaceEl.hidden = true;
      stateHost.replaceChildren(
        createUi2EmptyState(doc, {
          icon: "map",
          title: i18n.t("constellation.empty.title"),
          body: i18n.t("constellation.empty.body"),
          actionLabel: i18n.t("constellation.empty.action"),
          onAction: () => {
            if (win) win.location.hash = ui2HashForPath("/connections");
          },
        }),
      );
      return;
    }

    // Live map comes first: omit verbose lead prose so the map fills the window without scrolling.
    leadEl.hidden = true;
    stateHost.hidden = true;
    stateHost.replaceChildren();
    workspaceEl.hidden = false;
    paintSearchLabels();
    paintViewSwitch();
    paintTopicChips();
    paintKindFilter();
    paintFocusBar();
    syncViewHosts();
  }

  const unsubscribe = i18n.subscribe(() => {
    if (!alive) return;
    if (reviewing) {
      reviewing.rebuild();
      return;
    }
    syncUi();
    canvasView.refreshLabels();
    if (layout && visibility) {
      listView.update({
        layout,
        visibility,
        focus,
        selectedKey,
        filterSignature: currentFilterSignature(),
      });
    }
    aside?.repaint();
  });

  syncUi();
  void loadGraph(null);
  void loadStaged();

  return {
    element: root,
    destroy() {
      alive = false;
      loadToken += 1;
      nodeToken += 1;
      cancelLayoutWork();
      topicsResizeObserver?.disconnect();
      topicsResizeObserver = null;
      unsubscribe();
      root.removeEventListener("keydown", onRootKeyDownCapture, true);
      reviewing?.destroy();
      reviewing = null;
      aside?.destroy();
      aside = null;
      canvasView.destroy();
      listView.destroy();
      graph = null;
      layout = null;
      visibility = null;
      detail = null;
      detailChats = [];
      staged = [];
      root.replaceChildren();
      root.remove();
    },
  };
}
