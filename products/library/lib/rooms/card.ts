import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { fileTexts } from "@/lib/db/schema";
import { cutDelivery, liveItems } from "./deliver";
import { roomLink, sourceSpaceIds, type RoomRow } from "./rooms";
import { visitRoom } from "./visitor";

/**
 * What a room link shows where it is pasted (Slack, WhatsApp, Teams, LinkedIn: their link previews), asked by
 * Anselm: the room's name, who shared it and with whom, how many documents it holds, the titles of the
 * first few that open without a step, and a small first view of the first of them (Corwin: the suite's own card, with
 * a thumbnail beside it, even if it is hardly legible). Never the title or the first view of a document behind the
 * NDA, an approval or another step, which the holder of the link has not reached. A link that opens nothing (unknown,
 * removed, a domain since blocked, a held, deleted or closed room) and a manager's preview have no card of their own:
 * they unfurl into the generic Vulpes card, as every link did before (lib/brand/head.ts).
 *
 * Read as a link-preview fetcher reads it, with no cookie: what it shows is the same for whoever pastes the link,
 * and reading it records nothing and writes nothing.
 */
export interface RoomCard {
  title: string;
  description: string;
  /** Who shared it, as the room names its organisation. */
  from: string;
  /** "3 documents" (or "its own page"). */
  holds: string;
  /** The titles named, at most `NAMED`. */
  named: string[];
  /** The first view of the first document that opens without a step: its title and its opening lines, as text. */
  thumb: { title: string; lines: Line[] } | null;
  /** The room's link, the card's address. */
  url: string;
}

/**
 * The picture's drawing (components/rooms/RoomCardImage.tsx): changed with it, so every card already pasted is drawn again.
 * Chat apps keep a picture by its address, apart from the page that names it: a new address is the only way they fetch
 * it again.
 */
const CARD_DESIGN = 2;

/** The picture's address, with what it shows in it: a room renamed, a document changed or a new drawing is a new address. */
export function cardImageUrl(card: RoomCard): string {
  const shown = JSON.stringify([CARD_DESIGN, card.title, card.from, card.holds, card.named, card.thumb]);
  return `${card.url}card?v=${createHash("sha256").update(shown).digest("base64url").slice(0, 12)}`;
}

/** How many document titles a card names; the rest are counted. */
export const NAMED = 3;

/** How much of a document's opening the thumbnail draws. */
const THUMB_LINES = 14;
const THUMB_LINE_CHARS = 60;

/** One line of a document's opening: its words, and whether it was a heading. */
export interface Line {
  text: string;
  heading: boolean;
}

/** "A, B and C" / "A, B, C and 2 more". */
export function listed(titles: readonly string[], total: number): string {
  const more = total - titles.length;
  const parts = more > 0 ? [...titles, `${more} more`] : [...titles];
  return parts.length <= 1 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

/**
 * A document's opening as the thumbnail's lines: words only, no markup, no links' addresses, no images, and no field a
 * room fills in for its reader (`{first name}`), each line cut to fit.
 */
export function openingLines(text: string, max = THUMB_LINES): Line[] {
  const out: Line[] = [];
  let fenced = false;
  for (const raw of text.replace(/\r\n/g, "\n").split("\n")) {
    if (/^\s*(```|~~~)/.test(raw)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const heading = /^\s{0,3}#{1,6}\s/.test(raw);
    const line = raw
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, a: string, b?: string) => b ?? a)
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/<[^>]+>/g, "")
      .replace(/\{[^}]{1,40}\}/g, "")
      .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/, "")
      .replace(/[*_`~|]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!line || /^-{3,}$/.test(line)) continue;
    out.push({ text: line.length > THUMB_LINE_CHARS ? `${line.slice(0, THUMB_LINE_CHARS - 1).trimEnd()}…` : line, heading });
    if (out.length >= max) break;
  }
  return out;
}

export async function roomCard(db: DbOrTx, token: string, now = new Date()): Promise<RoomCard | null> {
  const v = await visitRoom(db, token, undefined, now);
  // A person's link (asking their code, or opening without one where nothing can be mailed) and a room's own link.
  if (!(v.step === "verify" || v.step === "join" || (v.step === "open" && !v.preview))) return null;
  const room: RoomRow = v.room;
  const items = await liveItems(db, room, { readOnly: true });
  const sources = await sourceSpaceIds(db, room);
  // What a visitor's home lists: the room's home is the room itself, not one of its documents (lib/rooms/builder.ts
  // `contentsLine`); a gated item is listed, shut; an open one only while the room may still serve it (`cutDelivery`:
  // not one since marked internal or confidential, or taken out of the room's sources).
  const listedItems: Array<{ item: Item; open: Cut | null }> = [];
  for (const item of items.slice(0, MAX_ITEMS)) {
    if (item.isHome || item.withdrawnAt) continue;
    if (item.gated || !item.pageId) {
      listedItems.push({ item, open: null });
      continue;
    }
    const cut = await cutDelivery(db, room, sources, item.pageId, item.versionId, room.keepsUp === true);
    if (cut.ok || cut.reason === "not-ready") listedItems.push({ item, open: cut.ok ? cut : null });
  }
  const docs = listedItems.length;
  // Named: an item that opens without a step (a page the room serves, or a reference); never one behind a step.
  const nameable = listedItems.filter((l) => !l.item.gated && (l.open || !l.item.pageId));
  const named = nameable.map((l) => l.item.title.trim()).filter(Boolean).slice(0, NAMED);
  const holds = docs || items.length === 0 ? `${docs} ${docs === 1 ? "document" : "documents"}` : "its own page";
  const forWhom = room.preparedFor?.trim();
  const shared = `${v.organisation} shared ${holds === "its own page" ? "a room" : holds}${forWhom ? ` with ${forWhom}` : ""}`;
  const description = named.length ? `${shared}: ${listed(named, docs)}.` : `${shared}.`;
  const first = listedItems.find((l) => l.open);
  return { title: room.name, description, from: v.organisation, holds, named, thumb: first?.open ? await firstView(db, first.item, first.open) : null, url: roomLink(token) };
}

type Item = Awaited<ReturnType<typeof liveItems>>[number];
type Cut = Extract<Awaited<ReturnType<typeof cutDelivery>>, { ok: true }>;

/** At most this many of a room's items are read for its card. */
const MAX_ITEMS = 60;

/**
 * The thumbnail's text, from the cut a visitor is served of the first document that opens without a step: a doc's
 * opening, a file's extracted text (once it has been read), and nothing of an interactive page.
 */
async function firstView(db: DbOrTx, item: Item, cut: Cut): Promise<RoomCard["thumb"]> {
  let text: string | null = null;
  if (cut.page.kind === "doc") text = cut.version.markdown;
  else if (cut.page.kind === "file") {
    const [t] = await db.select({ status: fileTexts.status, text: fileTexts.text }).from(fileTexts).where(eq(fileTexts.versionId, cut.version.id));
    text = t?.status === "scanned" ? t.text : null;
  }
  const lines = text ? openingLines(text) : [];
  // A doc opens with its own title as a heading: the thumbnail's title says it once.
  const title = item.title.trim();
  const body = lines[0]?.text.toLowerCase() === title.toLowerCase() ? lines.slice(1) : lines;
  return body.length ? { title, lines: body } : null;
}
