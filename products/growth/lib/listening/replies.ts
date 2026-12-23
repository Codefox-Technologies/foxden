import { sourceOf } from "./sources";
import { randomBytes } from "node:crypto";
import { and, asc, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { isUniqueViolation } from "@codefox/shared/http/action.ts";
import { retryDelayMs, type RetryPolicy } from "@codefox/shared/jobs/retry.ts";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { mentions, posts, replies, socialAccounts, users } from "@/lib/db/schema";
import type { ReplyState } from "@/lib/db/schema/listening";
import { newId } from "@/lib/ids";
import { enqueueJob } from "@/lib/jobs/service";
import { tellManagers, tellPerson } from "@/lib/notifications/tell";
import type { Via } from "@/lib/outward/hold";
import { accountRow, markBroken, reasonOf, type AccountRow } from "@/lib/social/accounts";
import { redact, SocialError } from "@/lib/social/errors";
import { withSendDeadline } from "@/lib/social/http";
import { NETWORKS } from "@/lib/social/networks";
import { mintTid } from "@/lib/social/networks/bluesky.server";
import type { Found, NetworkId, Outcome, Published } from "@/lib/social/networks/types";
import { FAILURE_WORDS } from "@/lib/social/publish";
import { utf8Bytes } from "@/lib/social/networks/measure";
import { placeholdersIn } from "@/lib/studio/placeholders";
import { mayAnswer, mayRelease, replyRight } from "./hold";
import { lockInboxItem, sourceLabelOf, whoOf } from "./inbox";
import { answeringNeedsPermission, readerFor } from "./own";
import { canReplyByService } from "./own/service";
import type { ReplyCtx } from "./own/types";
import { replyLimitsFor } from "./reply-limits";
import { REPLY_COPY, REPLY_FAILURE, REPLY_FINDINGS, REPLY_NOTICE, REPLY_REFUSE } from "./reply-words";
import { getListeningSettings } from "./settings";
import { REPLY_SEND_BACK_MAX } from "./reply-limits";

/**
 * Exactly once: the key is minted at release; the job claims the row for two minutes, every write of an outcome
 * fenced on the attempt that claimed it; a send whose answer was lost is asked about (`find`) before anything is sent
 * again. Found is sent, absent is sent again under the same key, "cannot tell" is Not known, for a person to say. At
 * most one answer per item waits or goes at a time (`replies_one_live`). Releasing or sending back is a person's,
 * never a tool's.
 */

const TIMING = { leaseMs: 2 * 60_000, deadlineMs: 90_000, beatMs: 30_000 };
let timing = { ...TIMING };
/** Null puts the real ones back. */
export function setReplyTimingForTests(t: Partial<typeof TIMING> | null): void {
  timing = { ...TIMING, ...(t ?? {}) };
}
export const REPLY_MAX_ATTEMPTS = 5;
const RETRY: RetryPolicy = { baseMs: 60_000, factor: 2, capMs: 30 * 60_000, jitter: 0.1, honourRetryAfter: true };
/** A service may say "still publishing" this long before the answer is not known. */
const PENDING_FOR_MS = 86_400_000;
/** Every network's own limit is far below it. */
export const REPLY_TEXT_MAX = 10_000;

type ReplyRow = typeof replies.$inferSelect;
type MentionRow = typeof mentions.$inferSelect;

export interface ReplyTarget {
  id: string;
  network: NetworkId;
  handle: string;
  displayName: string;
  route: string;
}

export interface ReplyView {
  id: string;
  mentionId: string;
  account: { id: string; network: NetworkId; handle: string; displayName: string } | null;
  text: string;
  version: number;
  state: ReplyState;
  remoteUrl: string | null;
  sentAt: Date | null;
  failure: string | null;
  failureDetail: string | null;
  createdBy: { id: string; name: string } | null;
  preparedByAgent: boolean;
  suggestedByAi: boolean;
  askedBy: { id: string; name: string; agent: boolean } | null;
  askedAt: Date | null;
  askNote: string | null;
  askedVersion: number | null;
  sentBack: { by: string | null; at: Date; reason: string | null } | null;
  released: { by: string | null; at: Date; via: "screen" | "tool" | null } | null;
  createdAt: Date;
  updatedAt: Date;
}

const actor = (by: User) => ({ type: "user" as const, id: by.id });
const labelOf = (network: string) => NETWORKS[network as NetworkId]?.label ?? network;

export async function replyTargets(dbx: DbOrTx, m: Pick<MentionRow, "source" | "alsoOn" | "network" | "kind" | "accountId" | "threadRoot">): Promise<ReplyTarget[]> {
  const live = and(isNull(socialAccounts.ownerId), sql`${socialAccounts.state} <> 'disconnected'`);
  const cols = { id: socialAccounts.id, network: socialAccounts.network, handle: socialAccounts.handle, displayName: socialAccounts.displayName, route: socialAccounts.route };
  if ((m.kind === "comment" || m.kind === "addressed") && m.accountId) {
    const [account] = await dbx.select({ ...cols, config: socialAccounts.config, kind: socialAccounts.kind }).from(socialAccounts).where(and(eq(socialAccounts.id, m.accountId), live));
    if (!account) return [];
    const { config, kind, ...target } = account;
    if (target.route === "service" && !config.practice && !canReplyByService({ ...target, config, kind }, m)) return [];
    return [target];
  }
  const network = sourceOf(m.source)?.replyNetwork;
  if (network && m.network === network) {
    return dbx.select(cols).from(socialAccounts).where(and(eq(socialAccounts.network, network), live)).orderBy(asc(socialAccounts.connectedAt), asc(socialAccounts.id));
  }
  return [];
}

/** Someone who did not write to the company. */
export const answeringStranger = (m: Pick<MentionRow, "kind">): boolean => m.kind === "mention";

export function findingsOf(text: string, account: Pick<AccountRow, "network" | "limits">, m: Pick<MentionRow, "network" | "authorHandle" | "kind"> | null): { used: number; max: number; stops: string[]; advice: string[] } {
  const network = NETWORKS[account.network];
  const { max, maxBytes } = replyLimitsFor(account);
  const used = network.measure(text, account);
  const stops: string[] = [];
  const advice: string[] = [];
  if (!text.trim()) stops.push(REPLY_REFUSE.empty);
  if (used > max) stops.push(REPLY_FINDINGS.overLimit(network.label, max, used));
  if (maxBytes && utf8Bytes(text) > maxBytes) stops.push(REPLY_FINDINGS.overBytes(network.label, maxBytes, utf8Bytes(text)));
  const left = placeholdersIn(text);
  if (left.length) stops.push(REPLY_FINDINGS.placeholders(left));
  // Mastodon tells only the people a status names: an answer that does not name its author reaches them by chance.
  if (account.network === "mastodon" && m?.authorHandle) {
    const acct = m.authorHandle.startsWith("@") ? m.authorHandle : `@${m.authorHandle}`;
    if (!text.toLowerCase().includes(acct.toLowerCase())) advice.push(REPLY_FINDINGS.tellThem(acct));
  }
  if (m && answeringStranger(m)) advice.push(REPLY_COPY.strangerLine);
  return { used, max, stops, advice };
}

const askedBy = alias(users, "reply_asked_by");
const createdBy = alias(users, "reply_created_by");
const sentBackBy = alias(users, "reply_sent_back_by");
const releasedBy = alias(users, "reply_released_by");

function select(dbx: DbOrTx) {
  return dbx
    .select({ r: replies, a: { id: socialAccounts.id, network: socialAccounts.network, handle: socialAccounts.handle, displayName: socialAccounts.displayName }, asked: { name: askedBy.name, kind: askedBy.kind }, created: createdBy.name, back: sentBackBy.name, rel: releasedBy.name })
    .from(replies)
    .leftJoin(socialAccounts, eq(socialAccounts.id, replies.accountId))
    .leftJoin(askedBy, eq(askedBy.id, replies.askedBy))
    .leftJoin(createdBy, eq(createdBy.id, replies.createdBy))
    .leftJoin(sentBackBy, eq(sentBackBy.id, replies.sentBackBy))
    .leftJoin(releasedBy, eq(releasedBy.id, replies.releasedBy));
}
type Selected = Awaited<ReturnType<ReturnType<typeof select>["where"]>>[number];

function viewOf({ r, a, asked, created, back, rel }: Selected): ReplyView {
  return {
    id: r.id,
    mentionId: r.mentionId,
    account: a?.id ? { id: a.id, network: a.network!, handle: a.handle!, displayName: a.displayName ?? "" } : null,
    text: r.text,
    version: r.version,
    state: r.state,
    remoteUrl: r.remoteUrl,
    sentAt: r.sentAt,
    failure: r.failure,
    failureDetail: r.failureDetail,
    createdBy: r.createdBy ? { id: r.createdBy, name: created ?? "Someone" } : null,
    preparedByAgent: r.preparedByAgent,
    suggestedByAi: r.suggestedByAi,
    askedBy: r.askedBy && r.state === "waiting" ? { id: r.askedBy, name: asked?.name ?? "Someone", agent: asked?.kind === "agent" } : null,
    askedAt: r.state === "waiting" ? r.askedAt : null,
    askNote: r.state === "waiting" ? r.askNote : null,
    askedVersion: r.state === "waiting" ? r.askedVersion : null,
    sentBack: r.sentBackAt ? { by: back ?? null, at: r.sentBackAt, reason: r.sentBackReason } : null,
    released: r.releasedAt ? { by: rel ?? null, at: r.releasedAt, via: r.releasedVia } : null,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

export async function getReply(dbx: DbOrTx, id: string): Promise<ReplyView | null> {
  const [row] = await select(dbx).where(eq(replies.id, id)).limit(1);
  return row ? viewOf(row) : null;
}

export async function repliesOf(dbx: DbOrTx, mentionId: string): Promise<ReplyView[]> {
  return (await select(dbx).where(eq(replies.mentionId, mentionId)).orderBy(asc(replies.createdAt), asc(replies.id))).map(viewOf);
}

async function lockReply(dbx: DbOrTx, id: string): Promise<ReplyRow | null> {
  const [row] = await dbx.select().from(replies).where(eq(replies.id, id)).for("update").limit(1);
  return row ?? null;
}
async function mentionOf(dbx: DbOrTx, id: string): Promise<MentionRow | null> {
  const [row] = await dbx.select().from(mentions).where(eq(mentions.id, id)).limit(1);
  return row ?? null;
}

const textOf = (raw: unknown): Refused | string => {
  if (typeof raw !== "string") return { error: REPLY_REFUSE.empty };
  if (raw.length > REPLY_TEXT_MAX) return { error: REPLY_REFUSE.tooLong };
  return raw;
};

function pickAccount(targets: readonly ReplyTarget[], raw: unknown): Refused | ReplyTarget {
  if (raw !== undefined && raw !== null && raw !== "") {
    const t = targets.find((x) => x.id === raw);
    return t ?? { error: REPLY_REFUSE.account };
  }
  if (targets.length === 1) return targets[0]!;
  return { error: REPLY_REFUSE.chooseAccount };
}

/** Never sent, by anyone. A draft may hold more than the network takes: it is checked when it is sent. */
export async function draftReply(db: Db, by: User, itemId: string, input: { text: unknown; accountId?: unknown; suggestedByAi?: boolean }, via: Via): Promise<Refused | ReplyView> {
  const m = await mentionOf(db, itemId);
  if (!m) return { error: REPLY_REFUSE.itemNotFound };
  const targets = await replyTargets(db, m);
  if (!targets.length) return { error: REPLY_REFUSE.nowhere(sourceLabelOf(m.source, m.network)) };
  const account = pickAccount(targets, input.accountId);
  if ("error" in account) return account;
  const text = textOf(input.text);
  if (typeof text !== "string") return text;
  if (!text.trim()) return { error: REPLY_REFUSE.empty };
  const id = newId("rpl");
  const refusal = await db.transaction(async (tx) => {
    const item = await lockInboxItem(tx, itemId);
    if (!item) return { error: REPLY_REFUSE.itemNotFound };
    if (item.manualAnswerAt) return { error: REPLY_REFUSE.answeredByHand };
    await tx.insert(replies).values({ id, mentionId: m.id, accountId: account.id, text, createdBy: by.id, preparedByAgent: by.kind === "agent" || via === "tool", suggestedByAi: input.suggestedByAi === true });
    await writeAudit(tx, { actor: actor(by), action: "reply.drafted", targetType: "reply", targetId: id, meta: { network: account.network } });
  });
  if (refusal) return refusal;
  return (await getReply(db, id))!;
}

/** A change to an ask that waits takes it back to a draft. An answer that went, or is going, is not changed. */
export async function updateReply(db: Db, by: User, replyId: string, input: { text?: unknown; accountId?: unknown }): Promise<Refused | { reply: ReplyView; changed: boolean; said: string | null; version: number }> {
  const done = await db.transaction(async (tx) => {
    const r = await lockReply(tx, replyId);
    if (!r) return { error: REPLY_REFUSE.notFound };
    if (r.state !== "draft" && r.state !== "waiting") return { error: REPLY_REFUSE.notDraft };
    const set: Partial<typeof replies.$inferInsert> = {};
    if (input.text !== undefined) {
      const text = textOf(input.text);
      if (typeof text !== "string") return text;
      if (!text.trim()) return { error: REPLY_REFUSE.empty };
      if (text !== r.text) set.text = text;
    }
    if (input.accountId !== undefined && input.accountId !== r.accountId) {
      const m = await mentionOf(tx, r.mentionId);
      const account = pickAccount(m ? await replyTargets(tx, m) : [], input.accountId);
      if ("error" in account) return account;
      set.accountId = account.id;
    }
    if (!Object.keys(set).length) return { changed: false, said: null, version: r.version };
    const wasWaiting = r.state === "waiting";
    await tx
      .update(replies)
      .set({ ...set, version: r.version + 1, updatedAt: new Date(), ...(wasWaiting ? { state: "draft" as const, askedBy: null, askedAt: null, askNote: null, askedVersion: null } : {}) })
      .where(eq(replies.id, replyId));
    await writeAudit(tx, { actor: actor(by), action: "reply.changed", targetType: "reply", targetId: replyId, meta: { fields: Object.keys(set).join(","), out_of_waiting: wasWaiting } });
    return { changed: true, said: wasWaiting ? "This took it out of waiting: send it again to ask." : null, version: r.version + 1 };
  });
  if ("error" in done) return done;
  return { reply: (await getReply(db, replyId))!, ...done };
}

export async function checkReply(dbx: DbOrTx, viewer: User, replyId: string): Promise<Refused | { reply: ReplyView; used: number; max: number; stops: string[]; advice: string[]; viewer: "send" | "ask"; releasedBy: "anyone" | "managers" }> {
  const reply = await getReply(dbx, replyId);
  if (!reply) return { error: REPLY_REFUSE.notFound };
  const [account, m, settings] = await Promise.all([accountRow(dbx, reply.account?.id ?? ""), mentionOf(dbx, reply.mentionId), getListeningSettings(dbx)]);
  if (!account) return { error: REPLY_REFUSE.gone };
  const found = findingsOf(reply.text, account, m);
  if (m?.manualAnswerAt) found.stops.push(REPLY_REFUSE.answeredByHand);
  if (account.state === "broken") found.stops.push(REPLY_REFUSE.broken(labelOf(account.network)));
  if (account.state === "disconnected") found.stops.push(REPLY_REFUSE.gone);
  return { reply, ...found, viewer: await replyRight(dbx, viewer, account.network, "tool"), releasedBy: settings.answerBy };
}

/** Bluesky's record key is a TID; every other key is a plain random one. */
const keyFor = (network: string, replyId: string) => (network === "bluesky" ? mintTid() : `${replyId}.${randomBytes(8).toString("hex")}`);

/** Inside the caller's transaction. */
async function release(tx: DbOrTx, r: ReplyRow, account: AccountRow, by: User, via: Via, now: Date): Promise<void> {
  await tx
    .update(replies)
    .set({ state: "queued", key: r.key ?? keyFor(account.network, r.id), route: r.route ?? (account.route === "manual" ? null : account.route), releasedBy: by.id, releasedAt: now, releasedVia: via, nextAttemptAt: now, updatedAt: now })
    .where(eq(replies.id, r.id));
  await enqueueJob(tx, "listening.reply", { replyId: r.id }, { idempotencyKey: `listening.reply:${r.id}:release` });
}

async function stopsOf(dbx: DbOrTx, r: ReplyRow, account: AccountRow | null): Promise<string | null> {
  if (!account || account.state === "disconnected") return REPLY_REFUSE.gone;
  if (account.state === "broken") return REPLY_REFUSE.broken(labelOf(account.network));
  // Serializes the move to waiting or queued with recording an outside answer.
  const m = await lockInboxItem(dbx, r.mentionId);
  if (m?.manualAnswerAt) return REPLY_REFUSE.answeredByHand;
  const { stops } = findingsOf(r.text, account, m);
  return stops.length ? stops.join(" ") : null;
}

/**
 * A change since the `version` the asker read is refused, with nothing sent. A second live answer on the item is
 * refused, never doubled.
 */
export async function sendReply(db: Db, by: User, replyId: string, input: { note?: unknown; version?: unknown; via: Via }, now: Date = new Date()): Promise<Refused | { reply: ReplyView; asked: boolean }> {
  let asked = false;
  try {
    const done = await db.transaction(async (tx) => {
      const r = await lockReply(tx, replyId);
      if (!r) return { error: REPLY_REFUSE.notFound };
      if (r.state !== "draft") return { error: REPLY_REFUSE.notDraft };
      if (input.version !== undefined && input.version !== null && Number(input.version) !== r.version) return { error: REPLY_REFUSE.changed };
      const account = await accountRow(tx, r.accountId);
      const stop = await stopsOf(tx, r, account);
      if (stop) return { error: stop };
      const right = await replyRight(tx, by, account!.network, input.via);
      if (right === "ask") {
        const note = typeof input.note === "string" && input.note.trim() ? input.note.trim().slice(0, 1000) : null;
        await tx
          .update(replies)
          .set({ state: "waiting", askedBy: by.id, askedAt: now, askNote: note, askedVersion: r.version, preparedByAgent: r.preparedByAgent || by.kind === "agent", sentBackBy: null, sentBackAt: null, sentBackReason: null, updatedAt: now })
          .where(eq(replies.id, r.id));
        await writeAudit(tx, { actor: actor(by), action: "reply.asked", targetType: "reply", targetId: r.id, meta: { network: account!.network, via: input.via } });
        await tellDeciders(tx, r, account!, by);
        asked = true;
        return {};
      }
      await release(tx, r, account!, by, input.via, now);
      await writeAudit(tx, { actor: actor(by), action: "reply.released", targetType: "reply", targetId: r.id, meta: { network: account!.network, via: input.via, asked: false } });
      return {};
    });
    if ("error" in done) return done as Refused;
  } catch (err) {
    if (isUniqueViolation(err)) return { error: REPLY_REFUSE.oneLive };
    throw err;
  }
  return { reply: (await getReply(db, replyId))!, asked };
}

/** The item's person when it has one who may let it go, else the managers. */
async function tellDeciders(tx: DbOrTx, r: ReplyRow, account: AccountRow, by: User): Promise<void> {
  const settings = await getListeningSettings(tx);
  const m = await mentionOf(tx, r.mentionId);
  const notice = { topic: "asks" as const, tone: "accent" as const, title: REPLY_NOTICE.asks(by.name, labelOf(account.network)), href: `/inbox/${r.mentionId}`, groupKey: `reply-asks:${r.id}` };
  if (settings.answerBy === "anyone" && m?.assigneeId && m.assigneeId !== by.id) {
    const [person] = await tx.select({ kind: users.kind }).from(users).where(eq(users.id, m.assigneeId)).limit(1);
    if (person?.kind === "person") return tellPerson(tx, m.assigneeId, notice);
  }
  await tellManagers(tx, notice);
}

/** Required: a release or a send back that does not say what it saw is refused as a change would be. */
const sameVersion = (seen: unknown, r: Pick<ReplyRow, "version">): boolean => seen !== undefined && seen !== null && seen !== "" && Number(seen) === r.version;

/** A person who may answer as the company, never a tool. `version` is what the person read; a change since is refused. */
export async function releaseReply(db: Db, by: User, replyId: string, input: { version?: unknown }, now: Date = new Date()): Promise<Refused | { reply: ReplyView }> {
  if (by.kind === "agent") return { error: REPLY_REFUSE.agentRelease };
  if (!(await mayRelease(db, by))) return { error: REPLY_REFUSE.mayNotRelease };
  try {
    const done = await db.transaction(async (tx) => {
      const r = await lockReply(tx, replyId);
      if (!r) return { error: REPLY_REFUSE.notFound };
      if (r.state !== "waiting") return { error: REPLY_REFUSE.notWaiting };
      if (!sameVersion(input.version, r)) return { error: REPLY_REFUSE.changed };
      const account = await accountRow(tx, r.accountId);
      const stop = await stopsOf(tx, r, account);
      if (stop) return { error: stop };
      await release(tx, r, account!, by, "screen", now);
      await writeAudit(tx, { actor: actor(by), action: "reply.released", targetType: "reply", targetId: r.id, meta: { network: account!.network, via: "screen", asked: true } });
      if (r.askedBy) await tellPerson(tx, r.askedBy, { topic: "answers", tone: "success", title: REPLY_NOTICE.released(labelOf(account!.network)), href: `/inbox/${r.mentionId}`, groupKey: `reply-answered:${r.id}` }, by.id);
      return {};
    });
    if ("error" in done) return done as Refused;
  } catch (err) {
    if (isUniqueViolation(err)) return { error: REPLY_REFUSE.oneLive };
    throw err;
  }
  return { reply: (await getReply(db, replyId))! };
}

export async function sendBackReply(db: Db, by: User, replyId: string, input: { reason?: unknown; version?: unknown }, now: Date = new Date()): Promise<Refused | { reply: ReplyView }> {
  if (by.kind === "agent") return { error: REPLY_REFUSE.agentRelease };
  if (!(await mayRelease(db, by))) return { error: REPLY_REFUSE.mayNotRelease };
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (!reason) return { error: REPLY_REFUSE.reason };
  // Refused, never cut: the asker reads the reason whole.
  if (reason.length > REPLY_SEND_BACK_MAX) return { error: REPLY_REFUSE.reasonLong };
  const done = await db.transaction(async (tx) => {
    const r = await lockReply(tx, replyId);
    if (!r) return { error: REPLY_REFUSE.notFound };
    if (r.state !== "waiting") return { error: REPLY_REFUSE.notWaiting };
    if (!sameVersion(input.version, r)) return { error: REPLY_REFUSE.changed };
    await tx.update(replies).set({ state: "draft", sentBackBy: by.id, sentBackAt: now, sentBackReason: reason, askedAt: null, askedVersion: null, updatedAt: now }).where(eq(replies.id, r.id));
    await writeAudit(tx, { actor: actor(by), action: "reply.sent_back", targetType: "reply", targetId: r.id });
    const [account] = await tx.select({ network: socialAccounts.network }).from(socialAccounts).where(eq(socialAccounts.id, r.accountId)).limit(1);
    if (r.askedBy) await tellPerson(tx, r.askedBy, { topic: "answers", tone: "warning", title: REPLY_NOTICE.sentBack(labelOf(account?.network ?? "")), body: reason, href: `/inbox/${r.mentionId}`, groupKey: `reply-answered:${r.id}` }, by.id);
    return {};
  });
  if ("error" in done) return done as Refused;
  return { reply: (await getReply(db, replyId))! };
}

/** Never held, open to anyone. */
export async function takeBackReply(db: Db, by: User, replyId: string): Promise<Refused | { reply: ReplyView; changed: boolean }> {
  const done = await db.transaction(async (tx) => {
    const r = await lockReply(tx, replyId);
    if (!r) return { error: REPLY_REFUSE.notFound };
    if (r.state === "draft") return { changed: false };
    if (r.state !== "waiting") return { error: REPLY_REFUSE.notWaiting };
    await tx.update(replies).set({ state: "draft", askedBy: null, askedAt: null, askNote: null, askedVersion: null, updatedAt: new Date() }).where(eq(replies.id, r.id));
    await writeAudit(tx, { actor: actor(by), action: "reply.taken_back", targetType: "reply", targetId: r.id });
    return { changed: true };
  });
  if ("error" in done) return done as Refused;
  return { reply: (await getReply(db, replyId))!, changed: done.changed as boolean };
}

/** Never held. One that waits, went or is going is not deleted. */
export async function deleteReply(db: Db, by: User, replyId: string): Promise<Refused | { deleted: boolean }> {
  return db.transaction(async (tx) => {
    const r = await lockReply(tx, replyId);
    if (!r) return { error: REPLY_REFUSE.notFound };
    if (r.state !== "draft") return { error: REPLY_REFUSE.onlyDrafts };
    await tx.delete(replies).where(eq(replies.id, r.id));
    await writeAudit(tx, { actor: actor(by), action: "reply.deleted", targetType: "reply", targetId: r.id });
    return { deleted: true };
  });
}

/** Kept only when it is a public web address. */
const webAddress = (raw: unknown): string | null => {
  if (typeof raw !== "string") return null;
  try {
    const u = new URL(raw.trim());
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
};

export async function resolveReply(db: Db, by: User, replyId: string, input: { outcome: unknown; url?: unknown }, now: Date = new Date()): Promise<Refused | { reply: ReplyView }> {
  if (input.outcome !== "sent" && input.outcome !== "not_sent") return { error: REPLY_REFUSE.outcome };
  const done = await db.transaction(async (tx) => {
    const r = await lockReply(tx, replyId);
    if (!r) return { error: REPLY_REFUSE.notFound };
    if (r.state !== "unknown") return { error: REPLY_REFUSE.notUnknown };
    if (input.outcome === "sent") {
      await tx.update(replies).set({ state: "sent", sentAt: now, remoteUrl: webAddress(input.url) ?? r.remoteUrl, resolvedBy: by.id, failure: null, failureDetail: null, updatedAt: now }).where(eq(replies.id, r.id));
      await markItemDone(tx, r.mentionId, by.id, now);
    } else {
      await tx.update(replies).set({ state: "failed", failure: "not_there", failureDetail: FAILURE_WORDS.not_there!(""), resolvedBy: by.id, updatedAt: now }).where(eq(replies.id, r.id));
    }
    await writeAudit(tx, { actor: actor(by), action: "reply.resolved", targetType: "reply", targetId: r.id, meta: { outcome: input.outcome as string } });
    return {};
  });
  if ("error" in done) return done as Refused;
  return { reply: (await getReply(db, replyId))! };
}

/** By whoever let it go. */
async function markItemDone(tx: DbOrTx, mentionId: string, byId: string | null, now: Date): Promise<void> {
  await tx.update(mentions).set({ status: "done", doneBy: byId, doneAt: now }).where(and(eq(mentions.id, mentionId), eq(mentions.status, "open")));
}

type Claimed = ReplyRow & { inDoubtNow: boolean };

async function claim(db: Db, replyId: string, now: Date): Promise<Claimed | null> {
  return db.transaction(async (tx) => {
    const [r] = await tx
      .select()
      .from(replies)
      .where(
        and(
          eq(replies.id, replyId),
          or(and(eq(replies.state, "queued"), sql`${replies.nextAttemptAt} <= ${now.toISOString()}::timestamptz`), and(eq(replies.state, "sending"), sql`${replies.leaseUntil} < ${now.toISOString()}::timestamptz`)),
        ),
      )
      .for("update", { skipLocked: true })
      .limit(1);
    if (!r) return null;
    // A row whose lease ran out was sent by a worker that died before it wrote the answer down: in doubt.
    const inDoubtNow = r.state === "sending" || r.stage.inDoubt === true;
    const [row] = await tx
      .update(replies)
      .set({ state: "sending", attempts: sql`${replies.attempts} + 1`, leaseUntil: new Date(now.getTime() + timing.leaseMs), firstAttemptAt: r.firstAttemptAt ?? now, stage: { ...r.stage, inDoubt: inDoubtNow }, updatedAt: now })
      .where(eq(replies.id, r.id))
      .returning();
    return { ...row!, inDoubtNow };
  });
}

/** A worker held up past its claim finds the row taken by the next attempt and writes nothing. */
const mine = (r: ReplyRow) => and(eq(replies.id, r.id), eq(replies.state, "sending"), eq(replies.attempts, r.attempts));

/** As it is in the row now: a send may have saved to it. */
const doubt = (on: boolean) => sql`${replies.stage} || ${JSON.stringify({ inDoubt: on })}::jsonb`;

type Recordable = Outcome | { kind: "unknown"; code: string } | { kind: "skipped"; code: string };

async function record(db: Db, r: Claimed, network: string, outcome: Recordable, now: Date): Promise<Date | null> {
  const label = labelOf(network);
  const tellTrouble = async (tx: DbOrTx, title: string) => {
    const notice = { topic: "trouble" as const, tone: "warning" as const, title, href: `/inbox/${r.mentionId}`, groupKey: `reply-trouble:${r.id}` };
    if (r.releasedBy) await tellPerson(tx, r.releasedBy, notice);
    else await tellManagers(tx, notice);
  };
  if (outcome.kind === "published") {
    await db.transaction(async (tx) => {
      const [row] = await tx.update(replies).set({ state: "sent", remoteId: outcome.remoteId, remoteUrl: outcome.url, sentAt: outcome.at, leaseUntil: null, failure: null, failureDetail: null, stage: doubt(false), updatedAt: now }).where(mine(r)).returning({ id: replies.id });
      if (!row) return;
      await markItemDone(tx, r.mentionId, r.releasedBy ?? r.createdBy, now);
      await writeAudit(tx, { actor: { type: "system" }, action: "reply.sent", targetType: "reply", targetId: r.id, meta: { network } });
      if (r.askedBy && r.askedBy !== r.releasedBy) await tellPerson(tx, r.askedBy, { topic: "answers", tone: "success", title: REPLY_NOTICE.sent(label), href: `/inbox/${r.mentionId}`, groupKey: `reply-answered:${r.id}` });
    });
    return null;
  }
  if (outcome.kind === "pending") {
    if (r.firstAttemptAt && now.getTime() - r.firstAttemptAt.getTime() >= PENDING_FOR_MS) return record(db, r, network, { kind: "unknown", code: "service_pending" }, now);
    await db.update(replies).set({ state: "queued", nextAttemptAt: outcome.retryAfter, leaseUntil: null, attempts: sql`greatest(${replies.attempts} - 1, 0)`, stage: doubt(true), failureDetail: redact(outcome.detail), updatedAt: now }).where(mine(r));
    return outcome.retryAfter;
  }
  if (outcome.kind === "in_doubt") {
    // Sent, the answer lost: the next claim asks the network before anything is sent again.
    await db.update(replies).set({ stage: doubt(true), failureDetail: redact(outcome.detail), updatedAt: now }).where(mine(r));
    return r.leaseUntil ?? new Date(now.getTime() + timing.leaseMs);
  }
  if (outcome.kind === "unknown" || outcome.kind === "skipped") {
    const unknown = outcome.kind === "unknown";
    await db.transaction(async (tx) => {
      const [row] = await tx.update(replies).set({ state: unknown ? "unknown" : "failed", leaseUntil: null, failure: outcome.code, failureDetail: FAILURE_WORDS[outcome.code]?.(label) ?? null, updatedAt: now }).where(mine(r)).returning({ id: replies.id });
      if (!row) return;
      await writeAudit(tx, { actor: { type: "system" }, action: "reply.failed", targetType: "reply", targetId: r.id, meta: { network, kind: outcome.code } });
      await tellTrouble(tx, unknown ? REPLY_NOTICE.notKnown(label) : REPLY_NOTICE.failed(label));
    });
    return null;
  }
  const doubted = r.inDoubtNow || r.stage.inDoubt === true;
  const retry = outcome.kind === "rate_limited" || outcome.kind === "transient";
  if (retry && r.attempts < REPLY_MAX_ATTEMPTS) {
    const after = new Date(Math.max(outcome.retryAfter?.getTime() ?? 0, now.getTime() + retryDelayMs(RETRY, r.attempts)));
    await db.update(replies).set({ state: "queued", nextAttemptAt: after, leaseUntil: null, failureDetail: redact(outcome.detail), updatedAt: now }).where(mine(r));
    return after;
  }
  // The network did not take it, and Growth does not try again by itself. A refusal of a resend says nothing of an
  // earlier send that may have landed: that one is not known.
  const kind = outcome.kind;
  const detail = "detail" in outcome ? outcome.detail : "";
  const account = kind === "auth" || kind === "forbidden" ? await accountRow(db, r.accountId) : null;
  // The account goes on publishing, so it is not marked broken.
  const permission = kind === "forbidden" && account ? await answeringNeedsPermission(db, account) : null;
  if (doubted && kind !== "refused") {
    await record(db, r, network, { kind: "unknown", code: "cannot_tell" }, now);
  } else {
    const words = kind === "not_found" ? REPLY_FAILURE.notFound(label) : permission ?? `${FAILURE_WORDS[kind]?.(label) ?? ""} ${redact(detail)}`.trim();
    await db.transaction(async (tx) => {
      const [row] = await tx.update(replies).set({ state: "failed", leaseUntil: null, failure: kind, failureDetail: words, updatedAt: now }).where(mine(r)).returning({ id: replies.id });
      if (!row) return;
      await writeAudit(tx, { actor: { type: "system" }, action: "reply.failed", targetType: "reply", targetId: r.id, meta: { network, kind } });
      await tellTrouble(tx, REPLY_NOTICE.failed(label));
    });
  }
  // Only a dead grant, or a sign-in that cannot be read, marks the social account broken, as a publish would decide it.
  if (kind === "auth" && account && account.state === "connected") {
    const reason = "unreadable" in outcome && outcome.unreadable ? "unreadable" : reasonOf(new SocialError("auth", detail));
    if (reason) await markBroken(db, account, reason, detail, now);
  }
  return null;
}

/**
 * The claim is checked and renewed first, renewed every beat while the call runs, and the call cut at the send's
 * deadline. Null when the claim was no longer this attempt's: nothing is sent.
 */
async function underClaim<T extends Outcome | Found>(db: Db, r: ReplyRow, call: () => Promise<T>): Promise<T | Outcome | null> {
  const renew = async () => (await db.update(replies).set({ leaseUntil: sql`now() + ${`${timing.leaseMs} milliseconds`}::interval` }).where(mine(r)).returning({ a: replies.attempts })).length > 0;
  if (!(await renew())) return null;
  const beat = timing.beatMs > 0 ? setInterval(() => void renew().catch(() => {}), timing.beatMs) : null;
  const at = Date.now() + timing.deadlineMs;
  let timer: NodeJS.Timeout | undefined;
  try {
    const cut = new Promise<Outcome>((done) => {
      timer = setTimeout(() => done({ kind: "in_doubt", detail: "No answer within the send's time limit." }), timing.deadlineMs);
    });
    return await Promise.race([withSendDeadline(at, call), cut]);
  } finally {
    if (beat) clearInterval(beat);
    clearTimeout(timer);
  }
}

/** One due answer, sent (or asked about) once. */
export async function runReplySend(db: Db, replyId: string, now: Date = new Date()): Promise<void> {
  const r = await claim(db, replyId, now);
  if (!r) return;
  const next = await sendClaimed(db, r, now);
  if (next) await enqueueJob(db, "listening.reply", { replyId }, { runAt: next, idempotencyKey: `listening.reply:${replyId}:${next.toISOString()}` });
}

async function sendClaimed(db: Db, r: Claimed, now: Date): Promise<Date | null> {
  const account = await accountRow(db, r.accountId);
  const network = account?.network ?? "bluesky";
  if (!account || account.state === "disconnected") return record(db, r, network, r.inDoubtNow ? { kind: "unknown", code: "cannot_tell" } : { kind: "skipped", code: "disconnected" }, now);
  // A retry under another route than the first attempt's cannot ask the first route: not known.
  if (r.attempts > 1 && r.route && r.route !== account.route) return record(db, r, network, { kind: "unknown", code: "other_route" }, now);
  const reader = readerFor(account);
  if (!reader) return record(db, r, network, { kind: "refused", detail: "Answers do not go to this network from here." }, now);
  const m = await mentionOf(db, r.mentionId);
  if (!m) return record(db, r, network, { kind: "skipped", code: "disconnected" }, now);
  const ctx: ReplyCtx = {
    replyId: r.id,
    key: r.key ?? keyFor(network, r.id),
    text: r.text,
    mention: { kind: m.kind, source: m.source, alsoOn: m.alsoOn, network: m.network, remoteId: m.remoteId, url: m.url, threadRoot: m.threadRoot, parent: m.parent, authorHandle: m.authorHandle },
    firstAttemptAt: r.firstAttemptAt ?? now,
    stage: r.stage,
    saveStage: async (stage) => {
      await db.update(replies).set({ stage: { ...stage, inDoubt: ctx.stage.inDoubt } }).where(mine(r));
      ctx.stage = stage;
    },
  };
  if (r.inDoubtNow) {
    // Whatever stops the question, nobody can tell: Not known, for a person to say; never a loop of claim, throw and
    // expire.
    const asked = await underClaim(db, r, async (): Promise<Found> => {
      try {
        return await reader.find(db, account, ctx);
      } catch {
        return "cannot_tell";
      }
    });
    if (asked === null) return null;
    if (typeof asked === "object" && "kind" in asked) return record(db, r, network, { kind: "in_doubt", detail: "The network did not say in time whether it has it." }, now);
    if (asked === "cannot_tell") return record(db, r, network, { kind: "unknown", code: "cannot_tell" }, now);
    if (typeof asked === "object") return record(db, r, network, { kind: "published", ...(asked.found as Published) }, now);
    // Proven not there. Sent again below, under the same key.
  } else if (account.state === "broken") {
    return record(db, r, network, { kind: "skipped", code: "broken" }, now);
  }
  const outcome = await underClaim(db, r, () => reader.reply(db, account, { text: r.text }, ctx));
  if (outcome === null) return null;
  return record(db, r, network, outcome as Outcome, now);
}

export async function queueDueReplies(db: DbOrTx, now: Date, minute: string): Promise<number> {
  const due = await db
    .select({ id: replies.id })
    .from(replies)
    .where(or(and(eq(replies.state, "queued"), lte(replies.nextAttemptAt, now)), and(eq(replies.state, "sending"), lte(replies.leaseUntil, now))))
    .limit(100);
  for (const r of due) await enqueueJob(db, "listening.reply", { replyId: r.id }, { idempotencyKey: `listening.reply:${r.id}:tick:${minute}` });
  return due.length;
}

/** Oldest ask first. */
export async function waitingReplies(dbx: DbOrTx): Promise<Array<{ reply: ReplyView; mention: MentionRow; post: string | null }>> {
  const rows = await select(dbx).where(eq(replies.state, "waiting")).orderBy(asc(replies.askedAt), asc(replies.id));
  if (!rows.length) return [];
  const ms = await dbx.select().from(mentions).where(inArray(mentions.id, rows.map((x) => x.r.mentionId)));
  const byId = new Map(ms.map((m) => [m.id, m]));
  const postIds = ms.map((m) => m.postId).filter((x): x is string => !!x);
  const names = postIds.length ? new Map((await dbx.select({ id: posts.id, name: posts.name }).from(posts).where(inArray(posts.id, postIds))).map((p) => [p.id, p.name])) : new Map<string, string>();
  return rows.filter((x) => byId.has(x.r.mentionId)).map((x) => {
    const mention = byId.get(x.r.mentionId)!;
    return { reply: viewOf(x), mention, post: mention.postId ? (names.get(mention.postId) ?? null) : null };
  });
}

/** Past the keeping time (whatever the sweep has done), "Answer to someone on Bluesky". */
export const answerTitle = (m: Pick<MentionRow, "authorName" | "authorHandle" | "network" | "source" | "wordsUntil" | "nameUntil">, network: string, now: Date = new Date()) => {
  const gone = m.wordsUntil.getTime() <= now.getTime();
  const named = !gone && (!m.nameUntil || m.nameUntil.getTime() > now.getTime());
  return `Answer to ${whoOf({ authorName: named ? m.authorName : null, authorHandle: gone ? null : m.authorHandle, network: m.network, source: m.source }).replace(/^Someone$/, "someone")} on ${labelOf(network)}`;
};

export async function screenRight(dbx: DbOrTx, viewer: User): Promise<"send" | "ask"> {
  return mayAnswer(viewer, (await getListeningSettings(dbx)).answerBy) ? "send" : "ask";
}

export interface AnswerData {
  targets: Array<{ id: string; network: NetworkId; handle: string; displayName: string; limits: Record<string, unknown> }>;
  right: "send" | "ask";
  stranger: boolean;
  prefill: Record<string, string>;
  replies: ReplyView[];
  waiting: { reply: ReplyView; blocked: string | null; decide: boolean; where: string } | null;
}

export async function answerData(dbx: DbOrTx, viewer: User, mentionId: string): Promise<AnswerData | null> {
  const m = await mentionOf(dbx, mentionId);
  if (!m) return null;
  const [targets, all, right, decide] = await Promise.all([m.manualAnswerAt ? [] : replyTargets(dbx, m), repliesOf(dbx, mentionId), screenRight(dbx, viewer), mayRelease(dbx, viewer)]);
  const limits = targets.length ? new Map((await dbx.select({ id: socialAccounts.id, limits: socialAccounts.limits }).from(socialAccounts).where(inArray(socialAccounts.id, targets.map((t) => t.id)))).map((a) => [a.id, a.limits])) : new Map();
  const acct = m.authorHandle ? (m.authorHandle.startsWith("@") ? m.authorHandle : `@${m.authorHandle}`) : null;
  const waitingReply = all.find((r) => r.state === "waiting") ?? null;
  let waiting: AnswerData["waiting"] = null;
  if (waitingReply) {
    const [row] = await dbx.select().from(replies).where(eq(replies.id, waitingReply.id)).limit(1);
    const account = await accountRow(dbx, waitingReply.account?.id ?? "");
    const post = m.postId ? ((await dbx.select({ name: posts.name }).from(posts).where(eq(posts.id, m.postId)).limit(1))[0]?.name ?? null) : null;
    waiting = { reply: waitingReply, blocked: row ? await stopsOf(dbx, row, account) : REPLY_REFUSE.notFound, decide, where: REPLY_COPY.whereWords(labelOf(waitingReply.account?.network ?? ""), waitingReply.account?.handle ?? "", post) };
  }
  return {
    targets: targets.map((t) => ({ ...t, limits: (limits.get(t.id) ?? {}) as Record<string, unknown> })),
    right,
    stranger: answeringStranger(m),
    prefill: Object.fromEntries(targets.filter((t) => t.network === "mastodon" && acct).map((t) => [t.id, `${acct} `])),
    replies: all,
    waiting,
  };
}
