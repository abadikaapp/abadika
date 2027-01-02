import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import type { Invoke } from "../src/reader.js";
import { createI18nController } from "../src/ui2/i18n/index.js";
import { createSettingsPage } from "../src/ui2/settings/page.js";
import { backupErrorKey, backupStamp, isFullPath, joinBackupPath } from "../src/ui2/settings/types.js";
import { createUi2Preferences, sanitizeUi2Preferences, UI2_PREFERENCES_STORAGE_KEY } from "../src/ui2/shell/preferences.js";
import { fenceUi2EpochInvoke, mountUi2Shell } from "../src/ui2/shell/shell.js";
import { createUi2Pages } from "../src/ui2/shell/pages.js";

// Synthetic only: no real user folder appears in this file.
const PARENT = "C:\\Users\\synthetic-owner\\Backups";
const NOW = new Date(2026, 11, 6, 14, 30, 0);
const EPOCH = 424242;
const GENERATION = 987654;

interface RigOptions {
  update?: () => string;
  storage?: () => unknown;
  clear?: () => unknown;
  mode?: "encrypted" | "legacy";
  fail?: readonly string[];
  backup?: (args: Record<string, unknown>) => unknown;
  pick?: () => unknown;
  rebuild?: () => unknown;
  locale?: "en" | "id";
  stored?: string;
  invokeWrap?: (invoke: Invoke) => Invoke;
}

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return { data, getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); } };
}

function rig(options: RigOptions = {}) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { pretendToBeVisual: true });
  const doc = dom.window.document;
  Object.assign(globalThis, { document: doc, window: dom.window });
  const calls: Array<{ command: string; args: Record<string, unknown> }> = [];
  const raw: Invoke = async <T>(command: string, args: Record<string, unknown> = {}) => {
    calls.push({ command, args });
    if (options.fail?.includes(command)) throw new Error(`MP_STATE_IO:${PARENT} failed`);
    switch (command) {
      case "get_security_status":
        return { configured: true, locked: false, epoch: EPOCH, retry_after_ms: 0, vault_mode: options.mode ?? "encrypted" } as T;
      case "get_archive_index_stats":
        return { sources: 3, revisions: 55555, chunks: 77777, generation: GENERATION, inserted_revisions: 0, update: options.update?.() ?? "ready" } as T;
      case "rebuild_archive_index": {
        const value = options.rebuild ? options.rebuild() : { sources: 4, revisions: 55556, chunks: 77778, generation: GENERATION + 1, inserted_revisions: 1 };
        if (value instanceof Error) throw value;
        return value as T;
      }
      case "create_vault_online_backup": {
        const value = options.backup ? options.backup(args) : { version: 1, vault_id_b64: "c3ludGhldGljLXZhdWx0LWlk", generation: args.generation, count: 12 };
        if (value instanceof Error) throw value;
        return value as T;
      }
      case "pick_backup_folder": {
        const value = await options.pick?.();
        if (value instanceof Error) throw value;
        return value as T;
      }
      case "get_vault_state_migration_status":
        return { current_version: 10, target_version: 10, migration_required: false } as T;
      case "get_storage_use":
        return (options.storage ? options.storage() : { archive: 1_240_000_000, search: 84_400_000, cache: 79_800_000 }) as T;
      case "clear_app_cache": {
        const value = options.clear?.();
        if (value instanceof Error) throw value;
        return undefined as T;
      }
      case "get_auto_lock_settings":
        return { lock_with_windows: true, idle_minutes: 30 } as T;
      case "set_lock_with_windows":
        return { lock_with_windows: args.enabled, idle_minutes: 30 } as T;
      case "set_idle_lock_minutes":
        return { lock_with_windows: true, idle_minutes: args.minutes } as T;
      case "get_autostart":
        return { enabled: false } as T;
      case "set_autostart":
        return { enabled: args.enabled } as T;
      case "change_password":
        return undefined as T;
      case "get_local_mcp_status":
        return { running: true } as T;
      case "get_hosted_tunnel_status":
        return { running: false, connection_verified: false } as T;
      case "get_vault_backup_status":
        return { state: "idle" } as T;
      case "acknowledge_vault_backup_status":
        return { state: "idle" } as T;
      default:
        throw new Error(`unexpected ${command}`);
    }
  };
  const invoke = options.invokeWrap ? options.invokeWrap(raw) : raw;
  const storage = memoryStorage(options.stored ? { [UI2_PREFERENCES_STORAGE_KEY]: options.stored } : {});
  const i18n = createI18nController({ initialLocale: options.locale ?? "en", storage: { getItem: () => null, setItem: () => {} } });
  const preferences = createUi2Preferences({ storage });
  const detach = preferences.attach(doc.documentElement);
  const locks: number[] = [];
  const page = createSettingsPage({ doc, i18n, invoke, preferences, lock: () => { locks.push(1); }, now: () => NOW });
  doc.getElementById("root")!.append(page.element);
  const settle = async () => {
    for (let i = 0; i < 12; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  };
  const control = <T extends HTMLElement = HTMLButtonElement>(name: string) => page.element.querySelector<T>(`[data-ui2-control="${name}"]`);
  const dialog = () => page.element.querySelector<HTMLElement>('[data-ui2-dialog="backup"]')!;
  const dialogOpen = () => !(dialog().parentElement as HTMLElement).hidden;
  const button = (label: string, scope: ParentNode = page.element) =>
    [...scope.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === label);
  const rowText = (title: string) =>
    [...page.element.querySelectorAll<HTMLElement>(".ui2-settings-row")].find((row) => row.querySelector(".ui2-settings-title")?.textContent === title)?.textContent ?? "";
  const type = (input: HTMLInputElement, value: string) => {
    input.value = value;
    input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  };
  return { dom, doc, page, calls, i18n, preferences, storage, detach, locks, settle, control, dialog, dialogOpen, button, rowText, type };
}

