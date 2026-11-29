/**
 * The card a link-preview fetcher reads from an address behind sign-in.
 *
 * Slack, WhatsApp, LinkedIn and the rest fetch a pasted link without anyone's session, so a page behind
 * sign-in sends them to the sign-in screen, and the preview names that screen ("Sign in · Foxden Admin")
 * or nothing. A product's proxy may answer such a fetcher with `linkPreviewPage` instead: a document that
 * holds the product's generic card and nothing else, so the link unfurls into the product it belongs to.
 *
 * Only the generic card, ever: never a page's title, text, space, organisation or author, and never a
 * lookup of the address to build it, so a real, private, deleted or made-up address all answer the same
 * bytes. That is also why trusting the user agent here is safe: anyone may send one of these names, and
 * all they get is what the product's own sign-in page already says about it.
 */

/**
 * The fetchers that read a pasted link to draw its preview: Slack (pages and images), WhatsApp (and Signal,
 * which fetches under its name), Facebook, Messenger and iMessage (`facebookexternalhit`, `Facebot`), X,
 * LinkedIn, Discord, Telegram, Apple, Microsoft Teams and Skype, and the embed services chat tools use.
 * Each name is a fetcher's own, never an in-app browser's: a person opening the link inside Facebook,
 * LinkedIn, X or Telegram (`FBAN`, `LinkedInApp`, `Twitter for iPhone`, `Telegram-Android`) still goes to
 * sign-in. A miss costs a preview, nothing more.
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

const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * The whole document a fetcher gets: the card's Open Graph and Twitter tags with every image made absolute
 * against `origin` (a fetcher resolves nothing), the product's name as its title, and an empty body.
 */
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
  const meta = tags.map(([attribute, key, value]) => `<meta ${attribute}="${key}" content="${escape(String(value))}">`).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escape(og.siteName)}</title>${meta}</head><body></body></html>`;
}
