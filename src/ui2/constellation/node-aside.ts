import type { Ui2I18nController } from "../i18n/index.js";
import {
  createUi2Aside,
  createUi2Button,
  type Ui2AsideHandle,
} from "../ui-kit/index.js";
import type { EvidenceChat } from "../memory/types.js";
import { renderCuratedDetailSections, renderCuratedTags } from "./item-sections.js";
import type { GraphNode, NodeDetail } from "./types.js";

export interface NodeAsideDeps {
  doc: Document;
  i18n: Ui2I18nController;
  /** Open another item (a related or replacing one) in the same aside. */
  onOpen(key: string): void;
  onClose(): void;
  /** Enter Focus mode centered on this item (MP-CONST-02). */
  onFocus?(key: string): void;
  /** Return to the full map when this item is already focused. */
  onExitFocus?(): void;
  /** Check whether Focus mode is currently anchored on `key`. */
  isFocused?(key: string): boolean;
}

export interface NodeAside {
  readonly aside: Ui2AsideHandle;
  showLoading(node: GraphNode): void;
  /** `chats` are the archive chats behind the item; the section is left out when empty. */
  showDetail(detail: NodeDetail, chats?: readonly EvidenceChat[]): void;
  showGone(): void;
  showError(retry: () => void): void;
  repaint(): void;
  destroy(): void;
}

/** The aside for one item: summary, focus button, where it came from, what replaced it, related items and link evidence. */
export function createNodeAside(deps: NodeAsideDeps): NodeAside {
  const { doc, i18n } = deps;
  let paint: () => void = () => undefined;

  const aside = createUi2Aside(doc, {
    title: i18n.t("constellation.aside.title"),
    closeLabel: i18n.t("action.close"),
    onClose: () => deps.onClose(),
  });
  aside.element.classList.add("ui2-constellation-aside");

  function setBody(...children: Array<Node>): void {
    aside.body.replaceChildren(...children);
  }

  function note(text: string, className = "ui2-field-hint"): HTMLElement {
    const p = doc.createElement("p");
    p.className = className;
    p.textContent = text;
    return p;
  }

  function focusAction(key: string): HTMLElement | null {
    if (!deps.onFocus) return null;
    const focused = deps.isFocused?.(key) ?? false;
    const row = doc.createElement("div");
    row.className = "ui2-row-flex";
    const btn = createUi2Button(doc, {
      label: focused ? i18n.t("constellation.focus.exit") : i18n.t("constellation.focus.action"),
      variant: "secondary",
      size: "sm",
      onClick: () => {
        if (focused) deps.onExitFocus?.();
        else deps.onFocus?.(key);
      },
    });
    btn.dataset.ui2Control = focused ? "exit-focus" : "focus-node";
    row.append(btn);
    return row;
  }

  function syncChromeLabels(): void {
    const heading = aside.element.querySelector("h3");
    if (heading) heading.textContent = i18n.t("constellation.aside.title");
    const close = aside.element.querySelector<HTMLButtonElement>(".ui2-card-head button");
    if (close) {
      close.setAttribute("aria-label", i18n.t("action.close"));
      const span = close.querySelector("span");
      if (span) span.textContent = i18n.t("action.close");
    }
  }

  function render(detail: NodeDetail, chats: readonly EvidenceChat[]): void {
    syncChromeLabels();
    const title = doc.createElement("h4");
    title.className = "ui2-h3 ui2-constellation-aside-title";
    title.textContent = detail.title;
    const focusEl = focusAction(detail.key);
    setBody(
      title,
      renderCuratedTags(doc, i18n, detail),
      ...(focusEl ? [focusEl] : []),
      ...renderCuratedDetailSections({
        doc,
        i18n,
        detail,
        chats,
        headingTag: "h4",
        onOpen: (key) => deps.onOpen(key),
      }),
    );
  }

  function showLoadingNow(node: GraphNode): void {
    syncChromeLabels();
    const title = doc.createElement("h4");
    title.className = "ui2-h3 ui2-constellation-aside-title";
    title.textContent = node.title;
    const focusEl = focusAction(node.key);
    setBody(
      title,
      ...(focusEl ? [focusEl] : []),
      note(node.summary, "ui2-constellation-summary"),
      note(i18n.t("constellation.aside.loading")),
    );
  }

  return {
    aside,
    showLoading(node) {
      paint = () => showLoadingNow(node);
      showLoadingNow(node);
    },
    showDetail(detail, chats = []) {
      paint = () => render(detail, chats);
      render(detail, chats);
    },
    showGone() {
      paint = () => {
        syncChromeLabels();
        setBody(note(i18n.t("constellation.aside.gone")));
      };
      paint();
    },
    showError(retry) {
      paint = () => {
        syncChromeLabels();
        setBody(
          note(i18n.t("state.error"), "ui2-lead"),
          note(i18n.t("state.errorHint")),
          createUi2Button(doc, { label: i18n.t("action.retry"), variant: "secondary", onClick: retry }),
        );
      };
      paint();
    },
    repaint() {
      paint();
    },
    destroy() {
      aside.element.remove();
    },
  };
}
