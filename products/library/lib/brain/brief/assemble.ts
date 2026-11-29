/**
 * A briefing's facts (B4): for one client space, what we sent, what they read and for how long, their
 * open questions, the last calls' decisions and actions, what changed here since, and, for a meeting, who is coming.
 * No AI: every line is read from Library's own records, each one citing the page and version it comes from.
 *
 * - **Read as one viewer,** at the moment it is assembled: the caller for the live view and MCP's `client_briefing`,
 *   the brain's identity for the page it writes. A space they cannot read is null. A room is the client space's own
 *   (its rooms, not another space's that draws on it), seen only where the viewer may see its activity (`roomFor`:
 *   its owner, or someone who may edit the space); what was shared outside, only by someone who may edit the space
 *   (the sent record's rule, lib/history/sent.ts).
 * - **The page is every reader's** (`everyReader`): it is in the space, so it holds only what everyone who reads the
 *   space may already open there, the call pages and what changed. No room, reader, question or share is read for it,
 *   and the invite is counted, never named: those stay in the live view, for the people who may see them.
 * - **A citation links a page only in this space,** which everyone who reads the briefing reads; a room item from
 *   another space is named by the title its readers saw, with its version, and no link.
 * - **A call page whose version may not go out** (flagged for a credential, purged) gives no lines: it is counted in
 *   `heldBack`, so no text from it is copied into the briefing.
 * - Never an address: people are named as the room's invitees were, and anyone else coming is counted.
 */
import { and, desc, eq, gt, inArray, isNull, like, notLike, or } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { brainCallPages, brainCalls, invitees, pages, roomItems, roomPublications, roomQuestions, rooms, shares, users, versions, visitItems, visits, type PageKind } from "@/lib/db/schema";
import { deliverable } from "@/lib/outsiders/deliver";
import { roomFor } from "@/lib/rooms/rooms";
import { roomActivity } from "@/lib/rooms/visits/activity";
import { HOME_KEY } from "@/lib/rooms/visits/track";
import { canEditPages, getSpace, type Viewer } from "@/lib/spaces/access";
import { fennecCompanyOf } from "@/lib/spaces/types";
import { PURGED } from "@/lib/write/purge";
import { callKey } from "../listen/render";

/** A page and version a line comes from; `linked` when it is in the briefing's own space. */
export interface Cite {
  pageId: string;
  title: string;
  kind: PageKind;
  version: number;
  linked: boolean;
}

export interface BriefMeeting {
  /** Its id where it was learnt of (Fennec's invite), the same when it moves. */
  id: string;
  title: string;
  start: Date;
  end: Date | null;
  /** The addresses of the client's people invited; never written out, only matched to the rooms' readers. */
  people: string[];
}

export interface SentLine {
  title: string;
  cite: Cite | null;
  via: "room" | "share";
  room: string | null;
  how: "added" | "published" | "email" | "link";
  by: string;
  at: Date;
}

export interface ReadLine {
  room: string;
  person: string;
  visits: number;
  lastAt: Date | null;
  seconds: number;
  items: Array<{ title: string; cite: Cite | null; seconds: number; mostOn: string | null }>;
  unopened: string[];
}

export interface QuestionLine {
  room: string;
  person: string;
  on: string;
  part: string | null;
  at: Date;
  text: string;
  cite: Cite | null;
}

export interface CallLine {
  cite: Cite;
  at: Date | null;
  decisions: string[];
  actions: string[];
}

export interface Briefing {
  space: { id: string; slug: string; name: string };
  /** Assembled for the page every reader of the space reads: nothing of the rooms or the sent record in it. */
  everyReader: boolean;
  /** The Fennec company the space is for, when its type links them. */
  companyId: string | null;
  meeting: (BriefMeeting & { coming: string[]; others: number }) | null;
  madeAt: Date;
  sent: SentLine[];
  read: ReadLine[];
  questions: QuestionLine[];
  calls: CallLine[];
  /** Pages changed here since the last call (or `since`, without one). */
  changed: Array<{ cite: Cite; at: Date }>;
  since: Date;
  /** Call pages whose latest version may not go out, so no line was taken from them. */
  heldBack: number;
}

/** How many of each a briefing carries, newest first: it is a page to read before a meeting, not a report. */
export const BRIEF_LIMITS = { rooms: 10, sent: 15, readers: 15, questions: 15, calls: 3, changed: 10, sinceDays: 14 } as const;

/** Pages of the brain's own (its briefings, call pages and their folders) are never what changed. */
const OWN_KEYS = ["briefings/%", "calls/%", "brain/%"];

const by = (name: string | null | undefined) => name?.trim() || "Someone";

