const SVG_NS = "http://www.w3.org/2000/svg";

/** Geometry of src-tauri/icons/icon.svg; the colours come from the logo tokens. */
const LETTER = "M126 404V222C126 150 172 104 238 104C304 104 346 150 360 222L396 404H324L291 236C284 194 268 168 240 168C212 168 196 190 196 226V404Z";
const SLIP = "M238 276H280.5L290 324H238A24 24 0 0 1 238 276Z";

/** The Abadika logo, decorative: the name next to it (or its container) says what it is. */
export function createUi2Logo(doc: Document): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, "svg") as SVGSVGElement;
  svg.setAttribute("viewBox", "0 0 512 512");
  svg.setAttribute("class", "ui2-logo");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const shape = (tag: string, className: string, attributes: Record<string, string>): void => {
    const node = doc.createElementNS(SVG_NS, tag);
    node.setAttribute("class", className);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    svg.append(node);
  };
  shape("rect", "ui2-logo-tile", { width: "512", height: "512", rx: "116" });
  shape("path", "ui2-logo-ink", { d: LETTER });
  shape("path", "ui2-logo-slip", { d: SLIP });
  return svg;
}
