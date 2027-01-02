/**
 * MP-WP43 Must 9: until WP44 is merged the WP16 map is what people see. This
 * switch is mounted only by a development build (see shell/pages.ts).
 */
import type { Ui2PageContext, Ui2PageHandle } from "../../shell/page.js";
import { createUi2Segmented } from "../../ui-kit/index.js";
import { createLivingMapPage, type LivingMapPageDeps } from "./page.js";

type Which = "current" | "living";

export function createDevConstellationPage(
  context: Ui2PageContext & Pick<LivingMapPageDeps, "invoke" | "clipboard">,
  createCurrent: () => Ui2PageHandle,
): Ui2PageHandle {
  const { doc, i18n } = context;
  const root = doc.createElement("div");
  root.className = "ui2-living-dev";
  const bar = doc.createElement("div");
  const host = doc.createElement("div");
  root.append(bar, host);

  let which: Which = "current";
  let page: Ui2PageHandle = createCurrent();
  host.append(page.element);

  function paint(): void {
    bar.replaceChildren(createUi2Segmented<Which>(doc, {
      ariaLabel: i18n.t("livingMap.switch.aria"),
      options: [
        { value: "current", label: i18n.t("livingMap.switch.current") },
        { value: "living", label: i18n.t("livingMap.switch.preview") },
      ],
      value: which,
      onChange: show,
    }));
  }

  function show(next: Which): void {
    if (next === which) return;
    which = next;
    page.destroy();
    context.setDetail?.(null);
    page = next === "current"
      ? createCurrent()
      : createLivingMapPage({
        ...context,
        setDetail: (detail) => {
          bar.hidden = detail !== null;
          context.setDetail?.(detail);
        },
      });
    host.replaceChildren(page.element);
    paint();
  }

  paint();
  const unsubscribe = i18n.subscribe(paint);
  return {
    element: root,
    destroy() {
      unsubscribe();
      page.destroy();
      root.replaceChildren();
      root.remove();
    },
  };
}