/** Folds a second row of the same person in a room into their line: visits and time added, the later visit kept, each item's time summed, and "not opened" only what neither row opened. */
function mergeRead(into: ReadLine, more: ReadLine): void {
  if (!more.visits) return;
  const first = into.visits === 0;
  into.visits += more.visits;
  into.seconds += more.seconds;
  if (more.lastAt && (!into.lastAt || more.lastAt > into.lastAt)) into.lastAt = more.lastAt;
  for (const item of more.items) {
    const same = into.items.find((i) => i.title === item.title);
    if (same) same.seconds += item.seconds;
    else into.items.push({ ...item });
  }
  into.items.sort((a, b) => b.seconds - a.seconds);
  into.unopened = first ? [...more.unopened] : into.unopened.filter((title) => more.unopened.includes(title));
}

export async function assembleBriefing(db: DbOrTx, viewer: Viewer, spaceId: string, opts: { meeting?: BriefMeeting | null; now?: Date; everyReader?: boolean } = {}): Promise<Briefing | null> {
  const now = opts.now ?? new Date();
  const space = await getSpace(db, viewer, { id: spaceId });
  if (!space) return null;
  const org = viewer.organisationId;
  const everyReader = opts.everyReader ?? false;

  // Every live page of the space the viewer reads, by id: what a line may link.
  const own = new Map(
    (await db.select({ id: pages.id, title: pages.title, kind: pages.kind }).from(pages).where(and(eq(pages.organisationId, org), eq(pages.spaceId, space.id), isNull(pages.trashedAt)))).map((p) => [p.id, p]),
  );
  const cite = (pageId: string | null, version: number | null, title: string): Cite | null => {
    if (!pageId || version === null) return null;
    const p = own.get(pageId);
    return { pageId, title: p?.title ?? title, kind: p?.kind ?? "doc", version, linked: !!p };
  };

  // The space's own rooms whose activity the viewer may see, newest first; none for the page every reader reads.
  const candidates = everyReader
    ? []
    : await db.select({ id: rooms.id }).from(rooms).where(and(eq(rooms.organisationId, org), eq(rooms.spaceId, space.id), isNull(rooms.deletedAt))).orderBy(desc(rooms.createdAt)).limit(BRIEF_LIMITS.rooms * 3);
  const seen = [];
  for (const c of candidates) {
    const access = await roomFor(db, viewer, c.id);
    if (access) seen.push(access.room);
    if (seen.length >= BRIEF_LIMITS.rooms) break;
  }
  const roomIds = seen.map((r) => r.id);
  const roomName = new Map(seen.map((r) => [r.id, r.name]));
  const items = roomIds.length ? await db.select().from(roomItems).where(inArray(roomItems.roomId, roomIds)) : [];
  const item = new Map(items.map((i) => [i.id, i]));

  // What we sent: each item's last add or publish (its open cut), and the space's pages shared outside, pinned.
  const sent: SentLine[] = [];
  if (roomIds.length) {
    const pubs = await db
      .select({ itemId: roomPublications.itemId, roomId: roomPublications.roomId, action: roomPublications.action, version: roomPublications.version, by: users.name, at: roomPublications.publishedAt })
      .from(roomPublications)
      .leftJoin(users, and(eq(users.organisationId, roomPublications.organisationId), eq(users.id, roomPublications.publishedBy)))
      .where(and(inArray(roomPublications.roomId, roomIds), inArray(roomPublications.action, ["added", "published"])))
      .orderBy(desc(roomPublications.publishedAt), desc(roomPublications.id));
    const done = new Set<string>();
    for (const p of pubs) {
      const it = item.get(p.itemId);
      if (done.has(p.itemId) || !it || it.removedAt) continue;
      done.add(p.itemId);
      sent.push({ title: it.title, cite: cite(it.pageId, p.version, it.title), via: "room", room: roomName.get(p.roomId) ?? null, how: p.action as "added" | "published", by: by(p.by), at: p.at });
    }
  }
  // Shared outside: the sent record, its editors' only, and never on the page every reader reads.
  if (own.size && !everyReader && canEditPages(space)) {
    const shared = await db
      .select({ pageId: shares.pageId, kind: shares.kind, number: versions.number, by: users.name, at: shares.createdAt })
      .from(shares)
      .innerJoin(versions, and(eq(versions.organisationId, shares.organisationId), eq(versions.id, shares.versionId)))
      .leftJoin(users, and(eq(users.organisationId, shares.organisationId), eq(users.id, shares.createdBy)))
      .where(and(eq(shares.organisationId, org), inArray(shares.pageId, [...own.keys()]), inArray(shares.kind, ["email", "link"]), eq(shares.followsLatest, false), isNull(shares.revokedAt)))
      .orderBy(desc(shares.createdAt));
    for (const s of shared) {
      const p = own.get(s.pageId)!;
      sent.push({ title: p.title, cite: cite(s.pageId, s.number, p.title), via: "share", room: null, how: s.kind as "email" | "link", by: by(s.by), at: s.at });
    }
  }
  sent.sort((a, b) => b.at.getTime() - a.at.getTime());

  // What they read, per room and reader, from the room's own totals (the Activity screen's numbers).
  const read: ReadLine[] = [];
  const inRoom = new Map<string, ReadLine>();
  const questions: QuestionLine[] = [];
  const readers = new Map<string, string>();
  for (const room of seen) {
    const activity = await roomActivity(db, room, now, { timeline: 0 });
    const live = items.filter((i) => i.roomId === room.id && !i.removedAt && !i.isHome);
    const latestRead = new Map<string, number>();
    for (const r of await db
      .select({ inviteeId: visits.inviteeId, itemKey: visitItems.itemKey, version: visitItems.version, lastAt: visitItems.lastAt })
      .from(visitItems)
      .innerJoin(visits, eq(visits.id, visitItems.visitId))
      .where(eq(visits.roomId, room.id))
      .orderBy(visitItems.lastAt)) {
      if (r.version !== null) latestRead.set(`${r.inviteeId}:${r.itemKey}`, r.version);
    }
    const partTitle = (itemKey: string, part: string) => activity.pages.find((p) => p.item.key === itemKey)?.parts.find((x) => x.id === part)?.title ?? null;
    for (const person of activity.people) {
      if (person.revoked) continue;
      readers.set(person.email.trim().toLowerCase(), person.name);
      const totals = activity.totals.get(person.id);
      const itemsRead = [...(totals?.entries() ?? [])]
        .filter(([key, t]) => key !== HOME_KEY && t.seconds > 0)
        .sort((a, b) => b[1].seconds - a[1].seconds)
        .map(([key, t]) => {
          const it = item.get(key);
          const title = activity.columns.find((c) => c.key === key)?.title ?? it?.title ?? "An item since removed";
          const top = Object.entries(t.parts).sort((a, b) => b[1] - a[1])[0];
          return { title, cite: cite(it?.pageId ?? null, latestRead.get(`${person.id}:${key}`) ?? null, title), seconds: t.seconds, mostOn: top ? partTitle(key, top[0]) : null };
        });
      const line: ReadLine = {
        room: room.name,
        person: person.name,
        visits: person.visits,
        lastAt: person.lastSeenAt,
        seconds: person.seconds,
        items: itemsRead,
        unopened: person.visits ? live.filter((i) => !totals?.get(i.id)?.seconds).map((i) => i.title) : [],
      };
      // One person, once per room. A room's link gives someone a new invitation each time they say who they are
      // (another device, another address), and the same person invited twice is two rows too: by name they are
      // one reader, so their visits are told together and "has not opened it yet" is said once, not once a row.
      const who = `${room.id}\n${person.name.replace(/\s+/g, " ").trim().toLowerCase()}`;
      const before = inRoom.get(who);
      if (!before) {
        inRoom.set(who, line);
        read.push(line);
      } else mergeRead(before, line);
    }
    // Their open questions: not replied to here, nor marked answered.
    for (const q of activity.questions) {
      if (q.answeredAt) continue;
      const [raw] = await db.select({ itemKey: roomQuestions.itemKey }).from(roomQuestions).where(eq(roomQuestions.id, q.id));
      const it = raw ? item.get(raw.itemKey) : undefined;
      questions.push({ room: room.name, person: q.name, on: q.item, part: q.part, at: q.at, text: q.body, cite: it ? cite(it.pageId, it.versionId ? await versionNumber(db, it.versionId) : null, it.title) : null });
    }
  }
  read.sort((a, b) => (b.lastAt?.getTime() ?? 0) - (a.lastAt?.getTime() ?? 0) || b.seconds - a.seconds);
  questions.sort((a, b) => b.at.getTime() - a.at.getTime());

  // The last calls: the brain's call pages here, as each one's latest version says now.
  const callPages = await db
    .select({ id: pages.id, key: pages.key })
    .from(pages)
    .where(and(eq(pages.organisationId, org), eq(pages.spaceId, space.id), isNull(pages.trashedAt), like(pages.key, "calls/%")));
  const filed = await db.select({ meetingId: brainCallPages.meetingId, payload: brainCalls.payload }).from(brainCallPages).innerJoin(brainCalls, and(eq(brainCalls.organisationId, brainCallPages.organisationId), eq(brainCalls.meetingId, brainCallPages.meetingId))).where(eq(brainCallPages.spaceId, space.id));
  const startedAt = new Map(filed.flatMap((f) => (f.payload ? [[callKey(f.meetingId), new Date(f.payload.startedAt)] as const] : [])));
  const calls: CallLine[] = [];
  let heldBack = 0;
  for (const p of callPages) {
    const delivery = await deliverable(db, { organisationId: org, pageId: p.id }, "latest");
    if (!delivery.ok) {
      heldBack++;
      continue;
    }
    const { decisions, actions } = callSections(delivery.version.markdown ?? "");
    const at = (p.key && startedAt.get(p.key)) || delivery.version.createdAt;
    calls.push({ cite: cite(p.id, delivery.version.number, delivery.page.title)!, at, decisions, actions });
  }
  calls.sort((a, b) => (b.at?.getTime() ?? 0) - (a.at?.getTime() ?? 0));

  // What changed here since the last call, or the last fortnight.
  const since = calls[0]?.at ?? new Date(now.getTime() - BRIEF_LIMITS.sinceDays * 86_400_000);
  const recent = await db
    .select({ pageId: versions.pageId, number: versions.number, at: versions.createdAt })
    .from(versions)
    .innerJoin(pages, and(eq(pages.organisationId, versions.organisationId), eq(pages.id, versions.pageId)))
    .where(and(eq(versions.organisationId, org), eq(pages.spaceId, space.id), isNull(pages.trashedAt), gt(versions.createdAt, since), ...OWN_KEYS.map((k) => notLikeOrNull(k))))
    .orderBy(desc(versions.createdAt), desc(versions.number));
  const changedSeen = new Set<string>();
  const changed: Briefing["changed"] = [];
  for (const v of recent) {
    if (changedSeen.has(v.pageId) || !own.has(v.pageId)) continue;
    changedSeen.add(v.pageId);
    changed.push({ cite: cite(v.pageId, v.number, own.get(v.pageId)!.title)!, at: v.at });
  }

  // Who is coming: the client's people on the invite, named as the rooms know them; the rest counted.
  let meeting: Briefing["meeting"] = null;
  if (opts.meeting) {
    const wanted = [...new Set(opts.meeting.people.map((e) => e.trim().toLowerCase()))];
    if (roomIds.length) {
      for (const i of await db.select({ email: invitees.email, name: invitees.name }).from(invitees).where(inArray(invitees.roomId, roomIds))) {
        if (!readers.has(i.email.trim().toLowerCase())) readers.set(i.email.trim().toLowerCase(), i.name);
      }
    }
    const coming = [...new Set(wanted.flatMap((e) => (readers.has(e) ? [readers.get(e)!] : [])))];
    meeting = { ...opts.meeting, coming, others: wanted.filter((e) => !readers.has(e)).length };
  }

  return {
    space: { id: space.id, slug: space.slug, name: space.name },
    everyReader,
    companyId: fennecCompanyOf(space),
    meeting,
    madeAt: now,
    sent: sent.slice(0, BRIEF_LIMITS.sent),
    read: read.slice(0, BRIEF_LIMITS.readers),
    questions: questions.slice(0, BRIEF_LIMITS.questions),
    calls: calls.slice(0, BRIEF_LIMITS.calls),
    changed: changed.slice(0, BRIEF_LIMITS.changed),
    since,
    heldBack,
  };
}

