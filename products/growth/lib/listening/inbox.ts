import { and, arrayOverlaps, asc, desc, eq, gt, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { publicLink } from "@/lib/watching/public-link";
import { headlineStays } from "./keeping";
import { termsBound } from "./keeping";
import { alias } from "drizzle-orm/pg-core";
import { clampLimit } from "@codefox/shared/list/params.ts";
import { decodeCursor, encodeCursor } from "@codefox/shared/list/cursor.ts";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import {
  alertRules,
  inboxNotes,
  listeningSources,
  mentions,
  posts,
  replies,
  socialAccounts,
  users,
  watchItems,
  type MentionFennec,
  type MentionSupport,
  type MentionKind,
  type MentionParent,
  type MentionStatus,
  type Mood,
  type ReplyState,
  type WatchKind,
} from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { tellPerson } from "@/lib/notifications/tell";
import { mayRelease } from "./hold";
import { saidOf } from "./copies";
import { followersOf } from "./mentions";
import { getListeningSettings } from "./settings";
import { sourceCredit, mayUseWords, SOURCE_WORDS } from "./source-policy";
import { sourceOf } from "./sources";
import { INBOX_REFUSE, MOODS, NOTE_MAX, STATUSES } from "./inbox-words";
import { canReadAgain } from "./own/again";
import { rollUpMentions } from "./rollup";
import { sendsUnhappyIn } from "./unhappy";

export type Assigned = "me" | "nobody" | "anyone" | string;

export interface InboxFilter {
  status?: MentionStatus;
  assigned?: Assigned;
  kinds?: readonly MentionKind[];
  /** A network's name matches the company's own channel on it too. */
  sources?: readonly string[];
  moods?: ReadonlyArray<Mood | "not_read">;
  watchItemId?: string;
  forViewer?: boolean;
  after?: string | null;
  limit?: number;
}

export interface InboxWatchItem {
  id: string;
  name: string;
  kind: WatchKind;
  terms: string[];
}

export interface InboxItem {
  id: string;
  source: string;
  sourceLabel: string;
  network: string | null;
  kind: MentionKind;
  url: string;
  title: string;
  heading: string | null;
  words: string | null;
  lang: string | null;
  /** `followers` only where the network gave it and Settings, Listening shows more than name and handle. */
  author: { name: string | null; handle: string | null; url: string | null; key: string | null; followers: number | null };
  outlet: string | null;
  account: { id: string; network: string; handle: string; displayName: string } | null;
  post: { id: string; name: string; text: string; at: Date | null } | null;
  parent: MentionParent | null;
  threadRoot: string | null;
  watchItems: InboxWatchItem[];
  reach: Record<string, number> | null;
  publishedAt: Date | null;
  heardAt: Date;
  inInbox: boolean;
  inboxAt: Date | null;
  status: MentionStatus;
  assignee: { id: string; name: string } | null;
  assignedAt: Date | null;
  intent: string | null;
  mood: Mood | null;
  moodBy: "ai" | "person" | null;
  moodAi: string | null;
  moodAbout: string | null;
  moodSetBy: string | null;
  moodAt: Date | null;
  doneBy: string | null;
  doneAt: Date | null;
  firstAnswerAt: Date | null;
  manualAnswer: { by: string | null; userId: string | null; at: Date; url: string } | null;
  fennec: MentionFennec[];
  support: MentionSupport | null;
  idea: { by: string | null; at: Date; note: string | null; usedAt: Date | null } | null;
  quote: boolean;
  /** Never Reddit's; a provider's when ticked. */
  toStudio: boolean;
  /** It may go to the studio, and its source's terms do not keep its words short. */
  quotable: boolean;
  /** Its source's terms keep its words short (LinkedIn's comments, Reddit, a provider that keeps less). */
  termsBound: boolean;
  wordsUntil: Date;
  nameUntil: Date | null;
  deletedAtSource: Date | null;
  alsoOn: string[];
  credit?: { words: string; url: string };
  headlineOnly?: boolean;
  replyWaiting: boolean;
  /** Only an item from a direct Bluesky, Mastodon or LinkedIn account. */
  againable: boolean;
}

export interface InboxNote {
  id: string;
  body: string;
  by: string | null;
  at: Date;
}

export interface InboxReply {
  id: string;
  accountId: string;
  text: string;
  state: ReplyState;
  version: number;
  sentAt: Date | null;
  remoteUrl: string | null;
  failureDetail: string | null;
  askedBy: string | null;
  askedAt: Date | null;
  askNote: string | null;
  sentBackReason: string | null;
  createdBy: string | null;
  createdAt: Date;
}

export interface InboxItemDetail extends InboxItem {
  notes: InboxNote[];
  replies: InboxReply[];
}

const assignee = alias(users, "assignee");
const moodSetter = alias(users, "mood_setter");
const answeredByUser = alias(users, "answered_by_user");
const doneByUser = alias(users, "done_by_user");
const ideaByUser = alias(users, "idea_by_user");

// Only a confirmed send counts. Drafts, held replies and uncertain deliveries still need attention.
const firstAnswerAt = sql<Date | null>`least(${mentions.manualAnswerAt},
  (SELECT min(r.sent_at) FROM replies r WHERE r.mention_id = mentions.id AND r.state = 'sent'))`.mapWith(mentions.manualAnswerAt);

export async function inboxResponseTimes(dbx: DbOrTx) {
  const sent = dbx.select({ id: replies.mentionId, at: sql`min(${replies.sentAt})`.as("first_sent") })
    .from(replies).where(eq(replies.state, "sent")).groupBy(replies.mentionId).as("sent");
  const answered = sql`least(${mentions.manualAnswerAt}, ${sent.at})`;
  const [row] = await dbx.select({
    waiting: sql<number>`count(*) filter (where ${mentions.status} = 'open' and ${answered} is null)::int`,
    averageMs: sql<number | null>`avg(extract(epoch from (${answered} - ${mentions.inboxAt})) * 1000)`.mapWith(Number),
  }).from(mentions).leftJoin(sent, eq(sent.id, mentions.id)).where(eq(mentions.inInbox, true));
  return row!;
}

const select = (dbx: DbOrTx) =>
  dbx
    .select({
      m: mentions,
      assigneeName: assignee.name,
      moodSetBy: moodSetter.name,
      doneBy: doneByUser.name,
      answeredBy: answeredByUser.name,
      firstAnswerAt,
      ideaBy: ideaByUser.name,
      postName: posts.name,
      postText: posts.text,
      postAt: sql<Date | null>`coalesce(${posts.finishedAt}, ${posts.publishAt})`.mapWith(posts.publishAt),
      accountNetwork: socialAccounts.network,
      accountHandle: socialAccounts.handle,
      accountName: socialAccounts.displayName,
      accountRoute: socialAccounts.route,
      sourceLabel: listeningSources.label,
      sourceKeepHours: listeningSources.keepHours,
      sourceToAi: listeningSources.sendsToAi,
      replyWaiting: sql<boolean>`EXISTS (SELECT 1 FROM replies r WHERE r.mention_id = ${mentions.id} AND r.state = 'waiting')`,
    })
    .from(mentions)
    .leftJoin(assignee, eq(assignee.id, mentions.assigneeId))
    .leftJoin(moodSetter, eq(moodSetter.id, mentions.moodSetBy))
    .leftJoin(answeredByUser, eq(answeredByUser.id, mentions.manualAnswerBy))
    .leftJoin(doneByUser, eq(doneByUser.id, mentions.doneBy))
    .leftJoin(ideaByUser, eq(ideaByUser.id, mentions.ideaBy))
    .leftJoin(posts, eq(posts.id, mentions.postId))
    .leftJoin(socialAccounts, eq(socialAccounts.id, mentions.accountId))
    .leftJoin(listeningSources, eq(listeningSources.id, mentions.source));

type Row = Awaited<ReturnType<ReturnType<typeof select>["where"]>>[number];
type ItemNames = Map<string, { name: string; kind: WatchKind }>;

const names = async (dbx: DbOrTx): Promise<ItemNames> =>
  new Map((await dbx.select({ id: watchItems.id, name: watchItems.name, kind: watchItems.kind }).from(watchItems)).map((w) => [w.id, { name: w.name, kind: w.kind }]));

export function sourceLabelOf(source: string, network: string | null, stored?: string | null): string {
  if (source === "own") return SOURCE_WORDS[network ?? ""] ?? "Your accounts";
  if (source.startsWith("provider:")) return stored ?? source.slice("provider:".length);
  return SOURCE_WORDS[source] ?? stored ?? source;
}

export function whoOf(m: { authorName: string | null; authorHandle: string | null; network: string | null; source: string }): string {
  if (m.authorName) return m.authorName;
  if (m.authorHandle) return m.authorHandle.startsWith("@") ? m.authorHandle : `@${m.authorHandle}`;
  return "Someone";
}

export function titleOf(
  m: Pick<Row["m"], "kind" | "source" | "network" | "title" | "authorName" | "authorHandle" | "outlet" | "watchItemIds" | "parent">,
  extra: { postName: string | null; accountName: string | null; sourceLabel: string; itemName: string | null },
): string {
  const who = whoOf(m);
  if (m.kind === "comment") {
    const post = extra.postName ? `your post ${extra.postName}` : "your post";
    return m.network === "linkedin" || m.network === "facebook" || m.network === "instagram" ? `${who} commented on ${post}` : `${who} replied to ${post}`;
  }
  if (m.kind === "message") return `Private message for ${extra.accountName || "your account"}`;
  if (m.kind === "review") return `${who} reviewed ${extra.accountName || "your business"}`;
  if (m.kind === "addressed") return `${who} mentioned ${extra.accountName || "your account"}`;
  if (m.kind === "mention" && m.parent?.url && !m.watchItemIds.length) return "New reply on a followed link";
  const named = extra.itemName ?? "you";
  const definition = sourceOf(m.source);
  if (definition?.coverage === "story") return `${definition.label}: ${m.title ? "a story" : "a comment"} naming ${named}`;
  if (definition?.coverage === "link") return `${m.outlet ?? extra.sourceLabel}: ${m.title ?? `a story naming ${named}`}`;
  if (definition?.coverage === "post") return `${definition.label}: a post naming ${named}`;
  if (m.source.startsWith("provider:")) return `${extra.sourceLabel}: a post by ${who}`;
  return `${who} mentioned ${named}`;
}

function viewOf(r: Row, items: ItemNames, now: Date = new Date(), nameOnly = false): InboxItem {
  // What the keeping rules say has gone is hidden at once, whatever the daily sweep has reached: past words_until the
  // words, a person's title, the name and the handle; past name_until the name.
  const gone = r.m.wordsUntil <= now;
  const nameGone = gone || (!!r.m.nameUntil && r.m.nameUntil <= now);
  const m = {
    ...r.m,
    words: gone ? null : r.m.words,
    // Only a story's headline stays past keeping, decided by the source.
    title: gone && !headlineStays(r.m.source) ? null : r.m.title,
    authorName: nameGone ? null : r.m.authorName,
    authorHandle: gone ? null : r.m.authorHandle,
    authorUrl: gone ? null : r.m.authorUrl,
    parent: gone && r.m.parent ? { remote_id: r.m.parent.remote_id, url: r.m.parent.url } : r.m.parent,
  };
  const matched = new Map<string, string[]>();
  for (const x of m.matched ?? []) matched.set(x.item, [...(matched.get(x.item) ?? []), x.term]);
  const watch = m.watchItemIds
    .map((id) => {
      const w = items.get(id);
      return w ? { id, name: w.name, kind: w.kind, terms: matched.get(id) ?? [] } : null;
    })
    .filter((w): w is InboxWatchItem => !!w);
  const label = sourceLabelOf(m.source, m.network, r.sourceLabel);
  const order: WatchKind[] = ["company", "product", "rival", "topic"];
  const lead = [...watch].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))[0] ?? null;
  return {
    id: m.id,
    source: m.source,
    sourceLabel: label,
    network: m.network,
    kind: m.kind,
    url: m.url,
    title: titleOf(m, { postName: r.postName ?? null, accountName: r.accountName || r.accountHandle || null, sourceLabel: label, itemName: lead?.name ?? null }),
    heading: m.title,
    words: m.words,
    lang: m.lang,
    author: { name: m.authorName, handle: m.authorHandle, url: m.authorUrl, key: m.authorKey, followers: followersOf(r.m, nameOnly, now) },
    outlet: m.outlet,
    account: m.accountId && r.accountNetwork ? { id: m.accountId, network: r.accountNetwork, handle: r.accountHandle ?? "", displayName: r.accountName ?? "" } : null,
    post: m.postId && r.postName !== null ? { id: m.postId, name: r.postName ?? "", text: r.postText ?? "", at: r.postAt ?? null } : null,
    parent: m.parent,
    threadRoot: m.threadRoot,
    watchItems: watch,
    reach: m.reach ? Object.fromEntries(Object.entries(m.reach).filter(([k]) => k !== "followers")) : null,
    publishedAt: m.publishedAt,
    heardAt: m.heardAt,
    inInbox: m.inInbox,
    inboxAt: m.inboxAt,
    status: m.status,
    assignee: m.assigneeId ? { id: m.assigneeId, name: r.assigneeName ?? "Someone" } : null,
    assignedAt: m.assignedAt,
    intent: m.intent,
    mood: m.mood,
    moodBy: m.moodBy,
    moodAi: m.moodAi,
    moodAbout: m.moodAbout,
    moodSetBy: r.moodSetBy ?? null,
    moodAt: m.moodAt,
    doneBy: r.doneBy ?? null,
    doneAt: m.doneAt,
    firstAnswerAt: r.firstAnswerAt,
    manualAnswer: m.manualAnswerAt && m.manualAnswerUrl ? { by: r.answeredBy, userId: m.manualAnswerBy, at: m.manualAnswerAt, url: m.manualAnswerUrl } : null,
    fennec: m.fennec ?? [],
    support: m.support ?? null,
    idea: m.ideaAt ? { by: r.ideaBy ?? null, at: m.ideaAt, note: m.ideaNote, usedAt: m.ideaUsedAt } : null,
    quote: !!m.quoteAt,
    termsBound: termsBound(m, r.sourceKeepHours ?? null),
    toStudio: m.kind !== "message" && mayUseWords(m.source, r.sourceToAi),
    quotable: m.kind !== "message" && mayUseWords(m.source, r.sourceToAi) && !termsBound(m, r.sourceKeepHours ?? null),
    wordsUntil: m.wordsUntil,
    nameUntil: m.nameUntil,
    deletedAtSource: m.deletedAtSource,
    alsoOn: m.alsoOn,
    credit: sourceCredit(m.source, m.alsoOn),
    headlineOnly: !!sourceOf(m.source)?.credit && headlineStays(m.source),
    replyWaiting: !!r.replyWaiting,
    againable: m.source === "own" && canReadAgain(r.accountRoute, m.network),
  };
}

