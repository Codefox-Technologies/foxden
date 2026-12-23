import { and, eq, sql } from "drizzle-orm";
import { subjectLine } from "@codefox/shared/email/envelope.ts";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import { HEAD } from "@/lib/brand/head";
import type { Db, Tx } from "@/lib/db/client";
import { campaigns, type SubjectTest, type TestDecision, type Variant } from "@/lib/db/schema";
import { enqueueJob } from "@/lib/jobs/service";
import { BACK_TO_DRAFT, getCampaign, type CampaignRow } from "./campaigns";
import { mayPick, type Via } from "./hold";
import { tellManagers } from "./notify";
import { CAMPAIGN_LIMITS, CAMPAIGN_REFUSE, SEND_HOUR_COPY, testWords } from "./words";
import { changedSince } from "./fingerprint";
import { carrierRefusal } from "@/lib/journeys/carrier-refusal";
import type { TestWhat } from "@/lib/db/schema";
import { ASK_KINDS } from "@/lib/design/conditions";
import { mayCarry, senderOf } from "@/lib/mail/senders";
import { stable } from "./fingerprint";
import { dropVersions, getVersions, otherKeys, readTest, saveVersion } from "./versions";

/**
 * A test's phases only narrow which queued rows a batch may claim; nothing about the send's guarantees changes.
 * `testing` hands over only the test rows; `waiting` starts once every one has gone (or failed); `rest` writes the
 * winner on every waiting row in one statement. Pause and cancel hold in every phase: a wait that ended while it was
 * paused is decided at once on resume.
 */

export const TEST_LIMITS = {
  share: { min: 10, max: 50, default: 20 },
  waitMinutes: { min: 30, max: 7 * 24 * 60, default: 240 },
  /** Fewer people than this on each subject, and the test is refused: two halves that small would say nothing. */
  minGroup: 10,
} as const;

export const TEST_REFUSE = {
  pick: CAMPAIGN_REFUSE.pick,
  notDraft: CAMPAIGN_REFUSE.notDraft,
  same: "The two subjects are the same: change one of them, or remove the test.",
  noSubject: "Write the second subject, or remove the test.",
  tooFew: (each: number) =>
    `Each subject needs a test group of at least ${TEST_LIMITS.minGroup} people, and this audience gives each ${each}. Test on a larger share, choose a larger audience, or remove the second subject.`,
  what: 'what is "subject", "body" (the email itself) or "sender" (who it comes from).',
  versions: "A test has 2 or 3 versions.",
  noSubjectC: "Write version C's subject, or test two versions.",
  sameVersions: (what: TestWhat, x: string, y: string) =>
    `Versions ${x} and ${y} have the same ${what === "subject" ? "subject" : what === "sender" ? "sender" : "email"}: change one of them, or remove the test.`,
  noSender: (key: string) => `Choose who version ${key} comes from, or remove the test.`,
  senderCannotCarry: (key: string, why: string) => `Version ${key}: ${why} Any version may go to everyone, so each sender must be able to carry the whole audience.`,
  asksDiffer: "A survey, a review request or a referral link goes in every version alike, so the test compares the words, not the asks.",
  tooFewVersions: (each: number) =>
    `Each version needs a test group of at least ${TEST_LIMITS.minGroup} people, and this audience gives each ${each}. Test on a larger share, choose a larger audience, or test fewer versions.`,
  alreadyWaiting: "This email already waits for a person: a change sends it back to draft.",
} as const;

/** What a person or a tool gives: a second subject (blank or null removes the test) and how to test it. */
export interface SubjectTestInput {
  subject?: unknown;
  sharePercent?: unknown;
  waitMinutes?: unknown;
  pick?: unknown;
}

const wholeNumber = (raw: unknown): number => (typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw.trim()) : Number.NaN);

export interface CampaignTestInput extends SubjectTestInput {
  what?: unknown;
  versions?: unknown;
  subjectC?: unknown;
  senderIdB?: unknown;
  senderIdC?: unknown;
  remove?: unknown;
}

