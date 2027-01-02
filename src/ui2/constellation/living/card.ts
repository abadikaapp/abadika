/** MP-WP43: the card of one chat. Title, app, date, "Not curated yet", Show full chat. */
import { displayTitle } from "../../chats/display-text.js";
import { providerName } from "../../chats/format.js";
import type { Ui2I18nController } from "../../i18n/index.js";
import { createUi2Button, createUi2Tag } from "../../ui-kit/index.js";
import type { LivingChats } from "./data.js";

const DATE_KEYS = [
  "livingMap.date.saved",
  "livingMap.date.updated",
  "livingMap.date.message",
  "livingMap.date.created",
] as const;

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

export function createLivingCard(
  doc: Document,
  i18n: Ui2I18nController,
  chats: LivingChats,
  node: number,
  actions: { open(): void; close(): void },
): HTMLElement {
  const card = doc.createElement("aside");
  card.className = "ui2-living-card";
  card.setAttribute("aria-label", i18n.t("livingMap.card.aria"));

  const head = doc.createElement("div");
  head.className = "ui2-living-card-head";
  const title = doc.createElement("h2");
  title.className = "ui2-h2";
  title.tabIndex = -1;
  title.textContent = chatTitle(i18n, chats, node);
  const close = createUi2Button(doc, {
    label: i18n.t("livingMap.card.close"), variant: "ghost", size: "sm", onClick: actions.close,
  });
  head.append(title, close);

  const meta = doc.createElement("p");
  meta.className = "ui2-living-meta";
  meta.textContent = appName(chats.apps[chats.app[node]!] ?? "");
  const date = doc.createElement("p");
  date.className = "ui2-living-meta";
  date.textContent = chatDate(i18n, chats, node);
  card.append(head, meta, date);
  if (chats.private[node]) card.append(createUi2Tag(doc, { label: i18n.t("livingMap.card.private") }));

  const heading = doc.createElement("h3");
  heading.className = "ui2-living-subhead";
  heading.textContent = i18n.t("livingMap.card.notCurated");
  const body = doc.createElement("p");
  body.className = "ui2-living-meta";
  body.textContent = i18n.t("livingMap.card.notCuratedBody");
  const open = createUi2Button(doc, { label: i18n.t("livingMap.card.open"), variant: "primary", onClick: actions.open });
  open.classList.add("ui2-living-open");
  card.append(heading, body, open);
  return card;
}