const sourceWhere = (sources: readonly string[]): SQL =>
  or(inArray(mentions.source, [...sources]), arrayOverlaps(mentions.alsoOn, [...sources]), and(eq(mentions.source, "own"), inArray(mentions.network, [...sources])))!;

const moodWhere = (moods: ReadonlyArray<Mood | "not_read">): SQL => {
  const real = moods.filter((m): m is Mood => m !== "not_read");
  const parts: SQL[] = [];
  if (real.length) parts.push(inArray(mentions.mood, real));
  if (moods.includes("not_read")) parts.push(isNull(mentions.mood));
  return parts.length === 1 ? parts[0]! : or(...parts)!;
};

const assignedWhere = (viewer: User, assigned: Assigned): SQL | null =>
  assigned === "anyone" ? null : assigned === "me" ? eq(mentions.assigneeId, viewer.id) : assigned === "nobody" ? isNull(mentions.assigneeId) : eq(mentions.assigneeId, assigned);

export function readFilter(raw: Record<string, unknown>): Refused | InboxFilter {
  const list = (v: unknown): string[] | null | undefined => (v === undefined || v === null || v === "" ? undefined : Array.isArray(v) ? (v.every((x) => typeof x === "string") ? (v as string[]) : null) : typeof v === "string" ? v.split(",").filter(Boolean) : null);
  const status = raw.status === undefined || raw.status === "" ? undefined : raw.status;
  if (status !== undefined && !STATUSES.includes(status as MentionStatus)) return { error: INBOX_REFUSE.status };
  const kinds = list(raw.kinds);
  const sources = list(raw.sources);
  const moods = list(raw.moods);
  if (kinds === null || sources === null || moods === null) return { error: INBOX_REFUSE.shape };
  if (kinds?.some((k) => !["comment", "mention", "addressed", "review", "message"].includes(k))) return { error: INBOX_REFUSE.shape };
  if (moods?.some((m) => m !== "not_read" && !MOODS.includes(m as Mood))) return { error: INBOX_REFUSE.mood };
  const assigned = raw.assigned === undefined || raw.assigned === "" ? undefined : raw.assigned;
  if (assigned !== undefined && typeof assigned !== "string") return { error: INBOX_REFUSE.shape };
  if (raw.after !== undefined && raw.after !== null && raw.after !== "" && (typeof raw.after !== "string" || decodeCursor(raw.after) === "invalid")) return { error: INBOX_REFUSE.cursor };
  return {
    status: status as MentionStatus | undefined,
    assigned: assigned as Assigned | undefined,
    kinds: kinds as MentionKind[] | undefined,
    sources,
    moods: moods as Array<Mood | "not_read"> | undefined,
    watchItemId: typeof raw.watch_item_id === "string" && raw.watch_item_id ? raw.watch_item_id : undefined,
    after: typeof raw.after === "string" && raw.after ? raw.after : null,
    limit: typeof raw.limit === "number" ? raw.limit : undefined,
  };
}

