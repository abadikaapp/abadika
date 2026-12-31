import type { Ui2I18nController, Ui2TranslationKey } from "../i18n/index.js";
import {
  createUi2Button,
  createUi2EmptyState,
  createUi2ListCard,
  createUi2ListRow,
} from "../ui-kit/index.js";
import { kindLabel, relLabel, statusLabel } from "./labels.js";
import type { LayoutNode, MapLayout } from "./map/layout.js";
import type { FocusTarget, VisibilityState } from "./map/visibility.js";

/** Decision 8: page the accessible list 100 rows at a time. */
export const LIST_PAGE_SIZE = 100;

export interface ListViewDeps {
  doc: Document;
  i18n: Ui2I18nController;
  onSelect(node: LayoutNode, opener: HTMLElement): void;
  onExitFocus(): void;
}

export interface ListView {
  readonly element: HTMLElement;
  update(params: {
    layout: MapLayout;
    visibility: VisibilityState;
    focus: FocusTarget | null;
    selectedKey: string | null;
    filterSignature: string;
  }): void;
  select(key: string | null): void;
  getPage(): number;
  destroy(): void;
}

function listCountText(i18n: Ui2I18nController, count: number): string {
  const tag = i18n.getLocale() === "id" ? "id-ID" : "en-US";
  const form = new Intl.PluralRules(tag).select(count) === "one" ? "one" : "other";
  return i18n.t(`constellation.list.count.${form}` as Ui2TranslationKey, {
    count: i18n.formatNumber(count),
  });
}

/**
 * Accessible, paged (100 rows/page) list view for Constellation.
 * Supports search, topic, kind and Focus (grouped by relation), with a polite
 * live region announcing the matching count.
 */
