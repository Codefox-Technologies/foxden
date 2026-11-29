/**
 * The visitor's address grammar (design §11): the old data room's,
 * so every link it ever sent keeps working by construction. This module holds the names (an item's slug,
 * its old addresses, its download address) and the two answers a page cannot give, because a page can
 * only redirect with 307 or 308 and the contract is 301:
 *
 * - `/r/<t>` (no trailing slash) answers 301 to `/r/<t>/`, for a live link only (the query is dropped,
 *   as the old room dropped it);
 * - `/r/<t>/doc/<old>` and `/r/<t>/doc/<old>.pdf` answer 301 to the item the old address now names,
 *   keeping the query string, or to the home (`/r/<t>/`) when it names the home. A live item's own slug
 *   always wins over an alias, so a slug can be used again.
 *
 * proxy.ts asks `roomRedirect` before Next routes the request; everything else in the grammar is a page
 * or a route under app/(outside)/r/[token]/, and an unknown or revoked token is a 404 everywhere.
 */
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { and, eq, isNotNull, isNull, or } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { dataRoomImports, invitees, roomItems, rooms } from "@/lib/db/schema";
import { isOutsideToken } from "@/lib/outside/host";

/** An item's address, `/r/<t>/doc/<slug>`: lowercase words and hyphens (0023's CHECK). */
export const SLUG = /^[a-z0-9][a-z0-9-]{0,79}$/;

/** A download address, `/r/<t>/<name>` (`deck.pdf`): a file name, never one of the room's own routes. */
export const DOWNLOAD_ALIAS = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

/** The room's own routes under `/r/<t>/`, which no download address may take. */
export const RESERVED_NAMES: ReadonlySet<string> = new Set(["doc", "privacy", "file", "i", "pdfjs", "logo", "api", "gate", "join", "verify"]);

/** An item's slug from its title: lowercase words joined by hyphens. */
export function slugFor(title: string): string {
  const slug = title
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  return slug || "item";
}

/** Old addresses typed into a field, one per line or with commas: each a slug, `.pdf` accepted and dropped. */
export function parseAliases(text: string): { ok: true; aliases: string[] } | { ok: false; message: string } {
  const out = new Set<string>();
  for (const raw of text.split(/[\s,]+/).filter(Boolean)) {
    const a = raw.trim().toLowerCase().replace(/^\/+|\/+$/g, "").replace(/^doc\//, "").replace(/\.pdf$/, "");
    if (!SLUG.test(a)) return { ok: false, message: `"${raw.slice(0, 80)}" is not an address. An old address is lowercase words and hyphens, such as how-we-work.` };
    out.add(a);
  }
  if (out.size > 50) return { ok: false, message: "An item keeps at most 50 old addresses." };
  return { ok: true, aliases: [...out].sort() };
}

/** Whether a download address is one a room may use. */
export const validDownloadAlias = (name: string) => DOWNLOAD_ALIAS.test(name) && !RESERVED_NAMES.has(name.toLowerCase());

/** A room or join link's token hashed as it is stored (0023): 22 characters (the old data room's) or 43. */
export const tokenHash = (token: string) => sha256Hex(token);

const PATH = /^\/r\/([A-Za-z0-9_-]{22}|[A-Za-z0-9_-]{43})(?:\/doc\/([^/]+))?$/;

/**
 * The 301 a room address answers before routing, or null to let it route as it is. `pathname` is the
 * request's, undecoded; `search` its query string with the `?`.
 */
export async function roomRedirect(db: DbOrTx, pathname: string, search: string): Promise<string | null> {
  const m = PATH.exec(pathname);
  if (!m || !isOutsideToken(m[1]!)) return null;
  const token = m[1]!;
  const seg = m[2];
  const hash = tokenHash(token);
  // A deleted room's links answer as unknown ones do, old addresses too (0044): no 301 says they were ever links.
  // The same for a room nobody has published (a draft, or one an agent holds).
  const [invitee] = await db
    .select({ roomId: invitees.roomId })
    .from(invitees)
    .innerJoin(rooms, and(eq(rooms.organisationId, invitees.organisationId), eq(rooms.id, invitees.roomId)))
    .where(and(eq(invitees.tokenHash, hash), isNull(invitees.revokedAt), isNull(rooms.deletedAt), isNull(rooms.held), or(isNotNull(rooms.publishedAt), isNull(rooms.opensOnPublish))));
  if (seg === undefined) {
    if (invitee) return `/r/${token}/`;
    const [join] = await db.select({ id: rooms.id }).from(rooms).where(and(eq(rooms.joinTokenHash, hash), or(eq(rooms.selfInvite, true), eq(rooms.openLink, true)), isNull(rooms.deletedAt), isNull(rooms.held), or(isNotNull(rooms.publishedAt), isNull(rooms.opensOnPublish))));
    return join ? `/r/${token}/` : null;
  }
  if (!invitee) return null;
  let slug: string;
  try {
    slug = decodeURIComponent(seg).replace(/\.pdf$/, "");
  } catch {
    return null;
  }
  const items = await db
    .select({ slug: roomItems.slug, aliases: roomItems.aliases, isHome: roomItems.isHome })
    .from(roomItems)
    .where(and(eq(roomItems.roomId, invitee.roomId), isNull(roomItems.removedAt)));
  const home = `/r/${token}/${search}`;
  // A live item's own slug always wins, so a slug can be used again; the home's own slug is the home.
  const live = items.find((i) => i.slug === slug);
  if (live) return live.isHome && seg === slug ? home : null;
  const target = items.find((i) => i.aliases.includes(slug));
  if (!target) return null;
  return target.isHome ? home : `/r/${token}/doc/${target.slug}${search}`;
}

/**
 * Whether a segment is the old data room's admin token for an import here: matched by its
 * SHA-256, which is all the import keeps. proxy.ts then leads `/r/_admin/<token>` to the rooms list.
 */
export async function isOldAdminToken(db: DbOrTx, segment: string): Promise<boolean> {
  if (segment.length < 24 || segment.length > 200) return false;
  const [row] = await db.select({ source: dataRoomImports.source }).from(dataRoomImports).where(eq(dataRoomImports.adminTokenHash, tokenHash(segment))).limit(1);
  return !!row;
}
