import type { ConversationSummary } from "../../contracts.js";
import type { ClipboardWriter, Invoke } from "../../reader.js";
import type { Ui2PageContext, Ui2PageHandle } from "../shell/page.js";
import { createUi2Banner, createUi2Button } from "../ui-kit/index.js";
import { createArchiveList } from "./archive-list.js";
import { createChatReader, type ChatReaderHandle } from "./chat-reader.js";
import { displayTitle } from "./display-text.js";
import {
  asImportEngineStatus,
  createImportDialog,
  importErrorKey,
  type ImportEngineStatus,
  type ImportProgressEvent,
  type ImportProgressUpdates,
} from "./import-dialog.js";

export type { ImportProgressEvent, ImportProgressUpdates };

/**
 * Calls the listener after a browser capture was saved, and returns how to stop.
 * The signal carries no chat content; the page simply reads its list again.
 */
export type ArchiveUpdates = (listener: () => void) => () => void;

export interface ArchivePageDeps extends Ui2PageContext {
  invoke: Invoke;
  clipboard?: ClipboardWriter;
  archiveUpdates?: ArchiveUpdates;
  importProgress?: ImportProgressUpdates;
}

/** Where the "set up saving" action goes when the archive is empty. */
const CONNECTIONS_PATH = "/connections";
const IMPORT_POLL_MS = 1500;

/**
 * MP-UI2-06: the Archive destination. A list of everything saved or imported,
 * and a reader that looks like a chat app. Metadata sits behind Info.
 *
 * Import opens a three-step dialog over the native picker and import commands
 * (see import-dialog.ts). All calls go through the shell's epoch-fenced invoke.
 */