/** Machine detail that must never be in a default view: epochs, generations, counts, IDs, paths, codes. */
const RAW = new RegExp([String(EPOCH), String(GENERATION), "55555", "77777", "c3ludGhl", "synthetic-owner", "Users", "C:\\\\", "MP_", "E_[A-Z]", "legacy", "vault_mode"].join("|"));

/** The default view: everything except the collapsed Technical details. */
function defaultView(element: HTMLElement): string {
  const copy = element.cloneNode(true) as HTMLElement;
  for (const details of copy.querySelectorAll("details[data-ui2-technical-details]")) details.remove();
  return copy.innerHTML;
}

function assertNoRaw(html: string) {
  assert.doesNotMatch(html, RAW, "no IDs, epochs, generations, paths or codes in the default view");
}

test("helpers: full paths, the new backup folder, the stamp and fixed error sentences", () => {
  assert.equal(isFullPath("D:\\Backups"), true);
  assert.equal(isFullPath("\\\\server\\share"), true);
  assert.equal(isFullPath("/home/x"), true);
  assert.equal(isFullPath("Backups"), false);
  assert.equal(isFullPath("D:Backups"), false);
  assert.equal(joinBackupPath("D:\\Backups\\", "Abadika backup 1"), "D:\\Backups\\Abadika backup 1");
  assert.equal(joinBackupPath("C:\\", "x"), "C:\\x");
  assert.equal(joinBackupPath("/srv/b//", "x"), "/srv/b/x");
  assert.equal(backupStamp(NOW), "2026-12-06 1430");
  assert.equal(backupErrorKey(new Error("MP_VAULT_BACKUP_ABSOLUTE_DESTINATION_REQUIRED")), "set.bk.errPath");
  assert.equal(backupErrorKey("MP_VAULT_ENCRYPTED_OWNER_ONLY"), "set.bk.errEnc");
  assert.equal(backupErrorKey(new Error("MP_UI_SESSION_EXPIRED")), "set.bk.errLocked");
  assert.equal(backupErrorKey(new Error(`MP_INDEX_UNSAFE_PATH:${PARENT} exists`)), "set.bk.errSave");
  assert.deepEqual(sanitizeUi2Preferences({ theme: "neon", density: "compact", reducedMotion: "yes", mapName: "Atlas" }),
    { theme: "system", density: "compact", reducedMotion: false, mapName: "Atlas" });
});

test("default view: three cards, plain words, nothing technical outside the collapsed details", async () => {
  const r = rig();
  assert.match(r.rowText("Encryption"), /Checking…/, "backend rows say Checking… until answered");
  await r.settle();
  const titles = [...r.page.element.querySelectorAll(".ui2-settings-card h3")].map((h) => h.textContent);
  assert.deepEqual(titles, ["Preferences", "Privacy & lock", "Storage & maintenance"]);
  assert.match(r.rowText("Encryption"), /needs your password on this Windows account, or your recovery code\. It does not stop malware.*On/);
  assert.match(r.rowText("Search"), /Search covers 3 chats\..*Ready/);
  assert.match(r.rowText("Restore from a backup"), /Restore \(coming later\)/);
  assert.equal(r.control("restore")!.disabled, true, "restore is not faked");
  assert.equal(r.control("backup")!.disabled, false);
  assertNoRaw(defaultView(r.page.element));
  const details = r.page.element.querySelector<HTMLDetailsElement>("details[data-ui2-technical-details]")!;
  assert.equal(details.open, false, "Technical details start collapsed");
  assert.match(details.textContent ?? "", new RegExp(`Search generation.*${GENERATION}`));
  assert.match(details.textContent ?? "", /Local AI access listener.*Running/);
  assert.match(details.textContent ?? "", /Remote connection verified.*No/);
  assert.doesNotMatch(details.textContent ?? "", new RegExp(`${EPOCH}|c3ludGhl`), "no epoch or vault ID even in details");
  r.page.destroy();
});

test("Lock with Windows is on by default, says what off means, and saves at once", async () => {
  const r = rig();
  await r.settle();
  assert.equal(r.control("lock-windows")!.getAttribute("aria-checked"), "true");
  assert.match(r.rowText("Lock with Windows"), /cannot read your archive and your browser cannot save/);
  r.control("lock-windows")!.click();
  await r.settle();
  assert.deepEqual(r.calls.at(-1), { command: "set_lock_with_windows", args: { enabled: false } });
  assert.equal(r.control("lock-windows")!.getAttribute("aria-checked"), "false");
  assert.match(r.rowText("Lock with Windows"), /anyone who gets into your Windows session finds the archive open/);
  r.page.destroy();
});

test("the idle lock starts at 30 minutes, saves a longer time or never, and says what never means", async () => {
  const r = rig();
  await r.settle();
  const select = () => r.control("idle-lock") as unknown as HTMLSelectElement;
  assert.equal(select().value, "30");
  assert.deepEqual([...select().options].map((option) => option.textContent), ["After 30 minutes", "After 1 hour", "After 4 hours", "Never"]);
  select().value = "0";
  select().dispatchEvent(new r.dom.window.Event("change"));
  await r.settle();
  assert.deepEqual(r.calls.at(-1), { command: "set_idle_lock_minutes", args: { minutes: 0 } });
  assert.match(r.rowText("Lock Abadika now"), /not after time without use/);
  r.page.destroy();
});

test("an idle lock change that is not saved keeps the old time and says so", async () => {
  const r = rig({ fail: ["set_idle_lock_minutes"] });
  await r.settle();
  const select = () => r.control("idle-lock") as unknown as HTMLSelectElement;
  select().value = "0";
  select().dispatchEvent(new r.dom.window.Event("change"));
  await r.settle();
  assert.equal(select().value, "30");
  assert.equal(select().disabled, false);
  assert.match(r.doc.body.textContent ?? "", /That setting was not saved\./);
  r.page.destroy();
});