function whereOf(viewer: User, f: InboxFilter, status: MentionStatus): SQL[] {
  const where: SQL[] = [eq(mentions.inInbox, true), eq(mentions.status, status)];
  const who = assignedWhere(viewer, f.assigned ?? "anyone");
  if (who) where.push(who);
  if (f.forViewer) where.push(or(eq(mentions.assigneeId, viewer.id), isNull(mentions.assigneeId))!);
  if (f.kinds?.length) where.push(inArray(mentions.kind, [...f.kinds]));
  if (f.sources?.length) where.push(sourceWhere(f.sources));
  if (f.moods?.length) where.push(moodWhere(f.moods));
  if (f.watchItemId) where.push(sql`${f.watchItemId} = ANY(${mentions.watchItemIds})`);
  return where;
}

export async function countInbox(dbx: DbOrTx, viewer: User, f: InboxFilter = {}): Promise<number> {
  const [row] = await dbx.select({ n: sql<number>`count(*)::int` }).from(mentions).where(and(...whereOf(viewer, f, f.status ?? "open")));
  return Number(row?.n ?? 0);
}

export async function listInbox(dbx: DbOrTx, viewer: User, f: InboxFilter = {}): Promise<{ rows: InboxItem[]; next: string | null }> {
  const status = f.status ?? "open";
  const limit = clampLimit(f.limit, { fallback: 50, max: 200 });
  const where = whereOf(viewer, f, status);
  const open = status === "open";
  const key = open ? mentions.inboxAt : sql`coalesce(${mentions.doneAt}, ${mentions.inboxAt})`;
  const at = f.after ? decodeCursor(f.after) : null;
  if (at && at !== "invalid" && at.k) {
    const k = new Date(at.k);
    where.push(open ? or(gt(mentions.inboxAt, k), and(eq(mentions.inboxAt, k), gt(mentions.id, at.id)))! : sql`(coalesce(${mentions.doneAt}, ${mentions.inboxAt}), ${mentions.id}) < (${k.toISOString()}::timestamptz, ${at.id})`);
  }
  const rows = await select(dbx)
    .where(and(...where))
    .orderBy(...(open ? [asc(key), asc(mentions.id)] : [desc(key), desc(mentions.id)]))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const [items, settings] = await Promise.all([names(dbx), getListeningSettings(dbx)]);
  const last = page.at(-1)?.m;
  const next = rows.length > limit && last ? encodeCursor({ k: (open ? last.inboxAt : (last.doneAt ?? last.inboxAt)) ?? null, id: last.id }) : null;
  return { rows: page.map((r) => viewOf(r, items, new Date(), settings.authorsNameOnly)), next };
}

