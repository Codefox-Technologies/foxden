import { archiveDecision } from "@/lib/emails/archive-choice";
import { freezeConditions } from "@/lib/design/conditions-server";
import { freezeVersions, readTest } from "./versions";
import { and, eq, inArray } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { readRules } from "@/lib/audience/rules/tree";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { campaignLinks, campaigns, segments, topics } from "@/lib/db/schema";
import { designContext } from "@/lib/design/context";
import { checkDocument } from "@/lib/design/document";
import { readBeforeSend } from "@/lib/fennec/gate";
import { enqueueJob } from "@/lib/jobs/service";
import { senderOf } from "@/lib/mail/senders";
import { linksOf } from "@/lib/tracking/links";
import { getTracking } from "@/lib/tracking/setting";
import { freezeAsks } from "@/lib/feedback/asks";
import { BACK_TO_DRAFT, blockedSentence, checkCampaign, getCampaign, type CampaignCheck, type CampaignRow } from "./campaigns";
import type { Frozen } from "./freeze";
import { sendRight, type Via } from "./hold";
import { tellManagers, tellPerson } from "./notify";
import { CAMPAIGN_LIMITS, CAMPAIGN_REFUSE, HOLD_REFUSE, SEND_HOUR_COPY } from "./words";
import type { SendTiming, SendWindowHours } from "@/lib/db/schema/campaigns";
import { changedSince } from "./fingerprint";
import { carrierRefusal } from "@/lib/journeys/carrier-refusal";
import { frozenSpamOfVersions } from "@/lib/delivery/spam/check";
import { FOOTER_DEFAULTS } from "@/lib/design/document";
import { freezeTranslations } from "./translations";
import { readyTranslationsOf, type ReadyTranslations } from "./ready-translations";

/**
 * The one way a campaign leaves its draft, screen and tool alike. Nothing here queues anything for a campaign that is
 * waiting, and neither the scheduled start nor the minute's sweep ever starts one (they read `scheduled` only). A
 * scheduled campaign is checked again and frozen at its time.
 */

const MAX_AHEAD_MS = 366 * 24 * 60 * 60 * 1000;
/** A time closer than this is "now". */
const NOW_WINDOW_MS = 60 * 1000;