test("Start with Windows is off by default, turns on at once and says when it was not saved (EN and ID)", async () => {
  const r = rig();
  await r.settle();
  assert.equal(r.control("autostart")!.getAttribute("aria-checked"), "false");
  assert.match(r.rowText("Start with Windows"), /Off\. When on, Abadika opens when you sign in to Windows and asks for your password\./);
  r.control("autostart")!.click();
  await r.settle();
  assert.deepEqual(r.calls.at(-1), { command: "set_autostart", args: { enabled: true } });
  assert.equal(r.control("autostart")!.getAttribute("aria-checked"), "true");
  assert.equal(r.doc.activeElement, r.control("autostart"), "focus stays on the switch");
  r.i18n.setLocale("id");
  assert.match(r.rowText("Buka saat Windows menyala"), /Abadika terbuka saat kamu masuk ke Windows dan meminta kata sandimu\./);
  const security = [...r.page.element.querySelectorAll(".ui2-settings-card")][1]!;
  assert.equal(security.querySelectorAll(".ui2-settings-row").length, 7, "seven rows is the limit of a card");
  r.page.destroy();

  for (const [locale, title, sentence] of [
    ["en", "Start with Windows", /That setting was not saved\./],
    ["id", "Buka saat Windows menyala", /Pengaturan itu tidak tersimpan\./],
  ] as const) {
    const failed = rig({ locale, fail: ["set_autostart"] });
    await failed.settle();
    failed.control("autostart")!.click();
    await failed.settle();
    assert.equal(failed.control("autostart")!.getAttribute("aria-checked"), "false", "shows what Windows still has");
    assert.match(failed.page.element.textContent ?? "", sentence);
    assert.ok(failed.rowText(title));
    assertNoRaw(defaultView(failed.page.element));
    failed.page.destroy();
  }

  const unknown = rig({ fail: ["get_autostart"] });
  await unknown.settle();
  assert.match(unknown.rowText("Start with Windows"), /Could not check this right now\..*Unknown/);
  assert.equal(unknown.control("autostart"), null, "no switch that would guess");
  unknown.page.destroy();
});

test("changing the password needs 12 characters twice and clears the fields", async () => {
  const r = rig();
  await r.settle();
  r.control("password")!.click();
  const dialog = () => r.page.element.querySelector<HTMLElement>('[data-ui2-dialog="password"]')!;
  const field = (name: string) => dialog().querySelector<HTMLInputElement>(`[data-ui2-control="password-${name}"]`)!;
  const fill = (current: string, next: string, again: string) => {
    r.type(field("current"), current);
    r.type(field("new"), next);
    r.type(field("again"), again);
    dialog().querySelector<HTMLButtonElement>('[data-ui2-control="password-save"]')!.click();
  };
  const sent = () => r.calls.filter((call) => call.command === "change_password");
  for (const [values, name, sentence] of [
    [["", "a brand new password", "a brand new password"], "current", /Enter your current password\. It is required\./],
    [["old password", "", ""], "new", /Enter a new password\. It is required\./],
    [["old password", "a brand new password", ""], "again", /Enter the password again to confirm it\. It is required\./],
  ] as const) {
    fill(values[0], values[1], values[2]);
    assert.match(dialog().textContent ?? "", sentence);
    assert.equal(r.doc.activeElement, field(name));
    assert.deepEqual([field("current").value, field("new").value, field("again").value], [...values], "nothing typed is lost");
  }
  fill("old password", "elevenchars", "elevenchars");
  assert.match(dialog().textContent ?? "", /Use 12 characters or more\./);
  fill("old password", "a brand new password", "a brand new passwort");
  assert.match(dialog().textContent ?? "", /do not match/);
  assert.equal(sent().length, 0);
  fill("old password", "a brand new password", "a brand new password");
  await r.settle();
  assert.deepEqual(sent().map((call) => call.args), [{ currentPassword: "old password", newPassword: "a brand new password" }]);
  assert.match(r.page.element.textContent ?? "", /Password changed\./);
  assert.doesNotMatch(r.page.element.innerHTML, /a brand new password/);
  assert.equal(dialog().querySelector("input"), null, "closing drops the fields");
  r.page.destroy();
});

test("preferences apply to the page, persist on the device, and keep focus", async () => {
  const r = rig();
  await r.settle();
  const root = r.doc.documentElement;
  assert.equal(root.hasAttribute("data-theme"), false, "System follows the computer");
  const dark = [...r.control<HTMLElement>("theme")!.querySelectorAll("button")].find((b) => b.textContent === "Dark")!;
  dark.click();
  assert.equal(root.getAttribute("data-theme"), "dark");
  assert.equal(r.doc.activeElement?.textContent, "Dark", "focus stays on the chosen button after repaint");
  r.control("compact")!.click();
  assert.equal(root.getAttribute("data-density"), "compact");
  r.control("motion")!.click();
  assert.equal(root.getAttribute("data-reduced-motion"), "true");
  const select = r.control<HTMLSelectElement>("map-name")!;
  select.value = "Atlas";
  select.dispatchEvent(new r.dom.window.Event("change"));
  assert.equal(r.preferences.get().mapName, "Atlas");
  assert.equal(r.control<HTMLSelectElement>("map-name")!.value, "Atlas");
  assert.deepEqual(JSON.parse(r.storage.data.get(UI2_PREFERENCES_STORAGE_KEY)!), { theme: "dark", density: "compact", reducedMotion: true, mapName: "Atlas" });
  r.detach();
  assert.equal(root.hasAttribute("data-theme"), false, "detaching restores the previous attributes");
  assert.equal(root.hasAttribute("data-reduced-motion"), false);
  r.page.destroy();

  const restored = rig({ stored: JSON.stringify({ theme: "light", mapName: "Hive", density: "x" }) });
  assert.equal(restored.doc.documentElement.getAttribute("data-theme"), "light");
  assert.equal(restored.control<HTMLSelectElement>("map-name")!.value, "Hive");
  assert.equal(restored.preferences.get().density, "comfortable", "an unknown value falls back");
  restored.page.destroy();
  const broken = rig({ stored: "{not json" });
  assert.equal(broken.preferences.get().theme, "system");
  broken.page.destroy();
});

