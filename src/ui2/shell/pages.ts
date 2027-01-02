import type { ClipboardWriter, Invoke } from "../../reader.js";
import {
  createArchivePage,
  type ArchiveUpdates,
  type ImportProgressUpdates,
} from "../chats/page.js";
import { createConnectionsPage } from "../connections/page.js";
import { createDevConstellationPage } from "../constellation/living/dev-switch.js";
import { createConstellationPage } from "../constellation/page.js";
import { createMemoryPage } from "../memory/page.js";
import { createSourcesPage } from "../sources/page.js";
import { createSettingsPage } from "../settings/page.js";
import { createHomePage } from "../home/page.js";
import type { Ui2PageMap } from "./page.js";

export interface Ui2PageServices {
  /** Epoch-fenced native call. A page never receives the unfenced invoke. */
  invoke: Invoke;
  clipboard?: ClipboardWriter;
  /** "A chat was just saved" signal from the desktop. */
  archiveUpdates?: ArchiveUpdates;
  /** Live count-only progress events emitted by the desktop during an import. */
  importProgress?: ImportProgressUpdates;
}

/** Pages the shell can mount. Destinations not listed keep the "not ready" placeholder. */
export function createUi2Pages(services: Ui2PageServices): Ui2PageMap {
  return {
    memory: (context) => createMemoryPage({ ...context, invoke: services.invoke }),
    home: (context) => createHomePage({ ...context, invoke: services.invoke }),
    archive: (context) =>
      createArchivePage({
        ...context,
        invoke: services.invoke,
        ...(services.clipboard ? { clipboard: services.clipboard } : {}),
        ...(services.archiveUpdates ? { archiveUpdates: services.archiveUpdates } : {}),
        ...(services.importProgress ? { importProgress: services.importProgress } : {}),
      }),
    constellation: (context) => {
      const { doc, i18n, open } = context;
      const current = () =>
        createConstellationPage({ doc, i18n, invoke: services.invoke, ...(open ? { open } : {}) });
      // MP-WP43 Must 9: the living map exists only in a development build.
      if (import.meta.env && import.meta.env.DEV && !open) {
        return createDevConstellationPage(
          {
            ...context,
            invoke: services.invoke,
            ...(services.clipboard ? { clipboard: services.clipboard } : {}),
          },
          current,
        );
      }
      return current();
    },
    sources: ({ doc, i18n }) => createSourcesPage({ doc, i18n, invoke: services.invoke }),
    connections: ({ doc, i18n }) =>
      createConnectionsPage({
        doc,
        i18n,
        invoke: services.invoke,
        ...(services.clipboard ? { clipboard: services.clipboard } : {}),
      }),
    settings: (context) => createSettingsPage({ ...context, invoke: services.invoke }),
  };
}