export async function freezeOf(
  dbx: DbOrTx,
  campaign: Pick<CampaignRow, "senderId" | "topicId" | "document" | "subject" | "audience" | "segmentId" | "subjectTest"> & {
    id?: string;
    archiveChoice?: "show" | "hide" | null;
    journeyId?: string | null;
    pastCap?: boolean;
    sendTiming?: SendTiming;
    sendWindowHours?: SendWindowHours;
    /** Frozen in place of the rows as they stand, for a send that goes later. */
    releasedTranslations?: ReadyTranslations | null;
  },
  now: Date,
): Promise<Refused | Frozen> {
  // A test's halves must meet, so the spread across the hours is not offered with a test.
  if (campaign.sendTiming === "person_hour" && campaign.subjectTest) return { error: SEND_HOUR_COPY.withTest };
  const sender = campaign.senderId ? await senderOf(dbx, campaign.senderId) : null;
  if (!sender) return { error: "Choose who it comes from: a sender on Settings, Sending." };
  const [topic] = campaign.topicId ? await dbx.select().from(topics).where(eq(topics.id, campaign.topicId)).limit(1) : [];
  if (!topic) return { error: "Choose a topic." };
  const ctx = await designContext(dbx);
  const { document } = checkDocument(campaign.document, { attributeKeys: new Set(ctx.attributeKeys) });
  if (!document) return { error: "The design cannot be read: open it in the editor and save it again." };
  let audience: Frozen["audience"];
  if (campaign.audience === "segment") {
    const [segment] = campaign.segmentId ? await dbx.select().from(segments).where(eq(segments.id, campaign.segmentId)).limit(1) : [];
    if (!segment) return { error: "Choose a segment, or send to everyone on the topic." };
    const rules = segment.kind === "dynamic" ? readRules(segment.rules) : null;
    if (rules && "error" in rules) return { error: `${segment.name}'s rules cannot be read: open the segment and save it again.` };
    audience = { kind: "segment", id: segment.id, name: segment.name, segmentKind: segment.kind, rules: rules ? rules.rules : null };
  } else {
    audience = { kind: "topic", rule: topic.audienceRule };
  }
  const languages = await freezeTranslations(dbx, campaign.releasedTranslations ?? (campaign.id ? await readyTranslationsOf(dbx, campaign.id) : {}), now);
  // In every language that rides: an ask only a translation names is frozen too.
  const asks = await freezeAsks(dbx, { blocks: [...document.blocks, ...Object.values(languages.translations).flatMap((t) => t.document.blocks)] });
  if (asks && "error" in asks) return asks;
  // The fan-out decides who sees what by these, as they are now.
  const frozenDocument = await freezeConditions(dbx, document, now);
  const frozenSender = { id: sender.id, name: sender.name, email: sender.email, replyTo: sender.replyTo, domainId: sender.domainId, domain: sender.domain };
  const test = readTest(campaign.subjectTest);
  const versions = test && campaign.id ? await freezeVersions(dbx, campaign.id, test, { subject: campaign.subject, sender: frozenSender, document: frozenDocument }, now) : null;
  if (versions && "error" in versions) return versions;
  const documents = [frozenDocument, ...(versions ?? []).map((v) => v.document).filter((d) => d !== frozenDocument), ...Object.values(languages.translations).map((t) => t.document)];
  const ownFooter = Object.fromEntries(Object.entries(languages.footerWords).filter(([, w]) => w.why !== FOOTER_DEFAULTS.why || w.unsubscribe !== FOOTER_DEFAULTS.unsubscribe));
  const several = languages.languages.on.length > 1;
  const archive = await archiveDecision(dbx, campaign);
  // With Count opens off the send keeps its tracked links and carries no open image.
  const tracking = await getTracking(dbx);
  return {
    at: now.toISOString(),
    subject: campaign.subject,
    document: frozenDocument,
    sender: frozenSender,
    topic: { id: topic.id, name: topic.name },
    audience,
    company: { name: ctx.company.name, address: ctx.company.address, logoUrl: ctx.company.logoUrl ?? null, accent: ctx.companyAccent },
    tracking: tracking.on ? { links: linksOf(documents, asks ?? undefined), ...(tracking.countOpens ? {} : { opens: false as const }) } : null,
    subjectTest: campaign.subjectTest ?? null,
    ...(versions && campaign.subjectTest?.what ? { versions } : {}),
    ...(asks ? { asks } : {}),
    spam: await frozenSpamOfVersions(dbx, [
      { key: "a", target: { document, subject: campaign.subject, senderId: sender.id } },
      ...(versions ?? []).map((v) => ({ key: v.key, target: { document: v.document, subject: v.subject, senderId: v.sender.id } })),
    ]),
    ...(archive ? { archive } : {}),
    // Absent unless set, so a send frozen without it reads as it always did.
    ...(campaign.pastCap ? { pastCap: true as const } : {}),
    // Absent: all at once, as always.
    ...(campaign.sendTiming === "person_hour" && !campaign.journeyId ? { sendHours: { windowHours: campaign.sendWindowHours ?? 24 } } : {}),
    // Absent in one language with Growth's own footer words, so such a send reads as it always did.
    ...(several || Object.keys(ownFooter).length ? { languages: { default: languages.languages.default, on: [...languages.languages.on] } } : {}),
    ...(Object.keys(languages.translations).length ? { translations: languages.translations } : {}),
    ...(Object.keys(ownFooter).length ? { footerWords: ownFooter } : {}),
  };
}

export async function writeLinks(tx: Tx, campaignId: string, frozen: Frozen): Promise<void> {
  const links = frozen.tracking?.links ?? [];
  if (links.length) {
    await tx
      .insert(campaignLinks)
      .values(links.map((l) => ({ id: l.id, campaignId, position: l.position, blockId: l.blockId, kind: l.kind, destination: l.href, words: l.words, untracked: l.untracked })))
      .onConflictDoNothing();
  }
}