/** In the inbox or not; null when it does not exist. */
export async function getInboxItem(dbx: DbOrTx, _viewer: User, id: string): Promise<InboxItemDetail | null> {
  const [row] = await select(dbx).where(eq(mentions.id, id)).limit(1);
  if (!row) return null;
  const [items, notes, answers, settings] = await Promise.all([
    names(dbx),
    dbx.select({ id: inboxNotes.id, body: inboxNotes.body, by: users.name, at: inboxNotes.at }).from(inboxNotes).leftJoin(users, eq(users.id, inboxNotes.byId)).where(eq(inboxNotes.mentionId, id)).orderBy(asc(inboxNotes.at), asc(inboxNotes.id)),
    readReplies(dbx, id),
    getListeningSettings(dbx),
  ]);
  return { ...viewOf(row, items, new Date(), settings.authorsNameOnly), notes: notes.map((n) => ({ ...n, by: n.by ?? null })), replies: answers };
}

const askedByUser = alias(users, "asked_by_user");
const createdByUser = alias(users, "created_by_user");

async function readReplies(dbx: DbOrTx, mentionId: string): Promise<InboxReply[]> {
  const rows = await dbx
    .select({ r: replies, askedBy: askedByUser.name, createdBy: createdByUser.name })
    .from(replies)
    .leftJoin(askedByUser, eq(askedByUser.id, replies.askedBy))
    .leftJoin(createdByUser, eq(createdByUser.id, replies.createdBy))
    .where(eq(replies.mentionId, mentionId))
    .orderBy(asc(replies.createdAt), asc(replies.id));
  return rows.map(({ r, askedBy, createdBy }) => ({
    id: r.id,
    accountId: r.accountId,
    text: r.text,
    state: r.state,
    version: r.version,
    sentAt: r.sentAt,
    remoteUrl: r.remoteUrl,
    failureDetail: r.failureDetail,
    askedBy: askedBy ?? null,
    askedAt: r.askedAt,
    askNote: r.askNote,
    sentBackReason: r.sentBackReason,
    createdBy: createdBy ?? null,
    createdAt: r.createdAt,
  }));
}