export function createListView(deps: ListViewDeps): ListView {
  const { doc, i18n } = deps;
  const root = doc.createElement("div");
  root.className = "ui2-stack ui2-constellation-list-wrap";

  const live = doc.createElement("p");
  live.className = "ui2-field-hint";
  live.setAttribute("role", "status");
  live.setAttribute("aria-live", "polite");
  live.dataset.ui2ConstellationListCount = "true";

  const body = doc.createElement("div");
  body.className = "ui2-stack";
  root.append(live, body);

  let page = 1;
  let lastFilterSig = "";
  let currentLayout: MapLayout | null = null;
  let currentVisibility: VisibilityState | null = null;
  let currentFocus: FocusTarget | null = null;
  let currentSelectedKey: string | null = null;
  const rows = new Map<string, HTMLElement>();

  function buildRow(node: LayoutNode): HTMLElement {
    const row = createUi2ListRow(doc, {
      title: node.title,
      meta: i18n.t("constellation.item.meta", {
        kind: kindLabel(i18n.t, node.kind),
        topic: node.topicName,
      }),
      ...(node.status !== "active"
        ? { tag: { label: statusLabel(i18n.t, node.status) ?? "", tone: "muted" as const } }
        : {}),
      onClick: () => deps.onSelect(node, row),
    });
    row.setAttribute("aria-pressed", String(node.key === currentSelectedKey));
    rows.set(node.key, row);
    return row;
  }

  function renderFocusList(
    layout: MapLayout,
    vis: VisibilityState,
  ): void {
    const rootNode = layout.nodes[vis.focusRootIndex];
    const totalShown = vis.listMatchedIndices.length;
    live.textContent = listCountText(i18n, totalShown);

    const rootHeading = doc.createElement("h4");
    rootHeading.className = "ui2-h3";
    rootHeading.textContent = i18n.t("constellation.focus.listRoot");
    const rootCard = createUi2ListCard(doc, [buildRow(rootNode)]);
    body.append(rootHeading, rootCard);

    const allowedSet = new Set(vis.listMatchedIndices);
    const directGroups = new Map<string, LayoutNode[]>();
    const secondStep: LayoutNode[] = [];

    for (const [nodeIdx, info] of vis.focusNeighbors.entries()) {
      if (!allowedSet.has(nodeIdx)) continue;
      const node = layout.nodes[nodeIdx];
      if (info.depth === 1) {
        const primary = info.rels[0];
        const groupLabel = primary
          ? relLabel(i18n.t, primary.rel, primary.outgoing)
          : i18n.t("constellation.aside.related");
        let list = directGroups.get(groupLabel);
        if (!list) {
          list = [];
          directGroups.set(groupLabel, list);
        }
        list.push(node);
      } else {
        secondStep.push(node);
      }
    }

    if (directGroups.size === 0 && secondStep.length === 0) {
      const none = doc.createElement("p");
      none.className = "ui2-field-hint";
      none.textContent =
        vis.focusNeighbors.size === 0
          ? i18n.t("constellation.focus.noNeighbors")
          : i18n.t("constellation.noMatch.body");
      body.append(none);
    } else {
      for (const [groupLabel, groupNodes] of [...directGroups.entries()].sort((a, b) =>
        a[0].localeCompare(b[0]),
      )) {
        const h = doc.createElement("h4");
        h.className = "ui2-h3";
        h.textContent = groupLabel;
        body.append(h, createUi2ListCard(doc, groupNodes.map(buildRow)));
      }
      if (secondStep.length > 0) {
        const h2 = doc.createElement("h4");
        h2.className = "ui2-h3";
        h2.textContent = i18n.t("constellation.focus.listSecondStep");
        body.append(h2, createUi2ListCard(doc, secondStep.map(buildRow)));
      }
    }

    const backWrap = doc.createElement("div");
    backWrap.className = "ui2-row-flex";
    const backBtn = createUi2Button(doc, {
      label: i18n.t("constellation.focus.exit"),
      variant: "secondary",
      size: "sm",
      onClick: () => deps.onExitFocus(),
    });
    backBtn.dataset.ui2Control = "list-exit-focus";
    backWrap.append(backBtn);
    body.append(backWrap);
  }

  function render(focusPageControl?: "prev" | "next"): void {
    rows.clear();
    body.replaceChildren();
    if (!currentLayout || !currentVisibility) return;
    const layout = currentLayout;
    const vis = currentVisibility;

    if (currentFocus && vis.focusRootIndex >= 0) {
      renderFocusList(layout, vis);
      return;
    }

    const total = vis.listMatchedIndices.length;
    live.textContent = listCountText(i18n, total);

    if (total === 0) {
      body.append(
        createUi2EmptyState(doc, {
          icon: "search",
          title: i18n.t("constellation.noMatch.title"),
          body: i18n.t("constellation.noMatch.body"),
        }),
      );
      return;
    }

    const totalPages = Math.max(1, Math.ceil(total / LIST_PAGE_SIZE));
    if (page > totalPages) page = totalPages;
    if (page < 1) page = 1;

    const start = (page - 1) * LIST_PAGE_SIZE;
    const slice = vis.listMatchedIndices.slice(start, start + LIST_PAGE_SIZE);
    const card = createUi2ListCard(
      doc,
      slice.map((idx) => buildRow(layout.nodes[idx])),
    );
    card.setAttribute("role", "group");
    card.setAttribute("aria-label", i18n.t("constellation.list.label"));
    body.append(card);

    if (totalPages > 1) {
      const pager = doc.createElement("div");
      pager.className = "ui2-constellation-pager";
      const prevBtn = createUi2Button(doc, {
        label: i18n.t("constellation.list.prev"),
        variant: "secondary",
        size: "sm",
        disabled: page <= 1,
        onClick: () => {
          if (page <= 1) return;
          page -= 1;
          render("prev");
        },
      });
      prevBtn.dataset.ui2ListPage = "prev";
      const info = doc.createElement("span");
      info.className = "ui2-field-hint";
      info.textContent = i18n.t("constellation.list.page", {
        page: i18n.formatNumber(page),
        total: i18n.formatNumber(totalPages),
      });
      const nextBtn = createUi2Button(doc, {
        label: i18n.t("constellation.list.next"),
        variant: "secondary",
        size: "sm",
        disabled: page >= totalPages,
        onClick: () => {
          if (page >= totalPages) return;
          page += 1;
          render("next");
        },
      });
      nextBtn.dataset.ui2ListPage = "next";
      pager.append(prevBtn, info, nextBtn);
      body.append(pager);

      // Keep keyboard focus in place when paging (Section 4).
      if (focusPageControl === "prev") {
        (prevBtn.disabled ? nextBtn : prevBtn).focus();
      } else if (focusPageControl === "next") {
        (nextBtn.disabled ? prevBtn : nextBtn).focus();
      }
    }
  }

  return {
    element: root,
    update({ layout, visibility, focus, selectedKey, filterSignature }) {
      if (filterSignature !== lastFilterSig) {
        page = 1;
        lastFilterSig = filterSignature;
      }
      currentLayout = layout;
      currentVisibility = visibility;
      currentFocus = focus;
      currentSelectedKey = selectedKey;
      render();
    },
    select(key) {
      currentSelectedKey = key;
      for (const [k, row] of rows) {
        row.setAttribute("aria-pressed", String(k === key));
      }
    },
    getPage: () => page,
    destroy() {
      rows.clear();
      currentLayout = null;
      currentVisibility = null;
      root.replaceChildren();
      root.remove();
    },
  };
}
