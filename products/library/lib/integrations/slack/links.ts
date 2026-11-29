/**
 * Which links in a Slack `link_shared` event are this Library's pages (lib/integrations/slack/card.ts says which
 * of those get a card). Kept apart and dependency-free, since the event route reads it before it answers Slack.
 */

/** The most links one event's cards are made for (Slack names a handful per message). */
export const MAX_LINKS = 10;

/** A page's own address: `/p/<id>`, with nothing after it but a slash, a query or a fragment. */
const PAGE_PATH = /^\/p\/([A-Za-z0-9_-]{1,80})\/?$/;

/** A link Slack named, as it spelled it (the card is keyed on that spelling), and the page it is for. */
export interface PageLink {
  url: string;
  pageId: string;
}

/** The links in an event that are this Library's pages: its own origin, `/p/<id>`. Another host, a room's link or any other path is not one. */
export function pageLinks(urls: readonly unknown[], baseUrl: string): PageLink[] {
  const own = new URL(baseUrl).origin;
  const out: PageLink[] = [];
  for (const raw of urls) {
    if (typeof raw !== "string" || raw.length > 2_000) continue;
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      continue;
    }
    if (url.origin !== own || url.username || url.password) continue;
    const pageId = PAGE_PATH.exec(url.pathname)?.[1];
    if (pageId && !out.some((l) => l.url === raw)) out.push({ url: raw, pageId });
    if (out.length >= MAX_LINKS) break;
  }
  return out;
}