const forViewer = (viewer: Pick<User, "id">) => or(eq(mentions.assigneeId, viewer.id), isNull(mentions.assigneeId))!;

export async function openForViewer(dbx: DbOrTx, viewer: Pick<User, "id">): Promise<number> {
  const [row] = await dbx
    .select({ n: sql<number>`count(*)::int` })
    .from(mentions)
    .where(and(eq(mentions.inInbox, true), eq(mentions.status, "open"), forViewer(viewer)));
  return Number(row?.n ?? 0);
}

/** `forYou` is the number Home and the rail show; `others` is said apart so the Open list's length is the sum. */
export async function inboxCounts(dbx: DbOrTx, viewer: Pick<User, "id">): Promise<{ open: number; forYou: number; others: number; mine: number; unhappy: number; unhappyForYou: number; done: number; dismissed: number }> {
  const mineOrNobody = forViewer(viewer);
  const [row] = await dbx
    .select({
      open: sql<number>`count(*) FILTER (WHERE ${mentions.status} = 'open')::int`,
      forYou: sql<number>`count(*) FILTER (WHERE ${mentions.status} = 'open' AND ${mineOrNobody})::int`,
      mine: sql<number>`count(*) FILTER (WHERE ${mentions.status} = 'open' AND ${mentions.assigneeId} = ${viewer.id})::int`,
      unhappy: sql<number>`count(*) FILTER (WHERE ${mentions.status} = 'open' AND ${mentions.mood} = 'negative')::int`,
      unhappyForYou: sql<number>`count(*) FILTER (WHERE ${mentions.status} = 'open' AND ${mentions.mood} = 'negative' AND ${mineOrNobody})::int`,
      done: sql<number>`count(*) FILTER (WHERE ${mentions.status} = 'done')::int`,
      dismissed: sql<number>`count(*) FILTER (WHERE ${mentions.status} = 'dismissed')::int`,
    })
    .from(mentions)
    .where(eq(mentions.inInbox, true));
  const n = (v: number | undefined) => Number(v ?? 0);
  const open = n(row?.open);
  const forYou = n(row?.forYou);
  return { open, forYou, others: open - forYou, mine: n(row?.mine), unhappy: n(row?.unhappy), unhappyForYou: n(row?.unhappyForYou), done: n(row?.done), dismissed: n(row?.dismissed) };
}

