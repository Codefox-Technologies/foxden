/**
 * The decisions under react/Markdown.tsx, React-free so Node's tests can
 * import them (the same split as overlay.ts under Dialog.tsx).
 */

/** Which images a body may draw: all, none, or those a product's gate admits. */
export type MarkdownImages = boolean | ((src: string) => boolean);

/**
 * A link whose href names a scheme (https:, mailto:, tel:) or is protocol-
 * relative (`//host/path`) leaves the app, and the body it came from may quote
 * an address nobody here wrote, so it opens in its own tab and carries no
 * referrer back. A path, a query or a fragment stays in the app and navigates
 * like any other link.
 *
 * The href arrives after react-markdown's `defaultUrlTransform`, which has
 * already emptied any scheme outside http, https, mailto, tel and their
 * relatives, so a `javascript:` link never reaches this as one.
 */
export function linkAttrs(href: string | undefined): { target?: "_blank"; rel?: string } {
  return href && /^([a-z][a-z0-9+.-]*:|\/\/)/i.test(href)
    ? { target: "_blank", rel: "noopener noreferrer nofollow" }
    : {};
}

/** Whether an image in a body is drawn at all. */
export function showsImage(src: unknown, images: MarkdownImages): src is string {
  if (typeof src !== "string" || !src) return false;
  return typeof images === "function" ? images(src) : images;
}