test("language: switching repaints in Indonesian and back", async () => {
  const r = rig();
  await r.settle();
  const id = [...r.control<HTMLElement>("language")!.querySelectorAll("button")].find((b) => b.textContent === "Bahasa Indonesia")!;
  id.click();
  assert.equal(r.i18n.getLocale(), "id");
  assert.match(r.page.element.textContent ?? "", /Kunci Abadika sekarang/);
  assert.match(r.rowText("Pencarian"), /Pencarian mencakup 3 obrolan/);
  assert.match(r.rowText("Pulihkan dari cadangan"), /Pulihkan \(segera hadir\)/);
  assertNoRaw(defaultView(r.page.element));
  r.i18n.setLocale("en");
  assert.match(r.page.element.textContent ?? "", /Lock Abadika now/);
  r.page.destroy();
});

test("Lock and Start recovery use the shell's lock; recovery asks first", async () => {
  const r = rig();
  await r.settle();
  r.control("lock")!.click();
  assert.equal(r.locks.length, 1);
  r.control("recovery")!.click();
  assert.equal(r.locks.length, 1, "asking is not locking");
  assert.match(r.page.element.textContent ?? "", /choose Use recovery code/);
  r.button("Cancel")!.click();
  assert.equal(r.locks.length, 1);
  r.control("recovery")!.click();
  r.button("Lock and continue")!.click();
  assert.equal(r.locks.length, 2);
  r.page.destroy();

  const legacy = rig({ mode: "legacy" });
  await legacy.settle();
  assert.equal(legacy.control("recovery")!.disabled, true);
  assert.equal(legacy.control("backup")!.disabled, true);
  assert.match(legacy.rowText("Encryption"), /is not encrypted.*Off/);
  assert.match(legacy.rowText("Backup"), /Only for an encrypted archive/);
  legacy.page.destroy();
});

test("Back up: Choose, Review, then one call into a new folder; the path is never shown", async () => {
  const r = rig();
  await r.settle();
  r.control("backup")!.click();
  assert.ok(r.dialogOpen());
  assert.match(r.dialog().textContent ?? "", /new folder inside it named Abadika backup 2026-12-06 1430/);
  const field = r.dialog().querySelector<HTMLInputElement>('[data-ui2-control="backup-folder"]')!;
  r.type(field, "Backups");
  r.dialog().querySelector<HTMLButtonElement>('[data-ui2-control="backup-next"]')!.click();
  assert.match(r.dialog().textContent ?? "", /Type the full folder path/);
  r.type(r.dialog().querySelector<HTMLInputElement>('[data-ui2-control="backup-folder"]')!, PARENT);
  r.dialog().querySelector<HTMLButtonElement>('[data-ui2-control="backup-next"]')!.click();
  assert.match(r.dialog().textContent ?? "", /Files from Sources are not included\./);
  assert.match(r.dialog().textContent ?? "", /Keep your recovery code safe/);
  assert.equal(r.calls.filter((c) => c.command === "create_vault_online_backup").length, 0, "nothing is written before Back up now");
  r.dialog().querySelector<HTMLButtonElement>('[data-ui2-control="backup-start"]')!.click();
  assert.match(r.dialog().textContent ?? "", /Backing up…/);
  await r.settle();
  const call = r.calls.find((c) => c.command === "create_vault_online_backup")!;
  assert.equal(call.args.destination, `${PARENT}\\Abadika backup 2026-12-06 1430`);
  assert.equal(call.args.generation, Math.floor(NOW.getTime() / 1000));
  assert.equal(r.dialogOpen(), false);
  assert.match(r.page.element.textContent ?? "", /Backup saved as Abadika backup 2026-12-06 1430\./);
  assertNoRaw(defaultView(r.page.element));
  r.page.destroy();
});

test("Back up: Choose folder uses the system window, shows only the folder's name and changes nothing on cancel", async () => {
  let answer: unknown = null;
  const r = rig({ pick: () => answer });
  await r.settle();
  r.control("backup")!.click();
  const part = <T extends HTMLElement = HTMLButtonElement>(name: string) => r.dialog().querySelector<T>(`[data-ui2-control="${name}"]`)!;
  assert.equal(r.doc.activeElement, part("backup-choose"), "the system window is the first choice");
  assert.equal(part<HTMLDetailsElement>("backup-paste").open, false, "typing a path stays possible, one click away");
  const before = r.dialog().innerHTML;
  part("backup-choose").click();
  await r.settle();
  assert.equal(r.dialog().innerHTML.replace(/ui2-\w+-\d+/g, ""), before.replace(/ui2-\w+-\d+/g, ""), "cancelling changes nothing");
  assert.equal(part("backup-next").disabled, true);

  for (const [error, sentence] of [
    [new Error(`MP_BACKUP_FOLDER:${PARENT}`), /could not use that folder/],
    [new Error("MP_SOURCE_PICKER_BUSY:x"), /A folder window is already open\./],
    [new Error("MP_LOCKED:x"), /Abadika locked before/],
  ] as const) {
    answer = error;
    part("backup-choose").click();
    await r.settle();
    assert.match(r.dialog().textContent ?? "", sentence);
    assertNoRaw(r.dialog().innerHTML);
  }

  answer = PARENT;
  part("backup-choose").click();
  await r.settle();
  assert.equal(r.dialog().querySelector("[data-ui2-error]"), null);
  assert.equal(r.dialog().querySelector("[data-ui2-picked]")?.textContent, PARENT.split("\\").at(-1));
  assertNoRaw(r.dialog().innerHTML);
  assert.equal(r.doc.activeElement, part("backup-next"));
  answer = null;
  part("backup-change").click();
  await r.settle();
  assert.ok(r.dialog().querySelector("[data-ui2-picked]"), "cancelling a change keeps the folder");
  part("backup-next").click();
  part("backup-start").click();
  await r.settle();
  assert.equal(r.calls.find((c) => c.command === "create_vault_online_backup")!.args.destination, `${PARENT}\\Abadika backup 2026-12-06 1430`);
  const used = new Set(r.calls.map((c) => c.command));
  for (const command of ["stage_document_root", "approve_document_root", "pick_document_source"]) assert.equal(used.has(command), false);
  r.page.destroy();
});