export async function lockInboxItem(dbx: DbOrTx, id: string) {
  const [row] = await dbx.select().from(mentions).where(eq(mentions.id, id)).for("update").limit(1);
  return row ?? null;
}

const actor = (by: User) => ({ type: "user" as const, id: by.id });

/** The person given it hears in the bell, unless they gave it to themselves. */
export async function assignItem(db: Db, by: User, id: string, to: string | null): Promise<Refused | { assignee: { id: string; name: string } | null; changed: boolean }> {
  const target = to === "me" ? by.id : to;
  return db.transaction(async (tx) => {
    const row = await lockInboxItem(tx, id);
    if (!row) return { error: INBOX_REFUSE.notFound };
    let person: { id: string; name: string } | null = null;
    if (target) {
      const [u] = await tx.select({ id: users.id, name: users.name }).from(users).where(eq(users.id, target)).limit(1);
      if (!u) return { error: INBOX_REFUSE.assignee };
      person = u;
    }
    if ((row.assigneeId ?? null) === (person?.id ?? null)) return { assignee: person, changed: false };
    await tx
      .update(mentions)
      .set({ assigneeId: person?.id ?? null, assignedBy: person ? by.id : null, assignedAt: person ? new Date() : null })
      .where(eq(mentions.id, id));
    await writeAudit(tx, { actor: actor(by), action: "inbox.assigned", targetType: "mention", targetId: id, meta: { self: person?.id === by.id, nobody: !person } });
    if (person && person.id !== by.id) {
      const what = row.kind === "message" ? "a private message" : row.kind === "review" ? "a review" : row.kind === "comment" ? "a comment" : row.kind === "addressed" ? "a mention of your account" : "a mention";
      const where = sourceLabelOf(row.source, row.network);
      // Never for a source whose own terms set a keeping rule, nor past keeping. Forget and the sweeps take it out again.
      const [src] = await tx.select({ keepHours: listeningSources.keepHours }).from(listeningSources).where(eq(listeningSources.id, row.source)).limit(1);
      const now = new Date();
      // An alert rule set to leave out what people wrote leaves it out of this notice too.
      const [leave] = await tx.select({ id: alertRules.id }).from(alertRules).where(eq(alertRules.leaveOutWho, true)).limit(1);
      const bound = !!leave || termsBound(row, src?.keepHours ?? null) || row.wordsUntil.getTime() <= now.getTime();
      const named = !row.nameUntil || row.nameUntil.getTime() > now.getTime();
      const said = bound ? null : saidOf(row, named);
      await tellPerson(tx, person.id, { topic: "heard", tone: "accent", title: `${by.name} gave you ${what} on ${where}${said ? `: ${said}` : ""}.`, href: `/inbox/${id}`, groupKey: `inbox-given:${id}` });
    }
    return { assignee: person, changed: true };
  });
}

