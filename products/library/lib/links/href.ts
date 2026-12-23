/** Where a click on a `[[link]]` in page `pageId` goes: the route that finds what it names (`app/(app)/p/[id]/link`, `follow.ts`). */
export const pageLinkHref = (pageId: string, target: string): string => `/p/${encodeURIComponent(pageId)}/link?to=${encodeURIComponent(target)}`;

/** What a link reads as to someone who may not open the page it leads to (lib/links/closed.ts), never the page's name. */
export const CLOSED_LINK_WORDS = "A page you can't open";

/** Said when somebody rests on one: a mistyped link reads the same as a private one, so its writer is told what to look for. */
export const CLOSED_LINK_WHY = "This link leads to a page in a space you are not in, or to one that does not exist.";

const PAGE_ADDRESS = /^(https?:\/\/[^/?#]+)?(\/p\/pge_[0-9A-Za-z]{16})(?:[/?#]|$)/;
/**
 * `/p/<id>`, whatever follows the id, else null. An address that names a server is ours only on this one's
 * `origin`: a page of another Library is an ordinary link out.
 */
export function pageAddress(href: string, origin: string | undefined = globalThis.location?.origin): string | null {
  const m = PAGE_ADDRESS.exec(href);
  return m && (!m[1] || m[1] === origin) ? m[2]! : null;
}

/**
 * The side panel's opener while the shell has one mounted: true when it reads the page beside what is on
 * screen, false for anything it does not read. Null outside the shell.
 */
let opener: ((href: string) => boolean) | null = null;
export function setPreviewOpener(open: ((href: string) => boolean) | null): void {
  opener = open;
}
/** True when the side panel took `href`; the caller navigates otherwise. */
const openInPreview = (href: string): boolean => opener?.(href) ?? false;

/** Goes where a page link points: beside this page in the side panel, a new tab with Cmd/Ctrl (or the middle button), else this tab. */
export function followPageLink(href: string, event: MouseEvent): void {
  event.preventDefault();
  if (event.metaKey || event.ctrlKey || event.button === 1) window.open(href, "_blank", "noopener");
  else if (!openInPreview(href)) window.location.assign(href);
}