async function begin(tx: Tx, campaign: CampaignRow, frozen: Frozen, now: Date): Promise<CampaignRow> {
  await writeLinks(tx, campaign.id, frozen);
  const [row] = await tx
    .update(campaigns)
    .set({
      state: "sending",
      stage: "send",
      frozen,
      startedAt: now,
      watchFrom: now,
      pausedAt: null,
      pauseReason: null,
      pauseDetail: null,
      pausedBy: null,
      fennecWaitSince: null,
      fennecWaitReason: null,
      updatedAt: now,
    })
    .where(eq(campaigns.id, campaign.id))
    .returning();
  await enqueueJob(tx, "campaign.start", { campaignId: campaign.id }, { idempotencyKey: `campaign.start:${campaign.id}:begin:${now.toISOString()}` });
  return row!;
}

/**
 * The link to Fennec is on and Fennec has not answered lately (`readBeforeSend`): the campaign is released all the
 * same, as one due now that waits for Fennec; the minute's sweep tries it again, and nothing is sent before.
 */
async function holdForFennec(tx: Tx, campaign: CampaignRow, reason: string, now: Date, set: Partial<typeof campaigns.$inferInsert> = {}): Promise<CampaignRow> {
  const [row] = await tx
    .update(campaigns)
    .set({ ...set, state: "scheduled", stage: "send", scheduledAt: now, fennecWaitSince: campaign.fennecWaitSince ?? now, fennecWaitReason: reason, updatedAt: now })
    .where(eq(campaigns.id, campaign.id))
    .returning();
  return row!;
}

function instantOf(raw: unknown): Date | Refused {
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? { error: "That is not a time." } : raw;
  if (typeof raw !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(raw.trim())) {
    return { error: 'Give the time as an instant with its offset, such as "2026-12-02T09:00:00+00:00".' };
  }
  const at = new Date(raw.trim());
  return Number.isNaN(at.getTime()) ? { error: "That is not a time." } : at;
}

function releasedSet(by: User) {
  const agent = by.kind === "agent";
  return { releasedBy: by.id, releasedByAgent: agent, ...(agent ? { preparedByAgent: true } : {}) };
}

/** The time a caller gave, read: null for now, or the instant to come. */
function whenOf(raw: unknown, now: Date): Refused | Date | null {
  if (raw === undefined || raw === null || raw === "") return null;
  const read = instantOf(raw);
  if ("error" in read) return read;
  if (read.getTime() < now.getTime() - NOW_WINDOW_MS) return { error: "That time has passed. Choose a time to come, or send it now." };
  if (read.getTime() - now.getTime() > MAX_AHEAD_MS) return { error: "Schedule it at most a year ahead." };
  return read.getTime() - now.getTime() > NOW_WINDOW_MS ? read : null;
}

async function prepare(db: Db, campaign: CampaignRow, by: User, at: Date | null, now: Date): Promise<Refused | { check: CampaignCheck; frozen: Frozen | null }> {
  const check = await checkCampaign(db, campaign, by, now);
  const blocked = blockedSentence(check);
  if (blocked) return { error: blocked };
  const frozen = at ? null : await freezeOf(db, campaign, now);
  if (frozen && "error" in frozen) return frozen;
  return { check, frozen };
}