/** Screen only. Keep proof separate from provider replies and from the reversible Done state. */
export async function recordManualAnswer(db: Db, by: User, id: string, raw: unknown): Promise<Refused | { recorded: true }> {
  const link = typeof raw === "string" ? raw.trim() : "";
  const url = link.length <= 4096 && publicLink(link);
  if (!url) return { error: "Enter a public HTTPS link to your reply without credentials." };
  return db.transaction(async (tx) => {
    const row = await lockInboxItem(tx, id);
    if (!row?.inInbox) return { error: INBOX_REFUSE.notFound };
    if (by.kind !== "person" || !(await mayRelease(tx, by))) return { error: "Only a person who may answer can record a reply." };
    if (row.manualAnswerAt || row.status !== "open") return { error: "This item is already answered or closed." };
    const [existing] = await tx.select({ id: replies.id }).from(replies)
      .where(and(eq(replies.mentionId, id), inArray(replies.state, ["waiting", "queued", "sending", "unknown", "sent"]))).limit(1);
    if (existing) return { error: "A reply is already waiting, on its way or sent. Check it before recording another." };
    const now = new Date();
    await tx.update(mentions).set({
      manualAnswerBy: by.id, manualAnswerAt: now, manualAnswerUrl: url.href,
      status: "done", doneBy: by.id, doneAt: now,
    }).where(eq(mentions.id, id));
    await writeAudit(tx, { actor: actor(by), action: "inbox.answered_by_hand", targetType: "mention", targetId: id });
    return { recorded: true };
  });
}

/** Never held: nothing goes out. */
export async function setItemStatus(db: Db, by: User, id: string, status: unknown): Promise<Refused | { status: MentionStatus; changed: boolean }> {
  if (typeof status !== "string" || !STATUSES.includes(status as MentionStatus)) return { error: INBOX_REFUSE.status };
  const next = status as MentionStatus;
  return db.transaction(async (tx) => {
    const row = await lockInboxItem(tx, id);
    if (!row) return { error: INBOX_REFUSE.notFound };
    if (row.status === next) return { status: next, changed: false };
    const closing = next !== "open";
    await tx
      .update(mentions)
      .set({ status: next, doneBy: closing ? by.id : null, doneAt: closing ? new Date() : null })
      .where(eq(mentions.id, id));
    await writeAudit(tx, { actor: actor(by), action: "inbox.status", targetType: "mention", targetId: id, meta: { status: next } });
    return { status: next, changed: true };
  });
}

/** It waits from now, open, whatever it was before. */
export async function moveToInbox(db: Db, by: User, id: string, now: Date = new Date()): Promise<Refused | { changed: boolean }> {
  return db.transaction(async (tx) => {
    const row = await lockInboxItem(tx, id);
    if (!row) return { error: INBOX_REFUSE.notFound };
    if (row.inInbox && row.status === "open") return { changed: false };
    await tx.update(mentions).set({ inInbox: true, inboxAt: row.inInbox && row.inboxAt ? row.inboxAt : now, status: "open", doneBy: null, doneAt: null }).where(eq(mentions.id, id));
    await writeAudit(tx, { actor: actor(by), action: "inbox.moved_in", targetType: "mention", targetId: id });
    return { changed: true };
  });
}

