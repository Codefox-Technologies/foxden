/** React-free, so Node's tests can import it. */

/** Which images a body may draw: all, none, or those a product's gate admits. */
export type MarkdownImages = boolean | ((src: string) => boolean);

/**
 * The body may quote an address nobody here wrote, so a link with a scheme, or protocol-relative (`//host/path`),
 * opens in its own tab and carries no referrer back. A path, a query or a fragment stays in the app. The href
 * arrives after react-markdown's `defaultUrlTransform`, which has already emptied `javascript:` and every other
 * unsafe scheme.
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
