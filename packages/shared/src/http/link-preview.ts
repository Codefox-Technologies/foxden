/**
 * The card a link-preview fetcher reads from an address behind sign-in. Only the product's generic card, ever:
 * never a page's title, text, space, organisation or author, and never a lookup of the address, so a real,
 * private, deleted or made-up one all answer the same bytes. That is what makes trusting the user agent safe.
 */

import { escapeHtml } from "../email/html.ts";

/**
 * Each name is a fetcher's own, never an in-app browser's (`FBAN`, `LinkedInApp`, `Twitter for iPhone`): a person
 * opening the link there must still go to sign-in. A miss costs a preview, nothing more.
 */
export const LINK_PREVIEW_AGENTS = [
  "Slackbot",
  "Slack-ImgProxy",
  "WhatsApp",
  "facebookexternalhit",
  "Facebot",
  "Twitterbot",
  "LinkedInBot",
  "Discordbot",
  "TelegramBot",
  "Applebot",
  "SkypeUriPreview",
  "redditbot",
  "Pinterestbot",
  "Iframely",
  "Embedly",
  "Google-PageRenderer",
  "Snap URL Preview Service",
] as const;

const AGENT = new RegExp(LINK_PREVIEW_AGENTS.map((name) => name.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&")).join("|"), "i");

/** Whether a request's `User-Agent` names a link-preview fetcher (`LINK_PREVIEW_AGENTS`). */
export function isLinkPreviewFetcher(userAgent: string | null | undefined): boolean {
  return typeof userAgent === "string" && AGENT.test(userAgent);
}

interface CardImage {
  url: string;
  width: number;
  height: number;
  alt: string;
}

/** The card as `packages/brand/react/suite-head.ts`' `shareCard(head)` returns it (the generic one). */
export interface PreviewCard {
  openGraph: { type: string; siteName: string; title: string; description: string; images: readonly CardImage[] };
  twitter: { card: string; title: string; description: string; images: readonly CardImage[] };
}

/** Images are made absolute against `origin`: a fetcher resolves nothing. */
export function linkPreviewPage(card: PreviewCard, origin: string): string {
  const absolute = (url: string) => new URL(url, origin).toString();
  const og = card.openGraph;
  const tw = card.twitter;
  const tags: [attribute: "property" | "name", key: string, value: string | number][] = [
    ["name", "description", og.description],
    ["property", "og:type", og.type],
    ["property", "og:site_name", og.siteName],
    ["property", "og:title", og.title],
    ["property", "og:description", og.description],
    ...og.images.flatMap((image): typeof tags => [
      ["property", "og:image", absolute(image.url)],
      ["property", "og:image:width", image.width],
      ["property", "og:image:height", image.height],
      ["property", "og:image:alt", image.alt],
    ]),
    ["name", "twitter:card", tw.card],
    ["name", "twitter:title", tw.title],
    ["name", "twitter:description", tw.description],
    ...tw.images.flatMap((image): typeof tags => [
      ["name", "twitter:image", absolute(image.url)],
      ["name", "twitter:image:alt", image.alt],
    ]),
  ];
  const meta = tags.map(([attribute, key, value]) => `<meta ${attribute}="${key}" content="${escapeHtml(String(value))}">`).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(og.siteName)}</title>${meta}</head><body></body></html>`;
}