/** In the caller's transaction on the locked row. */
async function commit(
  tx: Tx,
  locked: CampaignRow,
  by: User,
  at: Date | null,
  frozen: Frozen | null,
  check: CampaignCheck,
  now: Date,
  extra: Partial<typeof campaigns.$inferInsert> = {},
  fennecWait: string | null = null,
): Promise<CampaignRow> {
  const id = locked.id;
  const meta = { recipients: check.audience?.receive ?? 0, ...(extra.approvedBy ? { approved: true } : {}), ...(by.kind === "agent" ? { by_agent: true } : {}) };
  const asked = { askedBy: null, askedAt: null, askedFor: null, askNote: null };
  // A send that goes later settles its archive choice and freezes its ready translations at its release: a start later
  // reads the person's choice, never the rows or the topic's default as they are by then.
  const released = at || fennecWait ? await readyTranslationsOf(tx, id, { lock: true }) : {};
  const settled = { archiveChoice: (await archiveDecision(tx, locked)) === "show" ? ("show" as const) : ("hide" as const), ...(Object.keys(released).length ? { releasedTranslations: released } : {}) };
  if (!at && fennecWait) {
    const row = await holdForFennec(tx, locked, fennecWait, now, { ...releasedSet(by), ...asked, ...extra, ...settled });
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "campaign.released", targetType: "campaign", targetId: id, meta: { ...meta, waiting_for_fennec: true } });
    return row;
  }
  if (at) {
    const [row] = await tx
      .update(campaigns)
      .set({ state: "scheduled", stage: "send", scheduledAt: at, ...releasedSet(by), ...asked, ...extra, ...settled, fennecWaitSince: null, fennecWaitReason: null, updatedAt: now })
      .where(eq(campaigns.id, id))
      .returning();
    await enqueueJob(tx, "campaign.start", { campaignId: id }, { runAt: at, idempotencyKey: startKey(id, at) });
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "campaign.scheduled", targetType: "campaign", targetId: id, meta: { at: at.toISOString(), ...meta } });
    return row!;
  }
  await tx.update(campaigns).set({ ...releasedSet(by), ...asked, ...extra, scheduledAt: null }).where(eq(campaigns.id, id));
  const row = await begin(tx, locked, frozen as Frozen, now);
  await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "campaign.released", targetType: "campaign", targetId: id, meta });
  return row;
}

function noteOf(raw: unknown): Refused | string | null {
  const note = typeof raw === "string" ? raw.trim() : "";
  if (!note) return null;
  return note.length > CAMPAIGN_LIMITS.note ? { error: HOLD_REFUSE.noteLong } : note;
}

const CHANGED = "Someone changed this email a moment ago. Look at it again, then send it.";

/** While the hold is on a tool asks instead: the campaign waits for a person, and nothing is queued. */
export async function releaseCampaign(db: Db, by: User, id: string, input: { at?: unknown; note?: unknown; fingerprint?: unknown; via: Via }, now: Date = new Date()): Promise<Refused | CampaignRow> {
  const right = await sendRight(db, by, input.via);
  if (typeof right === "object") return right;
  const campaign = await getCampaign(db, id);
  if (!campaign) return { error: CAMPAIGN_REFUSE.notFound };
  const carrier = await carrierRefusal(db, campaign);
  if (carrier) return carrier;
  if (campaign.state === "waiting") return { error: right === "ask" ? HOLD_REFUSE.alreadyAsked : HOLD_REFUSE.onItsPage };
  if (campaign.state !== "draft" && campaign.state !== "scheduled") {
    return { error: campaign.state === "cancelled" ? "This email was cancelled. Duplicate it to send it again." : "This email has already started." };
  }
  if (right === "ask" && campaign.state === "scheduled") return { error: HOLD_REFUSE.scheduled };
  const at = whenOf(input.at, now);
  if (at && "error" in at) return at;
  const note = right === "ask" ? noteOf(input.note) : null;
  if (note && typeof note === "object") return note;
  // Sent now, with the link to Fennec on: who unsubscribed there is read first (lib/fennec/gate.ts).
  const gate = right === "release" && !at ? await readBeforeSend(db) : { go: true as const };
  const ready = await prepare(db, campaign, by, right === "ask" ? (at ?? now) : at, now);
  if ("error" in ready) return ready;

  return db.transaction(async (tx) => {
    const [locked] = await tx.select().from(campaigns).where(eq(campaigns.id, id)).for("update").limit(1);
    if (!locked || locked.state !== campaign.state || locked.updatedAt.getTime() !== campaign.updatedAt.getTime()) return { error: CHANGED };
    // What the person looked at, taken again under the lock.
    const changed = await changedSince(tx, locked, input.fingerprint);
    if (changed) return { error: changed };
    if (right === "release") return commit(tx, locked, by, at, ready.frozen, ready.check, now, {}, gate.go ? null : gate.reason);
    // The ask: it waits, and nothing is queued, until a person releases it (`./waiting.ts`).
    const [row] = await tx
      .update(campaigns)
      .set({
        state: "waiting",
        stage: "send",
        askedBy: by.id,
        askedAt: now,
        askedFor: at,
        askNote: note as string | null,
        preparedByAgent: true,
        sentBackBy: null,
        sentBackAt: null,
        sentBackReason: null,
        updatedAt: now,
      })
      .where(eq(campaigns.id, id))
      .returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "campaign.asked", targetType: "campaign", targetId: id, meta: { ...(at ? { at: at.toISOString() } : {}), recipients: ready.check.audience?.receive ?? 0 } });
    await tellManagers(tx, row!, "campaign.waiting");
    return row!;
  });
}