/** `what` and `versions` are always said. */
export function readCampaignTest(current: SubjectTest | null, input: CampaignTestInput): Refused | SubjectTest | null {
  if (input.remove === true || input.subject === null) return null;
  const base = readTest(current);
  const what = input.what === undefined ? (base?.what ?? "subject") : input.what;
  if (what !== "subject" && what !== "body" && what !== "sender") return { error: TEST_REFUSE.what };
  const versions = input.versions === undefined ? (base?.versions ?? 2) : wholeNumber(input.versions);
  if (versions !== 2 && versions !== 3) return { error: TEST_REFUSE.versions };
  const timing = readSubjectTest(current, { ...input, subject: what === "subject" ? (input.subject ?? current?.subject ?? "") : "version" });
  if (!timing || "error" in timing) return timing;
  const next: SubjectTest = { what, versions, subject: what === "subject" ? timing.subject : "", sharePercent: timing.sharePercent, waitMinutes: timing.waitMinutes, pick: timing.pick };
  if (what === "subject" && versions === 3) {
    const raw = input.subjectC === undefined ? (base?.c?.subject ?? "") : input.subjectC;
    if (typeof raw !== "string" || !raw.trim()) return { error: TEST_REFUSE.noSubjectC };
    const c = subjectLine(raw, 10_000);
    if (c.length > CAMPAIGN_LIMITS.subject) return { error: `Keep the subject under ${CAMPAIGN_LIMITS.subject} characters: inboxes show about 60.` };
    next.c = { subject: c };
  }
  if (what === "sender") {
    const b = input.senderIdB === undefined ? base?.b?.senderId : input.senderIdB;
    if (typeof b !== "string" || !b) return { error: TEST_REFUSE.noSender("B") };
    next.b = { senderId: b };
    if (versions === 3) {
      const c = input.senderIdC === undefined ? base?.c?.senderId : input.senderIdC;
      if (typeof c !== "string" || !c) return { error: TEST_REFUSE.noSender("C") };
      next.c = { senderId: c };
    }
  }
  return next;
}

export function readSubjectTest(current: SubjectTest | null, input: SubjectTestInput): Refused | SubjectTest | null {
  if (input.subject === null || (typeof input.subject === "string" && input.subject.trim() === "")) return null;
  const next: SubjectTest = current
    ? { ...current }
    : { subject: "", sharePercent: TEST_LIMITS.share.default, waitMinutes: TEST_LIMITS.waitMinutes.default, pick: "auto" };
  if (input.subject !== undefined) {
    if (typeof input.subject !== "string") return { error: "Give the second subject as words." };
    const subject = subjectLine(input.subject, 10_000);
    if (subject.length > CAMPAIGN_LIMITS.subject) return { error: `Keep the subject under ${CAMPAIGN_LIMITS.subject} characters: inboxes show about 60.` };
    next.subject = subject;
  }
  if (input.sharePercent !== undefined) {
    const n = wholeNumber(input.sharePercent);
    if (!Number.isInteger(n) || n < TEST_LIMITS.share.min || n > TEST_LIMITS.share.max) {
      return { error: `Test on a whole percentage of the audience from ${TEST_LIMITS.share.min} to ${TEST_LIMITS.share.max}.` };
    }
    next.sharePercent = n;
  }
  if (input.waitMinutes !== undefined) {
    const n = wholeNumber(input.waitMinutes);
    if (!Number.isInteger(n) || n < TEST_LIMITS.waitMinutes.min || n > TEST_LIMITS.waitMinutes.max) {
      return { error: "Wait at least 30 minutes and at most 7 days before the rest go." };
    }
    next.waitMinutes = n;
  }
  if (input.pick !== undefined) {
    if (input.pick !== "auto" && input.pick !== "manual") return { error: `pick is "auto" (${HEAD.name} picks by people who clicked) or "manual" (a person who can manage ${HEAD.name} picks).` };
    next.pick = input.pick;
  }
  if (!next.subject) return { error: TEST_REFUSE.noSubject };
  return next;
}

