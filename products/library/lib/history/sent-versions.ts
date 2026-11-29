import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { outsideSends, pages, roomItems, roomPublications, shares, spaces, users, versions } from "@/lib/db/schema";
import { dayStart } from "@/lib/history/sent";
import { roomFor } from "@/lib/rooms/rooms";
import { readableSpace, type Viewer } from "@/lib/spaces/access";

/**
 * The versions people sent, across spaces (build phase release 2, item 4): of the live pages with one key, in every
 * space the caller can read, each version that was put in front of someone outside, newest send first. It is where an
 * agent finds examples of work people signed off (every client's sent deck, by the key `deck`), with no mark to
 * curate: sent means signed off (lib/history/sent.ts, whose rules this keeps).
 *
 * - **Sent:** a room add or publish of the version as an item's open cut (the locked cut is Library's pick, not a
 *   person's), and an email or link share pinned to it. A link that follows the latest, and a share with a colleague,
 *   send nothing outside. And a send a person recorded as made another way (0073: their own mail, a meeting),
 *   counted from the day it went, until it is withdrawn. Every one of these is a person's act: no MCP tool adds to a
 *   room, publishes or shares, and `record_sent` refuses an agent.
 * - **One space, when asked:** `spaceId` keeps the answer to the pages in that space.
 * - **Only what the caller reads:** a page in a space they cannot read is never named or counted. A room is named
 *   only to someone who may see it (`roomFor`); for anyone else its entry says a room, not which. Never an address.
 * - An agent is not offered a version that holds a credential, which it could not read.
 * - Capped: at most `limit` versions, and the newest `SCAN` sends looked at.
 */

export const SENT_VERSIONS_MAX = 50;
/** The most sends read for one answer: enough for every version a busy key has had sent, bounded all the same. */
const SCAN = 2_000;

export interface Send {
  via: "room" | "share" | "outside";
  room: { id: string; name: string } | null;
  action: "added" | "published" | null;
  kind: "email" | "link" | null;
  /** A recorded send's note (how it went), else null. */
  note: string | null;
  by: string;
  at: Date;
}

export interface SentVersion {
  page: { id: string; title: string; kind: string; key: string };
  space: { id: string; slug: string; name: string };
  version: number;
  name: string | null;
  sentAt: Date;
  sends: Send[];
}

