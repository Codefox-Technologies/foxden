/** Where a click on a `[[link]]` in page `pageId` goes: the route that finds what it names (`app/(app)/p/[id]/link`, `follow.ts`). */
export const pageLinkHref = (pageId: string, target: string): string => `/p/${encodeURIComponent(pageId)}/link?to=${encodeURIComponent(target)}`;

/**
 * The side panel's opener while the signed-in shell has one mounted (components/preview/PreviewProvider.tsx):
 * given an href, it reads the page beside what is on screen and answers true, or answers false for anything
 * it does not read (a space, a page's history, a link to the page already open). Null outside the shell.
 */
let opener: ((href: string) => boolean) | null = null;
export function setPreviewOpener(open: ((href: string) => boolean) | null): void {
  opener = open;
}
/** True when the side panel took `href`; the caller navigates otherwise. */
export const openInPreview = (href: string): boolean => opener?.(href) ?? false;

/** Goes where a page link points: beside this page in the side panel, a new tab with Cmd/Ctrl (or the middle button), else this tab. */
export function followPageLink(href: string, event: MouseEvent): void {
  event.preventDefault();
  if (event.metaKey || event.ctrlKey || event.button === 1) window.open(href, "_blank", "noopener");
  else if (!openInPreview(href)) window.location.assign(href);
}