test("Back up: a system window answered after the dialog closed is ignored", async () => {
  let release!: (value: unknown) => void;
  const r = rig({ pick: () => new Promise((resolve) => { release = resolve; }) });
  await r.settle();
  r.control("backup")!.click();
  r.dialog().querySelector<HTMLButtonElement>('[data-ui2-control="backup-choose"]')!.click();
  await r.settle();
  assert.match(r.dialog().textContent ?? "", /Waiting for you to pick a folder/);
  r.dialog().querySelector<HTMLButtonElement>('[data-ui2-control="backup-cancel"]')!.click();
  release(PARENT);
  await r.settle();
  assert.equal(r.dialogOpen(), false);
  r.control("backup")!.click();
  assert.equal(r.dialog().querySelector("[data-ui2-picked]"), null);
  r.page.destroy();
});

test("Back up errors become fixed sentences and never echo native text", async () => {
  for (const [error, sentence] of [
    [new Error("MP_VAULT_ENCRYPTED_OWNER_ONLY"), /Backup needs an encrypted archive\./],
    [new Error(`MP_INDEX_UNSAFE_PATH:${PARENT}\\Abadika backup exists`), /Could not save the backup there\./],
    [new Error("MP_VAULT_BACKUP_ABSOLUTE_DESTINATION_REQUIRED"), /Type the full folder path/],
  ] as const) {
    const r = rig({ backup: () => error });
    await r.settle();
    r.control("backup")!.click();
    r.type(r.dialog().querySelector<HTMLInputElement>('[data-ui2-control="backup-folder"]')!, PARENT);
    r.dialog().querySelector<HTMLButtonElement>('[data-ui2-control="backup-next"]')!.click();
    r.dialog().querySelector<HTMLButtonElement>('[data-ui2-control="backup-start"]')!.click();
    await r.settle();
    assert.ok(r.dialogOpen(), "the dialog stays to show what went wrong");
    assert.match(r.dialog().textContent ?? "", sentence);
    const html = r.dialog().cloneNode(true) as HTMLElement;
    html.querySelectorAll("input").forEach((input) => input.remove());
    assertNoRaw(html.innerHTML);
    r.page.destroy();
  }
});

test("Rebuild search is a two-step and reports the result in words", async () => {
  const r = rig();
  await r.settle();
  r.control("rebuild")!.click();
  assert.equal(r.calls.filter((c) => c.command === "rebuild_archive_index").length, 0, "asking is not rebuilding");
  r.button("Cancel")!.click();
  assert.equal(r.calls.filter((c) => c.command === "rebuild_archive_index").length, 0);
  r.control("rebuild")!.click();
  [...r.page.element.querySelectorAll<HTMLButtonElement>(".ui2-inline-confirm-box button")].find((b) => b.textContent?.trim() === "Rebuild")!.click();
  assert.equal(r.control("rebuild-busy")?.textContent?.trim(), "Rebuilding…");
  await r.settle();
  assert.equal(r.calls.filter((c) => c.command === "rebuild_archive_index").length, 1);
  assert.match(r.page.element.textContent ?? "", /Search was rebuilt\. It covers 4 chats\./);
  assert.match(r.rowText("Search"), /Search covers 4 chats/);
  assertNoRaw(defaultView(r.page.element));
  r.page.destroy();

  const failed = rig({ rebuild: () => new Error(`MP_STATE_IO:${PARENT}`) });
  await failed.settle();
  failed.control("rebuild")!.click();
  [...failed.page.element.querySelectorAll<HTMLButtonElement>(".ui2-inline-confirm-box button")].find((b) => b.textContent?.trim() === "Rebuild")!.click();
  await failed.settle();
  assert.match(failed.page.element.textContent ?? "", /Could not rebuild search\. Your saved chats were not changed\./);
  assertNoRaw(defaultView(failed.page.element));
  failed.page.destroy();
});

test("search says when it is updating and when the last update failed, and follows it to the end", async () => {
  const failed = rig({ update: () => "attention" });
  await failed.settle();
  assert.match(failed.rowText("Search"), /The last update failed, so new chats may be missing\. Rebuild search below\..*Needs attention/);
  assert.equal(failed.control("rebuild")!.disabled, false);
  failed.control("rebuild")!.click();
  [...failed.page.element.querySelectorAll<HTMLButtonElement>(".ui2-inline-confirm-box button")].find((b) => b.textContent?.trim() === "Rebuild")!.click();
  await failed.settle();
  assert.match(failed.rowText("Search"), /Search covers 4 chats\..*Ready/);
  failed.page.destroy();

  let now = "updating";
  const busy = rig({ update: () => now });
  await busy.settle();
  assert.match(busy.rowText("Search"), /Adding your latest chats to search\..*Updating/);
  now = "ready";
  await new Promise((resolve) => setTimeout(resolve, 1700));
  await busy.settle();
  assert.match(busy.rowText("Search"), /Search covers 3 chats\..*Ready/);
  busy.page.destroy();
});

test("Space used shows three plain sizes, and Clear cache reports what really happened", async () => {
  let cache = 79_800_000;
  const r = rig({ storage: () => ({ archive: 1_240_000_000, search: 84_400_000, cache }), clear: () => { cache = 0; } });
  await r.settle();
  assert.match(r.rowText("Space used"), /Archive 1\.2 GB, search 84 MB, cache 80 MB\. The archive keeps every older copy/);
  r.control("clear-cache")!.click();
  assert.equal(r.control("clear-cache")!.disabled, true, "one click at a time");
  await r.settle();
  assert.match(r.rowText("Space used"), /cache under 1 MB/);
  assert.match(r.page.element.textContent ?? "", /The cache was cleared\. Your archive was not touched\./);
  assert.deepEqual(r.calls.filter((call) => call.command === "clear_app_cache").map((call) => call.args), [{}], "no path is ever sent");
  assertNoRaw(defaultView(r.page.element));
  r.i18n.setLocale("id");
  assert.match(r.rowText("Ruang terpakai"), /Arsip 1,2 GB, pencarian 84 MB, cache di bawah 1 MB/);
  r.page.destroy();

  const failed = rig({ clear: () => new Error("MP_CACHE_CLEAR") });
  await failed.settle();
  failed.control("clear-cache")!.click();
  await failed.settle();
  assert.match(failed.page.element.textContent ?? "", /Could not clear the cache\. Nothing in your archive was changed\./);
  failed.page.destroy();

  const unknown = rig({ storage: () => ({ archive: -1 }) });
  await unknown.settle();
  assert.match(unknown.rowText("Space used"), /Could not check this right now\./);
  assert.equal(unknown.control("clear-cache")!.disabled, true);
  unknown.page.destroy();
});