/**
 * Checked in full again first. For a person who can manage Growth only; an agent never releases one, whatever the
 * hold says.
 */
export async function releaseWaiting(db: Db, by: User, id: string, input: { at?: unknown; asAsked?: boolean; fingerprint?: unknown } = {}, now: Date = new Date()): Promise<Refused | CampaignRow> {
  if (by.kind === "agent" || !canManage(by)) return { error: HOLD_REFUSE.release };
  const campaign = await getCampaign(db, id);
  if (!campaign) return { error: CAMPAIGN_REFUSE.notFound };
  if (campaign.state !== "waiting") return { error: HOLD_REFUSE.notWaiting };
  const asked = campaign.askedFor && campaign.askedFor.getTime() - now.getTime() > NOW_WINDOW_MS ? campaign.askedFor : null;
  const at = input.asAsked !== false && input.at === undefined ? asked : whenOf(input.at, now);
  if (at && "error" in at) return at;
  const gate = at ? { go: true as const } : await readBeforeSend(db);
  const ready = await prepare(db, campaign, by, at, now);
  if ("error" in ready) return ready;
  return db.transaction(async (tx) => {
    const [locked] = await tx.select().from(campaigns).where(and(eq(campaigns.id, id), eq(campaigns.state, "waiting"))).for("update").limit(1);
    if (!locked || locked.updatedAt.getTime() !== campaign.updatedAt.getTime()) return { error: "Someone changed this email a moment ago. Look at it again, then release it." };
    const changed = await changedSince(tx, locked, input.fingerprint);
    if (changed) return { error: changed };
    const row = await commit(tx, locked, by, at, ready.frozen, ready.check, now, { approvedBy: by.id, approvedAt: now }, gate.go ? null : gate.reason);
    await tellPerson(tx, campaign.askedBy === by.id ? null : campaign.askedBy, row, "campaign.approved");
    return row;
  });
}

/** For a person who can manage Growth only. */
export async function sendBack(db: Db, by: User, id: string, rawReason: unknown, now: Date = new Date()): Promise<Refused | CampaignRow> {
  if (by.kind === "agent" || !canManage(by)) return { error: HOLD_REFUSE.release };
  const reason = typeof rawReason === "string" ? rawReason.replace(/\s+/g, " ").trim() : "";
  if (!reason) return { error: HOLD_REFUSE.reason };
  if (reason.length > CAMPAIGN_LIMITS.reason) return { error: HOLD_REFUSE.reasonLong };
  const campaign = await getCampaign(db, id);
  if (!campaign) return { error: CAMPAIGN_REFUSE.notFound };
  if (campaign.state !== "waiting") return { error: HOLD_REFUSE.notWaiting };
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(campaigns)
      .set({ ...BACK_TO_DRAFT, sentBackBy: by.id, sentBackAt: now, sentBackReason: reason, updatedAt: now })
      .where(and(eq(campaigns.id, id), eq(campaigns.state, "waiting")))
      .returning();
    if (!row) return { error: HOLD_REFUSE.notWaiting };
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "campaign.sent_back", targetType: "campaign", targetId: id });
    await tellPerson(tx, campaign.askedBy === by.id ? null : campaign.askedBy, row, "campaign.sent_back");
    return row;
  });
}