export async function setSubjectTest(db: Db, by: User, id: string, input: SubjectTestInput): Promise<Refused | CampaignRow> {
  const current = await getCampaign(db, id);
  if (!current) return { error: CAMPAIGN_REFUSE.notFound };
  const carrier = await carrierRefusal(db, current);
  if (carrier) return carrier;
  if (current.state !== "draft" && current.state !== "waiting") return { error: TEST_REFUSE.notDraft };
  const next = readSubjectTest(current.subjectTest, input);
  if (next && "error" in next) return next;
  // A test's halves go together, so not beside a send across the hours.
  if (next && current.sendTiming === "person_hour") return { error: SEND_HOUR_COPY.withTest };
  if (JSON.stringify(next) === JSON.stringify(current.subjectTest)) return current;
  // A change to a campaign waiting for a person sends it back to draft.
  const waiting = current.state === "waiting";
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(campaigns)
      .set({ subjectTest: next, updatedBy: by.id, updatedAt: new Date(), ...(waiting ? BACK_TO_DRAFT : {}), ...(by.kind === "agent" ? { preparedByAgent: true } : {}) })
      .where(and(eq(campaigns.id, id), eq(campaigns.state, current.state)))
      .returning();
    if (!row) return { error: TEST_REFUSE.notDraft };
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: next ? "campaign.subject_test_set" : "campaign.subject_test_removed", targetType: "campaign", targetId: id, meta: next ? { share: next.sharePercent, wait_minutes: next.waitMinutes, pick: next.pick } : {} });
    if (waiting) await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "campaign.back_to_draft", targetType: "campaign", targetId: id, meta: { why: "changed" } });
    return row;
  });
}

export async function setCampaignTest(db: Db, by: User, id: string, input: CampaignTestInput): Promise<Refused | CampaignRow> {
  const current = await getCampaign(db, id);
  if (!current) return { error: CAMPAIGN_REFUSE.notFound };
  const carrier = await carrierRefusal(db, current);
  if (carrier) return carrier;
  if (current.state !== "draft" && current.state !== "waiting") return { error: TEST_REFUSE.notDraft };
  const next = readCampaignTest(current.subjectTest, input);
  if (next && "error" in next) return next;
  if (next && current.sendTiming === "person_hour") return { error: SEND_HOUR_COPY.withTest };
  if (next?.what === "sender") {
    for (const [key, sid] of [["B", next.b?.senderId], ["C", next.c?.senderId]] as const) {
      if (!sid) continue;
      const row = await senderOf(db, sid);
      if (!row) return { error: "No sender has that id: list_senders, or Settings, Sending, names them." };
      if (row.archivedAt) return { error: `Version ${key}: ${row.name} (${row.email}) is archived. Choose a live sender.` };
    }
  }
  const before = readTest(current.subjectTest);
  if (JSON.stringify(next) === JSON.stringify(current.subjectTest)) return current;
  const waiting = current.state === "waiting";
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(campaigns)
      .set({ subjectTest: next, updatedBy: by.id, updatedAt: new Date(), ...(waiting ? BACK_TO_DRAFT : {}), ...(by.kind === "agent" ? { preparedByAgent: true } : {}) })
      .where(and(eq(campaigns.id, id), eq(campaigns.state, current.state)))
      .returning();
    if (!row) return { error: TEST_REFUSE.notDraft };
    // B (and C) start as copies of A, ids and all, so a link in both is one tracked link.
    if (next?.what === "body") {
      const have = await getVersions(tx, id);
      for (const key of otherKeys(readTest(next)!)) if (!have[key]) await saveVersion(tx, by, id, key, current.document);
      if (next.versions === 2 && have.c) await dropVersions(tx, id, ["c"]);
    } else if (before?.what === "body") await dropVersions(tx, id);
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: next ? "campaign.test_set" : "campaign.test_removed", targetType: "campaign", targetId: id, meta: next ? { what: next.what ?? "subject", versions: next.versions ?? 2, share: next.sharePercent, wait_minutes: next.waitMinutes, pick: next.pick } : {} });
    if (waiting) await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "campaign.back_to_draft", targetType: "campaign", targetId: id, meta: { why: "changed" } });
    return row;
  });
}