test("backend failures and malformed answers show Unknown, never a guess", async () => {
  const r = rig({ fail: ["get_security_status", "get_archive_index_stats", "get_local_mcp_status", "get_hosted_tunnel_status"] });
  await r.settle();
  assert.match(r.rowText("Encryption"), /Could not check this right now\..*Unknown/);
  assert.match(r.rowText("Search"), /Could not check search right now\..*Unknown/);
  assert.equal(r.control("backup")!.disabled, true);
  assert.equal(r.control("recovery")!.disabled, true);
  assertNoRaw(r.page.element.innerHTML);
  r.page.destroy();
});

test("every call goes through the injected, epoch-fenced invoke; a lock stops later calls", async () => {
  let current = true;
  const r = rig({ invokeWrap: (invoke) => fenceUi2EpochInvoke(invoke, () => current) });
  await r.settle();
  assert.equal(r.calls.length, 9);
  current = false; // the owner locks
  r.control("rebuild")!.click();
  [...r.page.element.querySelectorAll<HTMLButtonElement>(".ui2-inline-confirm-box button")].find((b) => b.textContent?.trim() === "Rebuild")!.click();
  await r.settle();
  assert.equal(r.calls.length, 9, "nothing reaches the backend after the lock");
  assert.match(r.page.element.textContent ?? "", /Could not rebuild search/);
  assertNoRaw(defaultView(r.page.element));
  r.page.destroy();
  for (const file of ["src/ui2/settings/page.ts", "src/ui2/settings/backup-dialog.ts", "src/ui2/settings/migration-dialog.ts", "src/ui2/settings/migration.ts", "src/ui2/settings/types.ts", "src/ui2/shell/preferences.ts"]) {
    assert.doesNotMatch(readFileSync(file, "utf8"), /@tauri-apps|__TAURI__/, `${file} only uses the injected invoke`);
  }
});

test("destroy() clears the page and dialog, ignores late answers and drops listeners", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const r = rig({
    invokeWrap: (invoke) => async <T>(command: string, args?: Record<string, unknown>) => {
      if (command === "get_archive_index_stats") await gate;
      return invoke<T>(command, args);
    },
  });
  await r.settle();
  r.page.destroy();
  assert.equal(r.page.element.isConnected, false);
  assert.equal(r.page.element.childElementCount, 0);
  assert.equal(r.doc.querySelector('[data-ui2-dialog="backup"]'), null, "the dialog is gone");
  release();
  await r.settle();
  assert.equal(r.page.element.childElementCount, 0, "a late answer paints nothing");
  r.i18n.setLocale("id");
  r.preferences.set({ theme: "dark" });
  assert.equal(r.page.element.childElementCount, 0, "no locale or preference listener left");
});

test("the shell mounts /settings, uses the chosen map name and passes its lock", async () => {
  const dom = new JSDOM('<!doctype html><html data-theme="light"><body><div id="root"></div></body></html>', { pretendToBeVisual: true, url: "http://localhost/#ui2=%2Fsettings" });
  const doc = dom.window.document;
  Object.assign(globalThis, { document: doc, window: dom.window });
  const i18n = createI18nController({ initialLocale: "en", storage: { getItem: () => null, setItem: () => {} } });
  const preferences = createUi2Preferences({ storage: memoryStorage() });
  const seen: string[] = [];
  const invoke: Invoke = async <T>(command: string) => {
    seen.push(command);
    if (command === "get_security_status") return { vault_mode: "encrypted" } as T;
    if (command === "get_archive_index_stats") return { sources: 1, revisions: 1, chunks: 1, generation: 1 } as T;
    if (command === "get_vault_backup_status") return { state: "idle" } as T;
    return { running: false } as T;
  };
  let locked = 0;
  const shell = mountUi2Shell(doc.getElementById("root")!, { onLock: () => { locked += 1; }, i18n, preferences, pages: createUi2Pages({ invoke }) });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(doc.documentElement.hasAttribute("data-theme"), false, "System preference applied while the shell lives");
  assert.ok(doc.querySelector('[data-ui2-page="settings"]'));
  assert.deepEqual([...seen].sort(), ["get_archive_index_stats", "get_auto_lock_settings", "get_autostart", "get_hosted_tunnel_status", "get_local_mcp_status", "get_security_status", "get_storage_use", "get_vault_backup_status", "get_vault_state_migration_status"]);
  preferences.set({ mapName: "Synapse" });
  assert.match(doc.querySelector(".ui2-shell-nav")?.textContent ?? doc.body.textContent ?? "", /Synapse/);
  assert.doesNotMatch(doc.querySelector(".ui2-shell-nav")?.textContent ?? "", /Constellation/);
  shell.navigate("/constellation");
  assert.equal(doc.querySelector("h1")?.textContent, "Synapse");
  shell.navigate("/settings");
  doc.querySelector<HTMLButtonElement>('[data-ui2-control="lock"]')!.click();
  assert.equal(locked, 1);
  shell.destroy();
  assert.equal(doc.documentElement.getAttribute("data-theme"), "light", "Lock puts the previous attributes back");
});