export const startKey = (id: string, at: Date): string => `campaign.start:${id}:at:${at.toISOString()}`;

/**
 * Not before its time; nothing for a campaign that was cancelled, sent now, or moved to another time. One that can no
 * longer go pauses with the reason and tells the managers.
 */
export async function startScheduled(db: Db, id: string, now: Date = new Date()): Promise<"started" | "blocked" | "not_due" | "gone" | "waiting"> {
  const campaign = await getCampaign(db, id);
  if (!campaign || campaign.state !== "scheduled" || !campaign.scheduledAt) return "gone";
  if (campaign.scheduledAt.getTime() > now.getTime()) return "not_due";
  // With the link to Fennec on, who unsubscribed there is read first; while Fennec does not answer, it waits.
  const gate = await readBeforeSend(db);
  if (!gate.go) {
    return db.transaction(async (tx) => {
      const [locked] = await tx.select().from(campaigns).where(and(eq(campaigns.id, id), eq(campaigns.state, "scheduled"))).for("update").limit(1);
      if (!locked || locked.scheduledAt?.getTime() !== campaign.scheduledAt!.getTime()) return "gone" as const;
      await holdForFennec(tx, locked, gate.reason, now);
      return "waiting" as const;
    });
  }
  const check = await checkCampaign(db, campaign, null, now);
  const blocked = blockedSentence(check);
  const frozen = blocked ? null : await freezeOf(db, campaign, now);
  const why = blocked ?? (frozen && "error" in frozen ? frozen.error : null);
  return db.transaction(async (tx) => {
    const [locked] = await tx.select().from(campaigns).where(and(eq(campaigns.id, id), eq(campaigns.state, "scheduled"))).for("update").limit(1);
    if (!locked || locked.scheduledAt?.getTime() !== campaign.scheduledAt!.getTime()) return "gone" as const;
    if (why) {
      await tx.update(campaigns).set({ state: "paused", pausedAt: now, pauseReason: "blocked", pauseDetail: why, updatedAt: now }).where(eq(campaigns.id, id));
      await writeAudit(tx, { actor: { type: "system" }, action: "campaign.paused", targetType: "campaign", targetId: id, meta: { reason: "blocked" } });
      await tellManagers(tx, locked, "campaign.blocked");
      return "blocked" as const;
    }
    await begin(tx, locked, frozen as Frozen, now);
    await writeAudit(tx, { actor: { type: "system" }, action: "campaign.started", targetType: "campaign", targetId: id, meta: { recipients: check.audience?.receive ?? 0 } });
    return "started" as const;
  });
}

/** The caller has checked who may. */
export async function beginPaused(db: Db, by: User, campaign: CampaignRow, now: Date): Promise<Refused | CampaignRow> {
  const gate = await readBeforeSend(db);
  const check = await checkCampaign(db, campaign, by, now);
  const blocked = blockedSentence(check);
  if (blocked) return { error: blocked };
  const frozen = await freezeOf(db, campaign, now);
  if ("error" in frozen) return frozen;
  return db.transaction(async (tx) => {
    const [locked] = await tx.select().from(campaigns).where(and(eq(campaigns.id, campaign.id), inArray(campaigns.state, ["paused"]))).for("update").limit(1);
    if (!locked || locked.frozen) return { error: "Someone changed this email a moment ago. Look at it again." };
    if (!gate.go) {
      const held = await holdForFennec(tx, locked, gate.reason, now, { pausedAt: null, pauseReason: null, pauseDetail: null, pausedBy: null });
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "campaign.resumed", targetType: "campaign", targetId: campaign.id, meta: { waiting_for_fennec: true } });
      return held;
    }
    const row = await begin(tx, locked, frozen, now);
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "campaign.resumed", targetType: "campaign", targetId: campaign.id });
    return row;
  });
}