/** What "Before it goes" says about a draft's test, given how many will receive it: the sentence that blocks, or null. */
export function testBlocking(campaign: Pick<CampaignRow, "subject" | "subjectTest">, receive: number): string | null {
  const t = readTest(campaign.subjectTest);
  if (!t) return null;
  if (t.what === "subject") {
    if (!t.subject.trim()) return TEST_REFUSE.noSubject;
    const subjects: Array<[string, string]> = [["A", campaign.subject], ["B", t.subject], ...(t.versions === 3 ? [["C", t.c?.subject ?? ""] as [string, string]] : [])];
    if (t.versions === 3 && !subjects[2]![1].trim()) return TEST_REFUSE.noSubjectC;
    for (let i = 0; i < subjects.length; i++) {
      for (let j = i + 1; j < subjects.length; j++) {
        if (subjects[i]![1].trim().toLowerCase() === subjects[j]![1].trim().toLowerCase()) return t.what === "subject" && !campaign.subjectTest?.what ? TEST_REFUSE.same : TEST_REFUSE.sameVersions("subject", subjects[i]![0], subjects[j]![0]);
      }
    }
  }
  const sizes = testSizes(receive, t.sharePercent, t.versions);
  const each = t.versions === 3 ? sizes.c : sizes.b;
  if (each < TEST_LIMITS.minGroup) return campaign.subjectTest?.what ? TEST_REFUSE.tooFewVersions(each) : TEST_REFUSE.tooFew(each);
  return null;
}

/** Any version may win, so each one's sender must be able to carry the whole audience. */
export async function testVersionBlocking(dbx: Db | Tx, campaign: Pick<CampaignRow, "id" | "subjectTest" | "document" | "senderId">, receive: number): Promise<string[]> {
  const t = readTest(campaign.subjectTest);
  if (!t || t.what === "subject") return [];
  const out: string[] = [];
  const keys = ["A", ...otherKeys(t).map((k) => k.toUpperCase())];
  if (t.what === "body") {
    const docs = await getVersions(dbx, campaign.id);
    const all = [campaign.document, ...otherKeys(t).map((k) => docs[k] ?? campaign.document)];
    const asks = all.map((d) => stable(d.blocks.filter((b) => ASK_KINDS.has(b.type)).map((b) => ({ ...b, id: undefined }))));
    if (asks.some((a) => a !== asks[0])) out.push(TEST_REFUSE.asksDiffer);
    const bodies = all.map((d) => stable({ blocks: d.blocks, settings: d.settings }));
    for (let i = 0; i < bodies.length; i++) for (let j = i + 1; j < bodies.length; j++) if (bodies[i] === bodies[j]) out.push(TEST_REFUSE.sameVersions("body", keys[i]!, keys[j]!));
  } else {
    const ids = [campaign.senderId, t.b?.senderId ?? null, ...(t.versions === 3 ? [t.c?.senderId ?? null] : [])];
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) if (ids[i] && ids[i] === ids[j]) out.push(TEST_REFUSE.sameVersions("sender", keys[i]!, keys[j]!));
    for (const [i, id] of ids.entries()) {
      if (i === 0) continue;
      if (!id) {
        out.push(TEST_REFUSE.noSender(keys[i]!));
        continue;
      }
      const why = mayCarry(await senderOf(dbx, id), receive);
      if (why) out.push(TEST_REFUSE.senderCannotCarry(keys[i]!, why));
    }
  }
  return [...new Set(out)];
}

export function testSizes(queued: number, sharePercent: number, versions: 2 | 3 = 2): { a: number; b: number; c: number } {
  const tested = Math.round((queued * sharePercent) / 100);
  const each = Math.floor(tested / versions);
  return { a: tested - each * (versions - 1), b: each, c: versions === 3 ? each : 0 };
}

/**
 * In the fan-out's last transaction: by a hash of the contact and the campaign, the same whenever it runs. With fewer
 * than two to test, nobody is tested and everyone gets subject A.
 */
export async function splitForTest(tx: Tx, campaignId: string, raw: SubjectTest): Promise<void> {
  const test = readTest(raw)!;
  const [row] = (await tx.execute(sql`SELECT count(*)::int AS n FROM campaign_recipients WHERE campaign_id = ${campaignId} AND state = 'queued'`)) as unknown as Array<{ n: number }>;
  const sizes = testSizes(row?.n ?? 0, test.sharePercent, test.versions);
  if (sizes.b < 1 || (test.versions === 3 && sizes.c < 1)) {
    await tx.execute(sql`UPDATE campaign_recipients SET variant = 'a' WHERE campaign_id = ${campaignId} AND state = 'queued'`);
    await tx.update(campaigns).set({ testPhase: "rest", testWinner: "a", testDecidedAt: new Date() }).where(eq(campaigns.id, campaignId));
    return;
  }
  await tx.execute(sql`
    WITH q AS (
      SELECT contact_id, row_number() OVER (ORDER BY md5(contact_id || ${campaignId}), contact_id) AS rn
      FROM campaign_recipients WHERE campaign_id = ${campaignId} AND state = 'queued')
    UPDATE campaign_recipients r SET in_test = true, variant = CASE WHEN q.rn <= ${sizes.a} THEN 'a' WHEN q.rn <= ${sizes.a + sizes.b} THEN 'b' ELSE 'c' END
    FROM q WHERE r.campaign_id = ${campaignId} AND r.contact_id = q.contact_id AND q.rn <= ${sizes.a + sizes.b + sizes.c}`);
  await tx.update(campaigns).set({ testPhase: "testing" }).where(eq(campaigns.id, campaignId));
}