test("WP50b: backup keeps running and failed status after leaving and returning to Settings", async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { pretendToBeVisual: true, url: "http://localhost/#ui2=%2Fsettings" });
  const doc = dom.window.document;
  Object.assign(globalThis, { document: doc, window: dom.window });
  const i18n = createI18nController({ initialLocale: "en", storage: { getItem: () => null, setItem: () => {} } });
  const preferences = createUi2Preferences({ storage: memoryStorage() });

  let status: Record<string, unknown> = { state: "idle" };
  let finishBackup!: (error: Error) => void;
  let backupStarted = 0;
  let acknowledged: number[] = [];

  const invoke: Invoke = async <T>(command: string, args: Record<string, unknown> = {}) => {
    switch (command) {
      case "get_security_status":
        return { configured: true, locked: false, epoch: EPOCH, retry_after_ms: 0, vault_mode: "encrypted" } as T;
      case "get_archive_index_stats":
        return { sources: 1, revisions: 1, chunks: 1, generation: 1, update: "ready" } as T;
      case "get_vault_state_migration_status":
        return { current_version: 10, target_version: 10, migration_required: false } as T;
      case "get_auto_lock_settings":
        return { lock_with_windows: true, idle_minutes: 30 } as T;
      case "get_autostart":
        return { enabled: false } as T;
      case "get_storage_use":
        return { archive: 1_000, search: 1_000, cache: 1_000 } as T;
      case "get_vault_backup_status":
        return status as T;
      case "acknowledge_vault_backup_status": {
        const seq = Number(args.seq);
        acknowledged.push(seq);
        if (status.state !== "running" && status.seq === seq) status = { state: "idle" };
        return status as T;
      }
      case "create_vault_online_backup":
        backupStarted += 1;
        status = { state: "running", name: "Abadika backup 2026-12-06 1430", seq: backupStarted };
        return await new Promise<T>((_resolve, reject) => {
          finishBackup = reject;
        });
      default:
        return { running: false } as T;
    }
  };

  const settle = async () => {
    for (let i = 0; i < 12; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  };

  const shell = mountUi2Shell(doc.getElementById("root")!, { onLock: () => undefined, i18n, preferences, pages: createUi2Pages({ invoke }) });
  await settle();

  // Start backup
  doc.querySelector<HTMLButtonElement>('[data-ui2-control="backup"]')!.click();
  const folder = doc.querySelector<HTMLInputElement>('[data-ui2-control="backup-folder"]')!;
  folder.value = PARENT;
  folder.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  doc.querySelector<HTMLButtonElement>('[data-ui2-control="backup-next"]')!.click();
  doc.querySelector<HTMLButtonElement>('[data-ui2-control="backup-start"]')!.click();
  await settle();
  assert.equal(backupStarted, 1);

  // Leave Settings while backup runs, then come back
  shell.navigate("/home");
  await settle();
  shell.navigate("/settings");
  await settle();

  const backupBtnWhileRunning = doc.querySelector<HTMLButtonElement>('[data-ui2-control="backup"]')!;
  assert.equal(backupBtnWhileRunning.disabled, true, "a second backup cannot start while one is running");
  assert.match(backupBtnWhileRunning.textContent ?? "", /Backing up…/);

  // Fail while off Settings, return to Settings, verify failure stays visible until dismissed
  shell.navigate("/home");
  await settle();
  status = { state: "failed", error_code: "MP_BACKUP_IO", finished_at: 1700000000, seq: 1 };
  finishBackup(new Error(`MP_BACKUP_IO:${PARENT}`));
  await settle();

  shell.navigate("/settings");
  await settle();
  const statusRegion = doc.querySelector('[data-ui2-status="settings"]')!;
  assert.match(statusRegion.textContent ?? "", /Could not save the backup there\./);
  assertNoRaw(defaultView(doc.querySelector<HTMLElement>('[data-ui2-page="settings"]')!));

  // Leave again without dismissing: failure MUST remain visible on return
  shell.navigate("/home");
  await settle();
  shell.navigate("/settings");
  await settle();
  assert.match(doc.querySelector('[data-ui2-status="settings"]')!.textContent ?? "", /Could not save the backup there\./);

  // Dismissing clears it via acknowledge_vault_backup_status
  const dismiss = doc.querySelector<HTMLButtonElement>('[data-ui2-status="settings"] button');
  assert.ok(dismiss, "failed backup banner has a Dismiss button");
  dismiss.click();
  await settle();
  assert.deepEqual(acknowledged, [1]);
  assert.equal(doc.querySelector('[data-ui2-status="settings"]')?.textContent ?? "", "");

  // Also verify succeeded status stays visible after leaving Settings and shows Indonesian copy
  status = { state: "succeeded", name: "Abadika backup 2026-12-06 1430", finished_at: 1700000010, seq: 2 };
  shell.navigate("/home");
  await settle();
  shell.navigate("/settings");
  await settle();
  assert.match(doc.querySelector('[data-ui2-status="settings"]')!.textContent ?? "", /Backup saved as Abadika backup 2026-12-06 1430\./);
  i18n.setLocale("id");
  assert.match(doc.querySelector('[data-ui2-status="settings"]')!.textContent ?? "", /Cadangan tersimpan sebagai Abadika backup 2026-12-06 1430\./);
  assertNoRaw(defaultView(doc.querySelector<HTMLElement>('[data-ui2-page="settings"]')!));

  shell.destroy();
});