export async function sentVersions(
  db: DbOrTx,
  viewer: Viewer & { kind: "person" | "agent" },
  key: string,
  limit: number,
  opts: { spaceId?: string } = {},
): Promise<{ versions: SentVersion[]; more: boolean }> {
  const org = viewer.organisationId;
  const keyed = await db
    .select({ id: pages.id, title: pages.title, kind: pages.kind, spaceId: spaces.id, slug: spaces.slug, spaceName: spaces.name })
    .from(pages)
    .innerJoin(spaces, eq(spaces.id, pages.spaceId))
    .where(and(eq(pages.organisationId, org), eq(pages.key, key), isNull(pages.trashedAt), readableSpace(viewer), opts.spaceId ? eq(pages.spaceId, opts.spaceId) : undefined));
  if (!keyed.length) return { versions: [], more: false };
  const ids = keyed.map((p) => p.id);

  const [roomSends, shareSends, outside] = await Promise.all([
    db
      .select({ pageId: roomItems.pageId, number: roomPublications.version, roomId: roomPublications.roomId, action: roomPublications.action, by: users.name, at: roomPublications.publishedAt })
      .from(roomPublications)
      .innerJoin(roomItems, and(eq(roomItems.organisationId, roomPublications.organisationId), eq(roomItems.id, roomPublications.itemId)))
      .leftJoin(users, and(eq(users.organisationId, roomPublications.organisationId), eq(users.id, roomPublications.publishedBy)))
      .where(and(eq(roomPublications.organisationId, org), inArray(roomItems.pageId, ids), inArray(roomPublications.action, ["added", "published"])))
      .orderBy(desc(roomPublications.publishedAt))
      .limit(SCAN),
    db
      .select({ pageId: shares.pageId, number: versions.number, kind: shares.kind, by: users.name, at: shares.createdAt })
      .from(shares)
      .innerJoin(versions, and(eq(versions.organisationId, shares.organisationId), eq(versions.id, shares.versionId)))
      .leftJoin(users, and(eq(users.organisationId, shares.organisationId), eq(users.id, shares.createdBy)))
      .where(and(eq(shares.organisationId, org), inArray(shares.pageId, ids), inArray(shares.kind, ["email", "link"]), eq(shares.followsLatest, false)))
      .orderBy(desc(shares.createdAt))
      .limit(SCAN),
    db
      .select({ pageId: outsideSends.pageId, number: versions.number, sentOn: outsideSends.sentOn, note: outsideSends.note, by: users.name })
      .from(outsideSends)
      .innerJoin(versions, and(eq(versions.organisationId, outsideSends.organisationId), eq(versions.id, outsideSends.versionId)))
      .leftJoin(users, and(eq(users.organisationId, outsideSends.organisationId), eq(users.id, outsideSends.recordedBy)))
      .where(and(eq(outsideSends.organisationId, org), inArray(outsideSends.pageId, ids), isNull(outsideSends.withdrawnAt)))
      .orderBy(desc(outsideSends.sentOn))
      .limit(SCAN),
  ]);

  // A room is named only to someone who may see it, a deleted one too.
  const roomNames = new Map<string, string | null>();
  for (const roomId of new Set(roomSends.map((r) => r.roomId))) roomNames.set(roomId, (await roomFor(db, viewer, roomId, { deleted: true }))?.room.name ?? null);

  const byVersion = new Map<string, { pageId: string; number: number; sends: Send[] }>();
  const add = (pageId: string, number: number, send: Send) => {
    const id = `${pageId}@${number}`;
    const entry = byVersion.get(id) ?? { pageId, number, sends: [] };
    entry.sends.push(send);
    byVersion.set(id, entry);
  };
  for (const r of roomSends) {
    if (!r.pageId || r.number === null) continue;
    const name = roomNames.get(r.roomId) ?? null;
    add(r.pageId, r.number, { via: "room", room: name === null ? null : { id: r.roomId, name }, action: r.action as "added" | "published", kind: null, note: null, by: r.by ?? "Someone", at: r.at });
  }
  for (const s of shareSends) add(s.pageId, s.number, { via: "share", room: null, action: null, kind: s.kind as "email" | "link", note: null, by: s.by ?? "Someone", at: s.at });
  for (const o of outside) add(o.pageId, o.number, { via: "outside", room: null, action: null, kind: null, note: o.note, by: o.by ?? "Someone", at: dayStart(o.sentOn) });

  const pageOf = new Map(keyed.map((p) => [p.id, p]));
  const entries = [...byVersion.values()].map((e) => ({ ...e, sends: e.sends.sort((a, b) => b.at.getTime() - a.at.getTime()) }));
  entries.sort((a, b) => b.sends[0]!.at.getTime() - a.sends[0]!.at.getTime());

  // Each version's name, and whether it still holds its content (a purged one is left out, as is a flagged one for an agent).
  const rows = entries.length
    ? await db
        .select({ pageId: versions.pageId, number: versions.number, name: versions.name, purgedAt: versions.purgedAt, flagged: versions.credentialFlagged })
        .from(versions)
        .where(and(eq(versions.organisationId, org), inArray(versions.pageId, [...new Set(entries.map((e) => e.pageId))]), inArray(versions.number, [...new Set(entries.map((e) => e.number))])))
    : [];
  const meta = new Map(rows.map((r) => [`${r.pageId}@${r.number}`, r]));
  const kept = entries.filter((e) => {
    const m = meta.get(`${e.pageId}@${e.number}`);
    return m && !m.purgedAt && !(m.flagged && viewer.kind === "agent");
  });

  return {
    more: kept.length > limit,
    versions: kept.slice(0, limit).map((e) => {
      const p = pageOf.get(e.pageId)!;
      return {
        page: { id: p.id, title: p.title, kind: p.kind, key },
        space: { id: p.spaceId, slug: p.slug, name: p.spaceName },
        version: e.number,
        name: meta.get(`${e.pageId}@${e.number}`)!.name,
        sentAt: e.sends[0]!.at,
        sends: e.sends,
      };
    }),
  };
}