export async function testRowsLeft(dbx: Db | Tx, campaignId: string): Promise<number> {
  const [row] = (await dbx.execute(sql`
    SELECT count(*)::int AS n FROM campaign_recipients WHERE campaign_id = ${campaignId} AND in_test AND state IN ('queued', 'sending')`)) as unknown as Array<{ n: number }>;
  return row?.n ?? 0;
}

export async function testSent(db: Db, c: CampaignRow, now: Date): Promise<void> {
  const test = c.frozen?.subjectTest;
  if (!test) return;
  await db.transaction(async (tx) => {
    const decideAt = new Date(now.getTime() + test.waitMinutes * 60_000);
    const [row] = await tx
      .update(campaigns)
      .set({ testPhase: "waiting", testDecideAt: decideAt, updatedAt: now })
      .where(and(eq(campaigns.id, c.id), eq(campaigns.state, "sending"), eq(campaigns.testPhase, "testing")))
      .returning();
    if (!row) return;
    await writeAudit(tx, { actor: { type: "system" }, action: test.what ? "campaign.test_groups_sent" : "campaign.subject_test_sent", targetType: "campaign", targetId: c.id, meta: { pick: test.pick } });
    if (test.pick === "auto") {
      await enqueueJob(tx, "campaign.send_batch", { campaignId: c.id, chain: row.sendChain }, { runAt: decideAt, idempotencyKey: `campaign.send:${c.id}:${row.sendChain}:decide` });
    } else {
      await tellManagers(tx, row, "campaign.test_ready");
    }
  });
}

/**
 * A tie, or no clicks at all, is subject A. A person is someone with a click after the first minute (`clicks >
 * auto_clicks`): a mail scanner in front of half of one group must not choose the subject.
 */
export async function betterVersion(dbx: Db | Tx, campaignId: string, versions: 2 | 3 = 2): Promise<{ winner: Variant; decision: Exclude<TestDecision, "person">; a: number; b: number; c: number }> {
  // A reader who was sent a translation got its words, not the version they were counted in: left out of the tallies.
  const [row] = (await dbx.execute(sql`
    SELECT count(*) FILTER (WHERE variant = 'a' AND clicks > auto_clicks)::int AS a, count(*) FILTER (WHERE variant = 'b' AND clicks > auto_clicks)::int AS b,
      count(*) FILTER (WHERE variant = 'c' AND clicks > auto_clicks)::int AS c
    FROM campaign_recipients WHERE campaign_id = ${campaignId} AND in_test AND language IS NULL`)) as unknown as Array<{ a: number; b: number; c: number }>;
  const counts = { a: row?.a ?? 0, b: row?.b ?? 0, c: versions === 3 ? (row?.c ?? 0) : 0 };
  const keys: Variant[] = versions === 3 ? ["a", "b", "c"] : ["a", "b"];
  const most = Math.max(...keys.map((k) => counts[k]));
  if (most === 0) return { winner: "a", decision: "no_clicks", ...counts };
  // A tie among the leaders goes to the earliest letter among them.
  const leaders = keys.filter((k) => counts[k] === most);
  return { winner: leaders[0]!, decision: leaders.length > 1 ? "tie" : "clicks", ...counts };
}