test("WP50b R2: one failed status read keeps running status and keeps polling until finished", async () => {
  let reads = 0;
  const r = rig({
    invokeWrap: (base) => async <T>(command: string, args?: Record<string, unknown>) => {
      if (command === "get_vault_backup_status") {
        reads += 1;
        if (reads === 1) return { state: "running", name: "Abadika backup 2026-12-06 1430", seq: 7 } as T;
        if (reads === 2) throw new Error("MP_STATE_IO:temporary read failure");
        return { state: "succeeded", name: "Abadika backup 2026-12-06 1430", finished_at: 1700000100, seq: 7 } as T;
      }
      return base<T>(command, args);
    },
  });
  await r.settle();
  assert.equal(reads, 1);
  assert.equal(r.control("backup")!.disabled, true);
  assert.match(r.control("backup")!.textContent ?? "", /Backing up…/);

  // Poll 2 fails: must keep running state and stay disabled, not reset to Back up.
  await new Promise((resolve) => setTimeout(resolve, 1650));
  await r.settle();
  assert.equal(reads, 2);
  assert.equal(r.control("backup")!.disabled, true, "failed read must not re-enable Back up while running");
  assert.match(r.control("backup")!.textContent ?? "", /Backing up…/);

  // Poll 3 succeeds: banner appears and Back up re-enables.
  await new Promise((resolve) => setTimeout(resolve, 1650));
  await r.settle();
  assert.equal(reads, 3);
  assert.equal(r.control("backup")!.disabled, false);
  assert.match(r.doc.querySelector('[data-ui2-status="settings"]')!.textContent ?? "", /Backup saved as Abadika backup 2026-12-06 1430\./);
  assertNoRaw(defaultView(r.page.element));
  r.page.destroy();
});

test("WP50b R2: early idle read after starting backup still polls until engine reports running and finished", async () => {
  let reads = 0;
  let resolveBackup!: () => void;
  const r = rig({
    backup: () => new Promise<void>((resolve) => { resolveBackup = resolve; }),
    invokeWrap: (base) => async <T>(command: string, args?: Record<string, unknown>) => {
      if (command === "get_vault_backup_status") {
        reads += 1;
        // 1: mount (idle), 2: onStarted too early (idle), 3: next poll (running), 4: finished (succeeded)
        if (reads <= 2) return { state: "idle" } as T;
        if (reads === 3) return { state: "running", name: "Abadika backup 2026-12-06 1430", seq: 8 } as T;
        return { state: "succeeded", name: "Abadika backup 2026-12-06 1430", finished_at: 1700000200, seq: 8 } as T;
      }
      return base<T>(command, args);
    },
  });
  await r.settle();
  assert.equal(reads, 1);

  r.control("backup")!.click();
  r.type(r.dialog().querySelector<HTMLInputElement>('[data-ui2-control="backup-folder"]')!, PARENT);
  r.dialog().querySelector<HTMLButtonElement>('[data-ui2-control="backup-next"]')!.click();
  r.dialog().querySelector<HTMLButtonElement>('[data-ui2-control="backup-start"]')!.click();
  await r.settle();
  assert.equal(reads, 2, "onStarted read happened while engine still answered idle");

  // Close dialog on the same page; page must still show Backing up… and keep polling.
  r.dialog().querySelector<HTMLButtonElement>('[data-ui2-control="backup-close"]')!.click();
  assert.equal(r.dialogOpen(), false);
  assert.equal(r.control("backup")!.disabled, true);
  assert.match(r.control("backup")!.textContent ?? "", /Backing up…/);

  await new Promise((resolve) => setTimeout(resolve, 1650));
  await r.settle();
  assert.equal(reads, 3, "page polled again after early idle answer and saw running");
  assert.equal(r.control("backup")!.disabled, true);

  resolveBackup();
  await r.settle();
  assert.equal(reads, 4);
  assert.equal(r.control("backup")!.disabled, false);
  assert.match(r.doc.querySelector('[data-ui2-status="settings"]')!.textContent ?? "", /Backup saved as Abadika backup 2026-12-06 1430\./);
  assert.equal(r.doc.querySelectorAll('[data-ui2-status="settings"] .ui2-banner').length, 1, "backup saved banner is not duplicated");
  r.page.destroy();
});

test("WP50b R2: old backup outcome banner does not hide newer Rebuild search or Clear cache messages", async () => {
  let status: Record<string, unknown> = { state: "succeeded", name: "Abadika backup 2026-12-06 1430", finished_at: 1700000300, seq: 9 };
  const r = rig({
    invokeWrap: (base) => async <T>(command: string, args?: Record<string, unknown>) => {
      if (command === "get_vault_backup_status") return status as T;
      if (command === "acknowledge_vault_backup_status") {
        status = { state: "idle" };
        return status as T;
      }
      return base<T>(command, args);
    },
  });
  await r.settle();
  assert.match(r.doc.querySelector('[data-ui2-status="settings"]')!.textContent ?? "", /Backup saved as Abadika backup 2026-12-06 1430\./);

  r.control("rebuild")!.click();
  [...r.page.element.querySelectorAll<HTMLButtonElement>(".ui2-inline-confirm-box button")].find((b) => b.textContent?.trim() === "Rebuild")!.click();
  await r.settle();
  const bothAfterRebuild = r.doc.querySelector('[data-ui2-status="settings"]')!.textContent ?? "";
  assert.match(bothAfterRebuild, /Backup saved as Abadika backup 2026-12-06 1430\./);
  assert.match(bothAfterRebuild, /Search was rebuilt\. It covers 4 chats\./);

  // Dismissing the backup banner leaves the newer rebuild message visible.
  r.doc.querySelector<HTMLButtonElement>('[data-ui2-status="settings"] button')!.click();
  await r.settle();
  const afterDismiss = r.doc.querySelector('[data-ui2-status="settings"]')!.textContent ?? "";
  assert.doesNotMatch(afterDismiss, /Backup saved/);
  assert.match(afterDismiss, /Search was rebuilt\. It covers 4 chats\./);

  // Clear cache also shows alongside a failed backup banner.
  r.page.destroy();

  const r2 = rig({
    invokeWrap: (base) => async <T>(command: string, args?: Record<string, unknown>) => {
      if (command === "get_vault_backup_status") return { state: "failed", error_code: "MP_BACKUP_IO", finished_at: 1700000310, seq: 10 } as T;
      return base<T>(command, args);
    },
  });
  await r2.settle();
  r2.control("clear-cache")!.click();
  await r2.settle();
  const bothAfterClear = r2.doc.querySelector('[data-ui2-status="settings"]')!.textContent ?? "";
  assert.match(bothAfterClear, /Could not save the backup there\./);
  assert.match(bothAfterClear, /The cache was cleared\. Your archive was not touched\./);
  r2.page.destroy();
});
