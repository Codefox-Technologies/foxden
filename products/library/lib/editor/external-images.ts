/**
 * Images from other sites, not loaded until the reader asks (design §16; decided §22).
 *
 * A markdown image can name any URL (`![](https://tracker.example/p.gif?reader=…)`), and loading it
 * tells that site who read the page, when, and from where. So an image that is not Library's own is
 * drawn as a placeholder (its alt text and "Show image from <host>"), in the editor and in every
 * reading view, and only a reader's click loads it, then without a referrer, so the site never learns
 * which page it was on. Library's own images (`/api/pages/<id>/images/<hash>`, served through the doc's
 * readers) load as ever.
 *
 * Why not a proxy: Library's server would fetch any address a writer types, which makes it a way into
 * the box's own network (the tailnet, the database's port); the bytes would arrive unscanned; and the
 * first fetch still tells the site that the page was read. Not loading needs no server, no network
 * from Library and no setting, and leaks nothing until a person chooses to.
 *
 * `placeholder` is the schema's own DOM for such an image (lib/editor/extensions.ts), so everything
 * drawn through the codec (the page body, a comparison, the clipboard) has it; the editor draws the
 * same through its node view. One click handler on the document (`installExternalImages`) swaps a
 * reading view's placeholder for the image; the editor's node view swaps its own.
 */
import type { DOMOutputSpec } from "@tiptap/pm/model";

export interface ImageAttrs {
  src: string | null;
  alt: string | null;
  title: string | null;
}

/** An image whose bytes come from another site: an absolute or protocol-relative URL, unless it is this page's own origin. */
export function isExternalImage(src: string | null | undefined): boolean {
  const s = (src ?? "").trim();
  if (!/^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(s)) return false;
  if (typeof location === "undefined") return true;
  try {
    return new URL(s, location.href).origin !== location.origin;
  } catch {
    return true;
  }
}

/** The site an image comes from, as its button names it. */
export function imageHost(src: string): string {
  try {
    return new URL(src, "https://x.invalid").host || src;
  } catch {
    return src;
  }
}

/** The words on the placeholder's button. */
export const showWords = (src: string) => `Show image from ${imageHost(src)}`;

export const PLACEHOLDER_CLASS = "lib-external-image";

/** An external image as the schema draws it: its alt text and a button, the URL kept in `data-external-image`. */
export function placeholder(attrs: ImageAttrs): DOMOutputSpec {
  return [
    "span",
    { class: PLACEHOLDER_CLASS, "data-external-image": attrs.src ?? "", "data-alt": attrs.alt ?? "", "data-title": attrs.title ?? "" },
    ["span", { class: `${PLACEHOLDER_CLASS}-alt` }, attrs.alt || "An image"],
    ["button", { type: "button", class: "fx-btn fx-btn-xs" }, showWords(attrs.src ?? "")],
  ];
}

/** The image itself, for a reader who asked: with no referrer, so its site never learns the page. */
export function loadedImage(doc: Document, attrs: ImageAttrs): HTMLImageElement {
  const img = doc.createElement("img");
  img.src = attrs.src ?? "";
  if (attrs.alt) img.alt = attrs.alt;
  if (attrs.title) img.title = attrs.title;
  img.referrerPolicy = "no-referrer";
  return img;
}

/** A placeholder element's image, read back from its data attributes. */
export function attrsOf(el: Element): ImageAttrs {
  return { src: el.getAttribute("data-external-image"), alt: el.getAttribute("data-alt") || null, title: el.getAttribute("data-title") || null };
}

const installed = new WeakSet<Document>();

/** Once per document: a click on a reading view's placeholder button loads that one image. The editor's node view handles its own. */
export function installExternalImages(doc: Document): void {
  if (installed.has(doc)) return;
  installed.add(doc);
  doc.addEventListener("click", (event) => {
    const button = (event.target as Element | null)?.closest?.(`.${PLACEHOLDER_CLASS} > button`);
    const holder = button?.parentElement;
    if (!holder || holder.closest(".ProseMirror")) return;
    holder.replaceWith(loadedImage(doc, attrsOf(holder)));
  });
}

/**
 * The editor's image node view: Library's own image as itself; another site's as the placeholder,
 * whose button loads it in place (for this view only: nothing in the doc changes).
 */
export function imageNodeView(node: { attrs: Record<string, unknown> }, htmlAttributes: Record<string, unknown>) {
  const doc = document;
  const attrs = node.attrs as unknown as ImageAttrs;
  if (!isExternalImage(attrs.src)) {
    const img = doc.createElement("img");
    for (const [k, v] of Object.entries(htmlAttributes)) if (v !== null && v !== undefined) img.setAttribute(k, String(v));
    return { dom: img };
  }
  const holder = doc.createElement("span");
  holder.className = PLACEHOLDER_CLASS;
  holder.contentEditable = "false";
  const alt = doc.createElement("span");
  alt.className = `${PLACEHOLDER_CLASS}-alt`;
  alt.textContent = attrs.alt || "An image";
  const button = doc.createElement("button");
  button.type = "button";
  button.className = "fx-btn fx-btn-xs";
  button.textContent = showWords(attrs.src ?? "");
  button.addEventListener("click", (event) => {
    event.preventDefault();
    holder.replaceChildren(loadedImage(doc, attrs));
  });
  holder.append(alt, button);
  return { dom: holder, ignoreMutation: () => true, stopEvent: (event: Event) => !!(event.target as Element | null)?.closest?.("button") };
}