export function createArchivePage(deps: ArchivePageDeps): Ui2PageHandle {
  const { doc, i18n, invoke, clipboard } = deps;
  const root = doc.createElement("div");
  root.className = "ui2-stack";

  // List view
  const listView = doc.createElement("div");
  listView.className = "ui2-stack";
  const head = doc.createElement("div");
  head.className = "ui2-chats-head";
  const lead = doc.createElement("p");
  lead.className = "ui2-lead";
  let importButton: HTMLButtonElement | undefined;

  const list = createArchiveList({
    doc,
    i18n,
    onOpen: (summary) => openChat(summary),
    onRetry: () => { void loadList(); },
    ...(deps.navigate ? { onSetup: () => deps.navigate?.(CONNECTIONS_PATH) } : {}),
  });
  const importStatusEl = doc.createElement("div");
  importStatusEl.hidden = true;
  listView.append(head, importStatusEl, list.element);

  let listVersion = 0;
  let loaded = false;
  let refreshing = false;
  let importStatus: ImportEngineStatus | null = null;
  let importTimer: ReturnType<typeof setTimeout> | undefined;
  let syncingEngine = false;

  function paintHead(): void {
    lead.textContent = i18n.t("arch.lead");
    importButton = createUi2Button(doc, {
      label: i18n.t("action.import"),
      variant: "primary",
      icon: "plus",
      onClick: () => importDialog.open(importButton ?? null),
    });
    importButton.setAttribute("aria-haspopup", "dialog");
    const refresh = createUi2Button(doc, {
      label: i18n.t("arch.refresh"),
      onClick: () => { void refreshFromButton(refresh); },
    });
    const actions = doc.createElement("div");
    actions.className = "ui2-row-flex";
    actions.append(refresh, importButton);
    head.replaceChildren(lead, actions);
  }
  let alive = true;
  function isImportRunning(): boolean {
    return importStatus?.state === "running" || importDialog.isBusy();
  }

  function paintImportBanner(): void {
    importStatusEl.replaceChildren();
    if (isImportRunning()) {
      importStatusEl.hidden = false;
      const cancelling = importStatus?.state === "running" && importStatus.cancelling;
      const banner = createUi2Banner(doc, {
        tone: "neutral",
        title: i18n.t(cancelling ? "imp.stopping" : "imp.runT"),
        message: i18n.t("imp.runBannerNote"),
        actionLabel: i18n.t("imp.viewProgress"),
        onAction: () => importDialog.open(importButton ?? null),
      });
      banner.dataset.ui2ImportStatus = "running";
      importStatusEl.append(banner);
      return;
    }
    if (!importStatus || importStatus.state === "idle" || importDialog.isShowingResult()) {
      importStatusEl.hidden = true;
      return;
    }
    importStatusEl.hidden = false;
    const seq = importStatus.seq;
    if (importStatus.state === "failed") {
      const key = importErrorKey(importStatus.errorCode);
      const banner = createUi2Banner(doc, {
        tone: key === "imp.err.cancelled" ? "neutral" : "warn",
        title: i18n.t(key === "imp.err.cancelled" ? "imp.stoppedT" : "imp.failedT"),
        message: i18n.t(key),
        actionLabel: i18n.t("action.dismiss"),
        onAction: () => { void dismissImportStatus(seq); },
      });
      banner.dataset.ui2ImportStatus = "failed";
      importStatusEl.append(banner);
      return;
    }
    if (importStatus.state !== "succeeded") return;
    const locale = i18n.getLocale() === "id" ? "id-ID" : "en-US";
    const rules = new Intl.PluralRules(locale);
    const totalImported = importStatus.receipts.reduce((sum, r) => sum + (r.ok ? r.imported : 0), 0);
    const failedFiles = importStatus.receipts.filter((r) => !r.ok).length;
    const addedText = i18n.t(
      rules.select(totalImported) === "one" ? "imp.r.added.one" : "imp.r.added.other",
      { n: i18n.formatNumber(totalImported) },
    );
    const message = failedFiles > 0
      ? `${addedText} · ${i18n.t(
          rules.select(failedFiles) === "one" ? "imp.r.failedFiles.one" : "imp.r.failedFiles.other",
          { n: i18n.formatNumber(failedFiles) },
        )}`
      : addedText;
    const banner = createUi2Banner(doc, {
      tone: failedFiles > 0 ? "warn" : "ok",
      title: i18n.t("imp.doneT"),
      message,
      actionLabel: i18n.t("action.dismiss"),
      onAction: () => { void dismissImportStatus(seq); },
    });
    banner.dataset.ui2ImportStatus = "succeeded";
    importStatusEl.append(banner);
  }

  function scheduleImportPoll(): void {
    clearTimeout(importTimer);
    if (!alive || !isImportRunning()) return;
    importTimer = setTimeout(() => {
      void refreshImportStatus();
    }, IMPORT_POLL_MS);
  }

  async function refreshImportStatus(): Promise<void> {
    const wasRunning = isImportRunning();
    try {
      const parsed = asImportEngineStatus(await invoke<unknown>("get_import_status", {}));
      if (!alive) return;
      if (parsed) {
        importStatus = parsed;
        syncingEngine = true;
        try {
          importDialog.syncEngineStatus(parsed);
        } finally {
          syncingEngine = false;
        }
        paintImportBanner();
        scheduleImportPoll();
        return;
      }
    } catch {
      // Keep the last known status; never invent idle on failure.
    }
    if (!alive) return;
    if (wasRunning) {
      paintImportBanner();
      scheduleImportPoll();
    }
  }

  async function dismissImportStatus(seq: number): Promise<void> {
    try {
      const parsed = asImportEngineStatus(await invoke<unknown>("acknowledge_import_status", { seq }));
      if (!alive) return;
      if (parsed) importStatus = parsed;
      paintImportBanner();
    } catch {
      // Keep the banner visible if acknowledging failed.
    }
  }

  const importDialog = createImportDialog({
    doc,
    host: root,
    i18n,
    invoke,
    ...(deps.importProgress ? { importProgress: deps.importProgress } : {}),
    onStarted: () => { void refreshImportStatus(); },
    onResultClosed: (seq) => { void dismissImportStatus(seq); },
    onImported: () => {
      if (!alive) return;
      void reloadList(false);
      if (!syncingEngine) void refreshImportStatus();
    },
  });
  paintHead();
  root.append(listView);

  let reader: ChatReaderHandle | undefined;
  let openedId: string | null = null;

  /** The chat chosen in Search or on Home, opened once the list is known. */
  let toOpen = deps.open?.kind === "chat" ? deps.open.id : null;

  async function loadList(): Promise<void> {
    loaded = false;
    list.setLoading();
    await reloadList(true);
  }

  /**
   * Read the list again without a skeleton. When `reportFailure` is false a
   * failed read leaves the list that is already on screen.
   */
  async function reloadList(reportFailure: boolean): Promise<void> {
    const version = ++listVersion;
    try {
      const result = await invoke<ConversationSummary[]>("list_conversations", {});
      if (!alive || version !== listVersion) return;
      list.setSummaries(result, loaded);
      loaded = true;
      const wanted = toOpen === null ? undefined : result.find((item) => item.id === toOpen);
      toOpen = null;
      if (wanted) openChat(wanted);
    } catch {
      if (!alive || version !== listVersion) return;
      if (reportFailure || !loaded) {
        loaded = false;
        list.setError();
      }
    }
  }

  // The button keeps focus: it is marked busy, never disabled.
  async function refreshFromButton(button: HTMLButtonElement): Promise<void> {
    if (refreshing) return;
    refreshing = true;
    button.setAttribute("aria-busy", "true");
    await reloadList(true);
    refreshing = false;
    button.removeAttribute("aria-busy");
  }

  function closeChat(): void {
    if (!reader) return;
    const restore = openedId;
    reader.destroy();
    reader = undefined;
    openedId = null;
    listView.hidden = false;
    deps.setDetail?.(null);
    if (restore) list.focusRow(restore);
  }

  function openChat(summary: ConversationSummary): void {
    if (reader) return;
    openedId = summary.id;
    listView.hidden = true;
    reader = createChatReader({
      doc, i18n, invoke, clipboard, summary,
      onBack: closeChat,
      onTitle: (title) => deps.setDetail?.({ title: displayTitle(title, summary.provider), onBack: closeChat }),
    });
    root.append(reader.element);
    deps.setDetail?.({ title: displayTitle(summary.title, summary.provider) || i18n.t("arch.untitled"), onBack: closeChat });
    reader.focusTitle();
  }

  const unsubscribe = i18n.subscribe(() => {
    paintHead();
    paintImportBanner();
    importDialog.rebuild();
    list.rebuild();
    reader?.rebuild();
  });

  const stopUpdates = deps.archiveUpdates?.(() => { if (alive) void reloadList(false); });

  void loadList();
  void refreshImportStatus();

  return {
    element: root,
    destroy() {
      alive = false;
      listVersion += 1;
      clearTimeout(importTimer);
      unsubscribe();
      stopUpdates?.();
      importDialog.destroy();
      reader?.destroy();
      reader = undefined;
      list.destroy();
      root.replaceChildren();
      root.remove();
    },
  };
}
