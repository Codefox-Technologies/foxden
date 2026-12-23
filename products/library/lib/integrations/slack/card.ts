/**
 * Which pages may be carded in Slack, and the card. Only a page every member already reads with no row of
 * their own (`spaceRightFor` for a plain member), not in the trash, not confidential, its space neither
 * deleted nor archived. Anything else, an unknown id included, gets no card. A room's link is never
 * carded.
 * A card never names an author and never shows an image of the page: the only image is the Vulpes mark
 * (`markUrl`).
 */
import { spaceRightFor, type Visibility } from "@codefox/shared/access";
import { formatDate } from "@codefox/shared/format";
import type { SlackUnfurl } from "@codefox/shared/integrations/slack";
import { GLYPH_LABEL, pageGlyph } from "@/components/kinds";
import type { PageKind } from "@/lib/db/schema";
import { docSummary } from "@/lib/pages/summary";

/** The longest description a card carries; past it, the words are cut at a space and end in an ellipsis. */
export const MAX_DESCRIPTION = 180;

export interface PageFacts {
  trashedAt: Date | null;
  confidential: boolean | null;
  space: { visibility: Visibility | string; deletedAt: Date | null; archivedAt: Date | null };
}

/** Whether every member of the organisation reads the page, and nothing on it narrows that: the only pages that get a card. */
export function isCompanyWide(p: PageFacts): boolean {
  if (p.trashedAt || p.confidential === true) return false;
  if (p.space.deletedAt || p.space.archivedAt) return false;
  // A member with no row of their own in the space: what the ladder gives everyone.
  return spaceRightFor({ visibility: p.space.visibility, memberRight: null }, { role: "member" }) !== null;
}

function clip(text: string, max = MAX_DESCRIPTION): string {
  const words = text.replace(/\s+/g, " ").trim();
  if (words.length <= max) return words;
  const cut = words.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.]+$/, "")}…`;
}

export function docDescription(markdown: string | null | undefined): string | null {
  const said = markdown ? docSummary(markdown) : null;
  return said ? clip(said) : null;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };
const decode = (s: string) => s.replace(/&(amp|lt|gt|quot|apos|nbsp|#39);/g, (_, e: string) => ENTITIES[e]!);

export function artifactDescription(html: string | null | undefined): string | null {
  if (!html) return null;
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    if (!/\bname\s*=\s*["']?description["'\s/>]/i.test(tag)) continue;
    const content = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
    const said = decode(content?.[1] ?? content?.[2] ?? "").trim();
    if (said) return clip(said);
  }
  const body = (/<body\b[^>]*>([\s\S]*)/i.exec(html)?.[1] ?? html.replace(/<head\b[\s\S]*?<\/head>/i, ""))
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|template|noscript|svg)\b[\s\S]*?<\/\1>/gi, " ")
    // An inline element's tags join its words to their neighbours; any other tag ends a run of words.
    .replace(/<\/?(?:a|abbr|b|code|em|i|mark|small|span|strong|sub|sup|u)\b[^>]*>/gi, "")
    .replace(/<[^>]*>/g, " ");
  const words = decode(body).replace(/[*_`~]+/g, "").replace(/\s+/g, " ").trim();
  return words ? clip(words) : null;
}

export function fileDescription(fileName: string | null | undefined): string | null {
  const name = fileName?.trim();
  if (!name) return null;
  const glyph = pageGlyph({ kind: "file", fileName: name });
  const ext = /\.([a-z0-9]{1,8})$/i.exec(name)?.[1];
  const label = glyph !== "file" ? GLYPH_LABEL[glyph] : ext ? `${ext.toUpperCase()} file` : "File";
  return clip(`${name} (${label})`);
}

/** What a card shows of a page: no author, nothing beyond these. */
export interface PageCard {
  id: string;
  title: string;
  kind: PageKind;
  spaceName: string;
  description: string | null;
  updatedAt: Date;
}

const KIND_WORDS: Record<PageKind, string> = { doc: "Doc", file: "File", artifact: "Page" };

/** Slack's mrkdwn reads these three as markup; everything else a person typed stays as typed. */
const mrkdwnSafe = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The Vulpes mark, one fixed public file (app/icons): the same image for every card, never one made from a page. */
export const markUrl = (baseUrl: string) => `${baseUrl.replace(/\/+$/, "")}/icons/apple-touch-icon.png`;

/**
 * Plain text in Slack's own colours, so it reads in both themes. The date is Slack's own token, which each
 * reader sees in their time zone; the fallback after the pipe is UTC.
 */
export function unfurlCard(card: PageCard, baseUrl: string): SlackUnfurl {
  const href = `${baseUrl.replace(/\/+$/, "")}/p/${encodeURIComponent(card.id)}`;
  const title = mrkdwnSafe(clip(card.title.replace(/\|/g, "¦"), 150) || "Untitled");
  const seconds = Math.floor(card.updatedAt.getTime() / 1000);
  const fallback = formatDate(card.updatedAt, { timeZone: "UTC" });
  const lines = [`*<${href}|${title}>*`, ...(card.description ? [mrkdwnSafe(card.description)] : [])];
  return {
    blocks: [
      {
        type: "section",
        text: { type: "mrkdwn", text: lines.join("\n") },
        accessory: { type: "image", image_url: markUrl(baseUrl), alt_text: "Vulpes" },
      },
      {
        type: "context",
        elements: [{ type: "mrkdwn", text: `${mrkdwnSafe(card.spaceName)}  ·  ${KIND_WORDS[card.kind]}  ·  Updated <!date^${seconds}^{date_short_pretty}|${fallback}>` }],
      },
    ],
  };
}
