import type { Invoke } from "../../reader.js";
import type { Ui2I18nController } from "../i18n/index.js";

/**
 * Hand the tray menu and its first-close notification their words in the
 * current language. The desktop has English defaults until this arrives.
 */
export function pushTrayText(i18n: Ui2I18nController, invoke: Invoke): void {
  const text = {
    open: i18n.t("tray.open"),
    lock: i18n.t("tray.lock"),
    quit: i18n.t("tray.quit"),
    notice_title: i18n.t("tray.noticeTitle"),
    notice_body: i18n.t("tray.noticeBody"),
  };
  try {
    void Promise.resolve(invoke("set_tray_text", { text })).catch(() => undefined);
  } catch {
    // Not available (tests, older desktop build): the tray keeps its words.
  }
}