/** A page with no key, or one not of this pattern. */
const notLikeOrNull = (pattern: string) => or(isNull(pages.key), notLike(pages.key, pattern))!;

async function versionNumber(db: DbOrTx, versionId: string): Promise<number | null> {
  const [v] = await db.select({ number: versions.number }).from(versions).where(eq(versions.id, versionId));
  return v?.number ?? null;
}

/** A call page's decisions and action items, as its page says them now (lib/brain/listen/render.ts's headings). */
export function callSections(markdown: string): { decisions: string[]; actions: string[] } {
  const out = { decisions: [] as string[], actions: [] as string[] };
  let section: "decisions" | "actions" | null = null;
  for (const raw of markdown.replace(/^---\n[\s\S]*?\n---\n/, "").split("\n")) {
    const line = raw.trim();
    const heading = /^##\s+(.+)$/.exec(line);
    if (heading) {
      section = heading[1]!.trim() === "Decisions" ? "decisions" : heading[1]!.trim() === "Action items" ? "actions" : null;
      continue;
    }
    const bullet = /^[-*+]\s+(.+)$/.exec(line);
    // A line already purged (Arctic took it back) says nothing to copy.
    if (section && bullet && !bullet[1]!.includes(PURGED)) out[section].push(bullet[1]!.trim());
  }
  return out;
}