async function choose(tx: Tx, c: CampaignRow, winner: Variant, decision: TestDecision, by: User | null, now: Date): Promise<CampaignRow> {
  const [row] = await tx
    .update(campaigns)
    .set({ testPhase: "rest", testWinner: winner, testDecision: decision, testDecidedAt: now, testDecidedBy: by?.id ?? null, updatedAt: now })
    .where(eq(campaigns.id, c.id))
    .returning();
  await tx.execute(sql`UPDATE campaign_recipients SET variant = ${winner} WHERE campaign_id = ${c.id} AND NOT in_test AND state = 'queued' AND variant IS NULL`);
  await writeAudit(tx, { actor: by ? { type: "user", id: by.id } : { type: "system" }, action: c.frozen?.subjectTest?.what ? "campaign.test_decided" : "campaign.subject_test_decided", targetType: "campaign", targetId: c.id, meta: { winner, decision } });
  return row!;
}

/**
 * Null when it is not a sending campaign whose wait has ended (paused, cancelled, picked already by a person, or "Let
 * me choose").
 */
export async function decideTest(db: Db, id: string, now: Date): Promise<CampaignRow | null> {
  return db.transaction(async (tx) => {
    const [c] = await tx.select().from(campaigns).where(and(eq(campaigns.id, id), eq(campaigns.state, "sending"), eq(campaigns.testPhase, "waiting"))).for("update").limit(1);
    if (!c || c.frozen?.subjectTest?.pick !== "auto" || !c.testDecideAt || c.testDecideAt.getTime() > now.getTime()) return null;
    const { winner, decision } = await betterVersion(tx, id, readTest(c.frozen.subjectTest)!.versions);
    return choose(tx, c, winner, decision, null, now);
  });
}

/** A paused one goes on when it is resumed. */
export async function pickWinner(db: Db, by: User, id: string, raw: unknown, via: Via, now: Date = new Date(), fingerprint?: unknown): Promise<Refused | CampaignRow> {
  const refusal = await mayPick(db, by, via);
  if (refusal) return { error: refusal };
  const campaign = await getCampaign(db, id);
  if (!campaign) return { error: CAMPAIGN_REFUSE.notFound };
  const three = readTest(campaign.frozen?.subjectTest)?.versions === 3;
  if (raw !== "a" && raw !== "b" && !(three && raw === "c")) return { error: three ? 'Pick "a", "b" or "c": the version that goes to everyone else.' : 'Pick "a" (the email\'s own subject) or "b" (the second).' };
  const carrier = await carrierRefusal(db, campaign);
  if (carrier) return carrier;
  if (!campaign.frozen?.subjectTest) return { error: "This email is not testing two subjects." };
  if (campaign.testPhase === "rest") return { error: "The rest of the audience already has its subject." };
  if (campaign.testPhase !== "waiting") return { error: "The test is still going out: pick once both subjects have reached their test groups." };
  if (campaign.state !== "sending" && campaign.state !== "paused") return { error: "This email is not sending, so there is nobody left to send it to." };
  return db.transaction(async (tx) => {
    const [c] = await tx.select().from(campaigns).where(and(eq(campaigns.id, id), eq(campaigns.testPhase, "waiting"))).for("update").limit(1);
    if (!c || (c.state !== "sending" && c.state !== "paused")) return { error: "It changed a moment ago. Look at it again." };
    // What the person looked at, taken again under the lock.
    const changed = await changedSince(tx, c, fingerprint);
    if (changed) return { error: changed };
    const chosen = await choose(tx, c, raw, "person", by, now);
    if (chosen.state !== "sending") return chosen;
    // One chain of send jobs: an automatic pick's batch is already queued for the end of the wait, so a new chain
    // number fences it (it finds itself replaced) and the rest go now on this one.
    const [row] = await tx.update(campaigns).set({ sendChain: sql`${campaigns.sendChain} + 1` }).where(eq(campaigns.id, id)).returning();
    await enqueueJob(tx, "campaign.send_batch", { campaignId: id, chain: row!.sendChain }, { idempotencyKey: `campaign.send:${id}:${row!.sendChain}:picked` });
    return row!;
  });
}

/** The one sentence a release says about a campaign's test (`testWords`), for `receive` people; null for no test. */
export function testSentence(test: SubjectTest | null | undefined, receive: number): string | null {
  const t = readTest(test);
  if (!t) return null;
  const sizes = testSizes(receive, t.sharePercent, t.versions);
  return testWords({ ...t, what: test?.what }, { each: sizes.b, rest: Math.max(0, receive - sizes.a - sizes.b - sizes.c) });
}