/** Inside the company only, never sent. A note writes no activity entry. */
export async function addInboxNote(db: Db, by: User, id: string, body: unknown): Promise<Refused | InboxNote> {
  const text = typeof body === "string" ? body.trim() : "";
  if (!text) return { error: INBOX_REFUSE.noteEmpty };
  if (text.length > NOTE_MAX) return { error: INBOX_REFUSE.noteLong };
  const [row] = await db.select({ id: mentions.id }).from(mentions).where(eq(mentions.id, id)).limit(1);
  if (!row) return { error: INBOX_REFUSE.notFound };
  const [note] = await db.insert(inboxNotes).values({ id: newId("inn"), mentionId: id, body: text, byId: by.id }).returning();
  return { id: note!.id, body: note!.body, by: by.name, at: note!.at };
}

/**
 * It replaces the AI's in every count. A negative mood puts the mention in the inbox when one of its watch items
 * sends only unhappy ones there.
 */
export async function setMentionMood(db: Db, by: User, id: string, mood: unknown, about?: unknown, now: Date = new Date()): Promise<Refused | { mood: Mood; movedIn: boolean; changed: boolean }> {
  if (typeof mood !== "string" || !MOODS.includes(mood as Mood)) return { error: INBOX_REFUSE.mood };
  const next = mood as Mood;
  const done = await db.transaction(async (tx) => {
    const row = await lockInboxItem(tx, id);
    if (!row) return { error: INBOX_REFUSE.notFound };
    let aboutId: string | null = null;
    if (next !== "off_topic" && about !== undefined && about !== null && about !== "") {
      if (typeof about !== "string" || !row.watchItemIds.includes(about)) return { error: INBOX_REFUSE.about };
      aboutId = about;
    }
    if (row.mood === next && row.moodBy === "person" && (aboutId === null || row.moodAbout === aboutId)) return { mood: next, movedIn: false, changed: false };
    const isAbout = next === "off_topic" ? null : (aboutId ?? row.moodAbout);
    const unhappyIn = next === "negative" && !row.inInbox && (await sendsUnhappyIn(tx, isAbout ? [isAbout] : row.watchItemIds));
    await tx
      .update(mentions)
      .set({
        mood: next,
        moodBy: "person",
        // The AI's own answer stays beside a person's, so the two can be counted apart.
        moodAi: row.moodAi ?? (row.moodBy === "ai" ? row.mood : null),
        moodAbout: isAbout,
        ...(next === "off_topic" || isAbout !== row.moodAbout ? { intent: null } : {}),
        moodSetBy: by.id,
        moodAt: now,
        ...(unhappyIn ? { inInbox: true, inboxAt: now, status: "open" as const, doneBy: null, doneAt: null } : {}),
      })
      .where(eq(mentions.id, id));
    await writeAudit(tx, { actor: actor(by), action: "inbox.mood_set", targetType: "mention", targetId: id, meta: { mood: next } });
    return { mood: next, movedIn: unhappyIn, changed: true };
  });
  // Its day's moods counted again, however old.
  if (!("error" in done) && done.changed) await rollUpMentions(db, [id]);
  return done;
}

export async function assignable(dbx: DbOrTx): Promise<Array<{ id: string; name: string; agent: boolean }>> {
  const rows = await dbx.select({ id: users.id, name: users.name, kind: users.kind }).from(users).orderBy(asc(users.name));
  return rows.map((u) => ({ id: u.id, name: u.name, agent: u.kind === "agent" }));
}

/** Shown under an empty inbox, so an empty one is never mistaken for a broken one. */
export async function lastReads(dbx: DbOrTx): Promise<Array<{ id: string; label: string; on: boolean; lastReadAt: Date | null }>> {
  const rows = await dbx.select({ id: listeningSources.id, label: listeningSources.label, on: listeningSources.isOn, lastReadAt: listeningSources.lastReadAt }).from(listeningSources).orderBy(asc(listeningSources.id));
  return rows.filter((r) => r.on).map((r) => ({ ...r, label: sourceLabelOf(r.id, null, r.label) }));
}

export async function listening(dbx: DbOrTx): Promise<boolean> {
  const [w] = await dbx.select({ id: watchItems.id }).from(watchItems).where(eq(watchItems.state, "on")).limit(1);
  if (w) return true;
  const [m] = await dbx.select({ id: mentions.id }).from(mentions).limit(1);
  return !!m;
}
