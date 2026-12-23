import { and, asc, desc, eq, gt, inArray, lt, or, sql, type SQL } from "drizzle-orm";
import { subjectLine } from "@codefox/shared/email/envelope.ts";
import { clampLimit } from "@codefox/shared/list/params.ts";
import type { Refused } from "@/lib/access/manage";
import { liveTopic, MAILABILITY_JOINS, WHY_NOT_MAILABLE } from "@/lib/audience/consent";
import { scopeOf, segmentScope } from "@/lib/audience/rules/scope";
import { readRules } from "@/lib/audience/rules/tree";
import type { NotMailable } from "@/lib/audience/words";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import {
  campaigns,
  segments,
  senders,
  sendingDomains,
  topics,
  type AudienceRule,
  type CampaignAudience,
  type CampaignStage,
  type CampaignState,
  type DomainStatus,
  type SkipReason,
  type SubjectTest,
  type SuppressionReason,
} from "@/lib/db/schema";
import { blankDocument, checkDocument, LIMITS as DOC_LIMITS, type EmailDocument } from "@/lib/design/document";
import { runEmailChecks, type EmailCheckInput } from "@/lib/design/checks";
import { designContext, personValues } from "@/lib/design/context";
import { mustFix, type Finding } from "@/lib/design/findings";
import { renderEmail } from "@/lib/design/render";
import { STARTERS } from "@/lib/design/starters";
import { createTemplate, freshIds, getTemplate, readForSave, refusalFor, TEMPLATE_LIMITS, type TemplateRow } from "@/lib/design/templates";
import { checkConditions, conditionRules, whoSeesWhat, type WhoSees } from "@/lib/design/conditions-server";
import { MAIL_OFF, mailConfigured } from "@/lib/email/transport";
import { sendDesignTest, type TestSent } from "@/lib/mail/test-send";
import type { DomainCheck } from "@/lib/mail/dns";
import { newId } from "@/lib/ids";
import { dailyAllowance, domainSpread, type Allowance } from "@/lib/mail/allowance";
import { defaultSender, mayCarry, senderOf, type SenderRow } from "@/lib/mail/senders";
import { ADDRESS_CHECK, companyAddress, refuseWithoutAddress } from "@/lib/company/address";
import { countsOf, type Counts } from "./counts";
import { onlyCampaigns } from "./only";
import type { Frozen } from "./freeze";
import { testBlocking, testVersionBlocking } from "./subject-test";
import { getVersions, otherKeys, readTest, saveVersion } from "./versions";
import { capHolds, frequencyCap, mailOnItsWay } from "./cap";
import { audienceWords, CAMPAIGN_LIMITS, CAMPAIGN_REFUSE, cappedWords, SEND_HOUR_COPY, SPLIT_GROUPS, splitOf, UNTITLED_CAMPAIGN, type SplitKey } from "./words";
import { messages, spreadWords } from "@/lib/mail/words";
import { HEAD } from "@/lib/brand/head";
import { studioStart } from "@/lib/studio/start";
import { carrierRefusal } from "@/lib/journeys/carrier-refusal";
import { withoutGoneQuotes } from "@/lib/listening/quotes-kept";
import { DEALS_REFUSE, dealConditions } from "@/lib/journeys/stages";
import { mayReadRevenue } from "@/lib/revenue/revenue";
import { languageLabel } from "@/lib/languages/codes";
import { languagesNow } from "@/lib/languages/now";
import { decodeCursor, encodeCursor } from "@/lib/cursor";
import { copyTranslations, readyTranslationsOf } from "./ready-translations";

/** A campaign can be changed only while it is a draft; once it is scheduled or sent, it is what it is. */

export type CampaignRow = typeof campaigns.$inferSelect;

const refused = (v: unknown): v is Refused => typeof v === "object" && v !== null && "error" in v;

function cleanName(raw: unknown): string | Refused {
  const name = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
  if (!name) return { error: "Give the email a name: only your team sees it." };
  if (name.length > CAMPAIGN_LIMITS.name) return { error: `Keep the name under ${CAMPAIGN_LIMITS.name} characters.` };
  return name;
}

function cleanSubject(raw: unknown): string | Refused {
  // One line, as the envelope sends it (`subjectLine`): a line break or a control character in a subject is never kept.
  const subject = typeof raw === "string" ? subjectLine(raw, 10_000) : "";
  if (subject.length > CAMPAIGN_LIMITS.subject) return { error: `Keep the subject under ${CAMPAIGN_LIMITS.subject} characters: inboxes show about 60.` };
  return subject;
}

/** One campaign, or null. */
export async function getCampaign(dbx: DbOrTx, id: string): Promise<CampaignRow | null> {
  const [row] = await dbx.select().from(campaigns).where(eq(campaigns.id, id)).limit(1);
  return row ?? null;
}

export interface CampaignView extends CampaignRow {
  topicName: string | null;
  segmentName: string | null;
  senderName: string | null;
  senderEmail: string | null;
  createdByName: string | null;
  releasedByName: string | null;
  pausedByName: string | null;
  askedByName: string | null;
  sentBackByName: string | null;
  approvedByName: string | null;
  countsNow: Counts;
}

function viewSelect(dbx: DbOrTx) {
  return dbx
    .select({
      c: campaigns,
      topicName: topics.name,
      segmentName: segments.name,
      senderName: senders.fromName,
      senderEmail: senders.fromEmail,
      createdByName: sql<string | null>`(SELECT u.name FROM users u WHERE u.id = ${campaigns.createdBy})`,
      releasedByName: sql<string | null>`(SELECT u.name FROM users u WHERE u.id = ${campaigns.releasedBy})`,
      pausedByName: sql<string | null>`(SELECT u.name FROM users u WHERE u.id = ${campaigns.pausedBy})`,
      askedByName: sql<string | null>`(SELECT u.name FROM users u WHERE u.id = ${campaigns.askedBy})`,
      sentBackByName: sql<string | null>`(SELECT u.name FROM users u WHERE u.id = ${campaigns.sentBackBy})`,
      approvedByName: sql<string | null>`(SELECT u.name FROM users u WHERE u.id = ${campaigns.approvedBy})`,
    })
    .from(campaigns)
    .leftJoin(topics, eq(topics.id, campaigns.topicId))
    .leftJoin(segments, eq(segments.id, campaigns.segmentId))
    .leftJoin(senders, eq(senders.id, campaigns.senderId));
}

type ViewRow = Awaited<ReturnType<ReturnType<typeof viewSelect>["limit"]>>[number];
const toView = (r: ViewRow): CampaignView => ({
  ...r.c,
  // Once it started, the names it went out with are the frozen ones.
  topicName: r.c.frozen?.topic.name ?? r.topicName,
  segmentName: r.c.frozen ? (r.c.frozen.audience.kind === "segment" ? r.c.frozen.audience.name : null) : r.segmentName,
  senderName: r.c.frozen?.sender.name ?? r.senderName,
  senderEmail: r.c.frozen?.sender.email ?? r.senderEmail,
  createdByName: r.createdByName,
  releasedByName: r.releasedByName,
  pausedByName: r.pausedByName,
  askedByName: r.askedByName,
  sentBackByName: r.sentBackByName,
  approvedByName: r.approvedByName,
  countsNow: countsOf(r.c.counts),
});

export async function viewCampaign(dbx: DbOrTx, id: string): Promise<CampaignView | null> {
  const [row] = await viewSelect(dbx).where(eq(campaigns.id, id)).limit(1);
  return row ? toView(row) : null;
}

export async function campaignsById(dbx: DbOrTx, ids: readonly string[]): Promise<CampaignView[]> {
  return ids.length ? (await viewSelect(dbx).where(and(inArray(campaigns.id, [...ids]), onlyCampaigns()))).map(toView) : [];
}

export async function listCampaigns(
  dbx: DbOrTx,
  input: { states?: readonly CampaignState[]; cursor?: string | null; before?: string | null; limit?: number } = {},
): Promise<{ rows: CampaignView[]; next: string | null; prev: string | null }> {
  const limit = clampLimit(input.limit, { fallback: 50, max: 100 });
  const where: SQL[] = [onlyCampaigns()];
  if (input.states?.length) where.push(inArray(campaigns.state, [...input.states]));
  const back = input.before ? decodeCursor(input.before) : null;
  const at = !back && input.cursor ? decodeCursor(input.cursor) : null;
  if (at) where.push(or(lt(campaigns.updatedAt, at.at), and(eq(campaigns.updatedAt, at.at), lt(campaigns.id, at.id)))!);
  if (back) where.push(or(gt(campaigns.updatedAt, back.at), and(eq(campaigns.updatedAt, back.at), gt(campaigns.id, back.id)))!);
  const rows = await viewSelect(dbx)
    .where(and(...where))
    .orderBy(...(back ? [asc(campaigns.updatedAt), asc(campaigns.id)] : [desc(campaigns.updatedAt), desc(campaigns.id)]))
    .limit(limit + 1);
  const more = rows.length > limit;
  const read = rows.slice(0, limit);
  const page = (back ? read.reverse() : read).map(toView);
  const cursorOf = (c: CampaignView | undefined) => (c ? encodeCursor(c.updatedAt, c.id) : null);
  return {
    rows: page,
    next: back || more ? cursorOf(page.at(-1)) : null,
    prev: back ? (more ? cursorOf(page[0]) : null) : at ? cursorOf(page[0]) : null,
  };
}

export type StartFrom =
  | { kind: "blank" }
  | { kind: "starter"; starter: string }
  | { kind: "template"; templateId: string }
  | { kind: "campaign"; campaignId: string }
  | { kind: "studio"; draftId: string; subjectIndex?: number }
  | { kind: "blog_post"; postId: string };

export async function createCampaign(db: DbOrTx, by: User, input: { from?: StartFrom; name?: unknown }): Promise<Refused | CampaignRow> {
  const from = input.from ?? { kind: "blank" };
  let source: {
    name: string;
    document: EmailDocument;
    subject?: string;
    senderId?: string | null;
    topicId?: string | null;
    audience?: CampaignAudience | null;
    segmentId?: string | null;
    templateId?: string | null;
    subjectTest?: SubjectTest | null;
    versions?: Partial<Record<"b" | "c", EmailDocument>>;
    archiveChoice?: "show" | "hide" | null;
  };
  if (from.kind === "template") {
    const template = await getTemplate(db, from.templateId);
    if (!template) return { error: "No template has that id: list_templates, or the Templates page, names them." };
    source = { name: template.name, document: freshIds(template.document), templateId: template.id };
  } else if (from.kind === "starter") {
    const starter = STARTERS.find((x) => x.id === from.starter);
    if (!starter) return { error: `There is no starter called that. The starters are: ${STARTERS.map((x) => x.id).join(", ")}.` };
    source = { name: starter.name, document: starter.document() };
  } else if (from.kind === "campaign") {
    const past = await getCampaign(db, from.campaignId);
    if (!past) return { error: CAMPAIGN_REFUSE.notFound };
    const carrier = await carrierRefusal(db, past);
    if (carrier) return carrier;
    source = {
      name: `Copy of ${past.name}`.slice(0, CAMPAIGN_LIMITS.name),
      document: freshIds(past.frozen?.document ?? past.document),
      subject: past.frozen?.subject ?? past.subject,
      senderId: past.senderId,
      topicId: past.topicId,
      audience: past.audience,
      segmentId: past.segmentId,
      templateId: past.templateId,
      subjectTest: past.frozen ? (past.frozen.subjectTest ?? null) : past.subjectTest,
      // A copy follows its topic's default as a new draft does: the past campaign's choice was its release's.
      archiveChoice: null,
      versions: Object.fromEntries(
        Object.entries(past.frozen ? Object.fromEntries((past.frozen.versions ?? []).filter(() => past.frozen?.subjectTest?.what === "body").map((v) => [v.key, v.document])) : await getVersions(db, past.id)).map(([k, d]) => [k, freshIds(d as EmailDocument)]),
      ),
    };
  } else if (from.kind === "blog_post") {
    const { livePost } = await import("@/lib/blog/posts");
    const { postDraft } = await import("@/lib/emails/post-draft");
    const post = await livePost(db, from.postId);
    if (!post) return { error: CAMPAIGN_REFUSE.postNotLive };
    const made = postDraft(post);
    source = { name: made.name, document: made.document, subject: made.subject };
  } else if (from.kind === "studio") {
    const draft = await studioStart(db, by, from.draftId, from.subjectIndex);
    if (refused(draft)) return draft;
    source = { ...draft, document: freshIds(draft.document) };
  } else {
    source = { name: UNTITLED_CAMPAIGN, document: blankDocument() };
  }
  const name = cleanName(input.name === undefined || input.name === "" ? source.name : input.name);
  if (refused(name)) return name;
  // A copy whose email holds a condition on Fennec's deals is made only by a person who may see revenue: pointed at
  // another audience, its Who sees what would count people by their deals for someone who may not see them.
  const holdsDeals = [source.document, ...Object.values(source.versions ?? {})].some((d) => d && dealConditions((d as EmailDocument).settings?.conditions ?? []).size > 0);
  if (holdsDeals && !(await mayReadRevenue(db, by))) return { error: DEALS_REFUSE };
  // A copied sender that has since been archived gives way to today's default.
  const copied = source.senderId ? await senderOf(db, source.senderId) : null;
  const sender = copied && !copied.archivedAt ? copied : await defaultSender(db);
  return db.transaction(async (tx) => {
    // A forgotten author's quote never comes back with a copy, read under a share lock here.
    const document = await withoutGoneQuotes(tx, source.document);
    const [row] = await tx
      .insert(campaigns)
      .values({
        id: newId("cmp"),
        name,
        subject: source.subject ?? "",
        document,
        templateId: source.templateId ?? null,
        senderId: sender?.id ?? null,
        topicId: source.topicId ?? null,
        audience: source.audience ?? null,
        segmentId: source.segmentId ?? null,
        subjectTest: source.subjectTest ?? null,
        archiveChoice: source.archiveChoice ?? null,
        createdBy: by.id,
        updatedBy: by.id,
        preparedByAgent: by.kind === "agent",
      })
      .returning();
    // A copy brings back no forgotten author's quote; read in this transaction, under a share lock.
    for (const [key, doc] of Object.entries(source.versions ?? {})) if (doc) await saveVersion(tx, by, row!.id, key as "b" | "c", await withoutGoneQuotes(tx, doc));
    await writeAudit(tx, {
      actor: { type: "user", id: by.id },
      action: from.kind === "campaign" ? "campaign.duplicated" : "campaign.created",
      targetType: "campaign",
      targetId: row!.id,
      meta:
        from.kind === "campaign"
          ? { from: from.campaignId }
          : from.kind === "starter"
            ? { from: "starter", starter: from.starter }
            : from.kind === "studio"
              ? { from: "studio", draft: from.draftId }
              : from.kind === "blog_post"
                ? { from: "blog_post", post: from.postId }
                : { from: from.kind },
    });
    return row!;
  });
}

export interface CampaignChange {
  name?: unknown;
  subject?: unknown;
  /** The inbox's preview line: the design's own `settings.preheader`. */
  previewLine?: unknown;
  senderId?: unknown;
  topicId?: unknown;
  audience?: unknown;
  segmentId?: unknown;
  document?: unknown;
  version?: unknown;
  stage?: unknown;
  /** "show", "hide", or null for the topic's default. */
  archiveChoice?: unknown;
  pastCap?: unknown;
  sendTiming?: unknown;
  sendWindowHours?: unknown;
  /**
   * Whether the campaign (and, for a save of version B or C, that version's email) is still what a file was read from,
   * asked under its lock: refused, with nothing changed, when it is not.
   */
  still?: (campaign: CampaignRow, version?: EmailDocument) => boolean;
}

const STAGES: readonly CampaignStage[] = ["write", "audience", "check", "send"];

/** Only what is given changes. A campaign that has started is not changed (`CAMPAIGN_REFUSE.notDraft`). */
export async function updateCampaign(db: DbOrTx, by: User, id: string, input: CampaignChange): Promise<Refused | CampaignRow> {
  const current = await getCampaign(db, id);
  if (!current) return { error: CAMPAIGN_REFUSE.notFound };
  const carrier = await carrierRefusal(db, current);
  if (carrier) return carrier;
  if (current.state !== "draft" && current.state !== "waiting") return { error: CAMPAIGN_REFUSE.notDraft };
  if (input.version !== undefined && input.version !== "a") return updateVersion(db, by, current, input);
  const set: Partial<typeof campaigns.$inferInsert> = {};
  if (input.name !== undefined) {
    const name = cleanName(input.name);
    if (refused(name)) return name;
    if (name !== current.name) set.name = name;
  }
  if (input.subject !== undefined) {
    const subject = cleanSubject(input.subject);
    if (refused(subject)) return subject;
    if (subject !== current.subject) set.subject = subject;
  }
  let document: EmailDocument | undefined;
  if (input.document !== undefined) {
    const read = await readForSave(db, by, input.document, current.document);
    if (refused(read)) return read;
    document = read.document;
  }
  if (input.previewLine !== undefined) {
    const line = typeof input.previewLine === "string" ? input.previewLine.replace(/\s+/g, " ").trim() : "";
    if (line.length > DOC_LIMITS.preheader) return { error: `Keep the preview line under ${DOC_LIMITS.preheader} characters.` };
    const base = document ?? current.document;
    document = { ...base, settings: { ...base.settings, preheader: line } };
  }
  if (document && JSON.stringify(document) !== JSON.stringify(current.document)) set.document = document;
  if (input.senderId !== undefined) {
    if (input.senderId === null || input.senderId === "") set.senderId = null;
    else {
      const sender = typeof input.senderId === "string" ? await senderOf(db, input.senderId) : null;
      if (!sender) return { error: "No sender has that id: list_senders, or Settings, Sending, names them." };
      if (sender.archivedAt) return { error: `${sender.name} (${sender.email}) is archived. Choose a live sender.` };
      if (sender.id !== current.senderId) set.senderId = sender.id;
    }
  }
  if (input.topicId !== undefined) {
    if (input.topicId === null || input.topicId === "") set.topicId = null;
    else {
      const topic = typeof input.topicId === "string" ? await liveTopic(db, input.topicId) : { error: "Choose a topic." };
      if ("error" in topic) return topic;
      if (topic.id !== current.topicId) set.topicId = topic.id;
    }
  }
  if (input.audience !== undefined) {
    if (input.audience !== "topic" && input.audience !== "segment") return { error: 'audience is "topic" (everyone on the topic) or "segment" (a segment\'s contacts).' };
    if (input.audience !== current.audience) set.audience = input.audience;
    if (input.audience === "topic" && current.segmentId && input.segmentId === undefined) set.segmentId = null;
  }
  if (input.segmentId !== undefined) {
    if (input.segmentId === null || input.segmentId === "") set.segmentId = null;
    else {
      const [segment] = typeof input.segmentId === "string" ? await db.select().from(segments).where(eq(segments.id, input.segmentId)).limit(1) : [];
      if (!segment) return { error: "No segment has that id: list_segments, or the Segments page, names them." };
      if (segment.archivedAt) return { error: `${segment.name} is archived: choose a live segment.` };
      if (segment.id !== current.segmentId) set.segmentId = segment.id;
      if (input.audience === undefined && current.audience !== "segment") set.audience = "segment";
    }
  }
  if (input.archiveChoice !== undefined) {
    const choice = input.archiveChoice === "" ? null : input.archiveChoice;
    if (choice !== null && choice !== "show" && choice !== "hide") return { error: 'archive is "show", "hide", or null for the topic\'s default.' };
    if (choice !== current.archiveChoice) set.archiveChoice = choice;
  }
  if (input.pastCap !== undefined) {
    if (typeof input.pastCap !== "boolean") return { error: "past_frequency_cap is true or false." };
    if (input.pastCap !== current.pastCap) set.pastCap = input.pastCap;
  }
  // A test's halves must go together, so the spread across the hours is refused beside a test.
  if (input.sendTiming !== undefined) {
    if (input.sendTiming !== "at_once" && input.sendTiming !== "person_hour") return { error: SEND_HOUR_COPY.timing };
    if (input.sendTiming === "person_hour" && current.subjectTest) return { error: SEND_HOUR_COPY.withTest };
    if (input.sendTiming !== current.sendTiming) set.sendTiming = input.sendTiming;
  }
  if (input.sendWindowHours !== undefined) {
    const hours = Number(input.sendWindowHours);
    if (hours !== 6 && hours !== 12 && hours !== 24) return { error: SEND_HOUR_COPY.windowHours };
    if (hours !== current.sendWindowHours) set.sendWindowHours = hours;
  }
  if (input.stage !== undefined) {
    if (!STAGES.includes(input.stage as CampaignStage)) return { error: 'stage is "write", "audience", "check" or "send".' };
    if (input.stage !== current.stage) set.stage = input.stage as CampaignStage;
  }
  const fields = Object.keys(set).filter((k) => k !== "stage").sort();
  const agent = by.kind === "agent" && !current.preparedByAgent && fields.length > 0;
  // A campaign waiting for a person is what that person will approve: a change to it, by anyone, sends it back to
  // draft. Where the writer is (`stage`) is no change to what it sends.
  const waiting = current.state === "waiting";
  if (waiting && fields.length === 0) return current;
  if (Object.keys(set).length === 0) return current;
  return db.transaction(async (tx) => {
    if (input.still) {
      const [locked] = await tx.select().from(campaigns).where(eq(campaigns.id, id)).for("update").limit(1);
      if (!locked || !input.still(locked)) return { error: CAMPAIGN_REFUSE.stale };
    }
    const [row] = await tx
      .update(campaigns)
      .set({
        ...set,
        ...(waiting ? BACK_TO_DRAFT : {}),
        ...(agent ? { preparedByAgent: true } : {}),
        updatedBy: fields.length ? by.id : current.updatedBy,
        updatedAt: fields.length ? new Date() : current.updatedAt,
      })
      .where(and(eq(campaigns.id, id), eq(campaigns.state, current.state)))
      .returning();
    if (!row) return { error: CAMPAIGN_REFUSE.notDraft };
    const isTiming = (f: string): boolean => f === "sendTiming" || f === "sendWindowHours";
    const others = fields.filter((f) => !isTiming(f));
    if (others.length) await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "campaign.updated", targetType: "campaign", targetId: id, meta: { fields: others.join(",") } });
    if (fields.some(isTiming)) await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "campaign.send_timing_changed", targetType: "campaign", targetId: id, meta: { timing: row.sendTiming, window: row.sendWindowHours } });
    if (waiting) await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "campaign.back_to_draft", targetType: "campaign", targetId: id, meta: { why: "changed" } });
    return row;
  });
}

/** A change to a campaign waiting for a person sends it back to draft, as every change does. */
async function updateVersion(db: DbOrTx, by: User, current: CampaignRow, input: CampaignChange): Promise<Refused | CampaignRow> {
  const key = input.version;
  const test = readTest(current.subjectTest);
  if (key !== "b" && key !== "c") return { error: 'version is "a" (the email as written), "b" or "c".' };
  if (test?.what !== "body" || !otherKeys(test).includes(key)) return { error: `This email has no version ${key.toUpperCase()} of its email: set a test of the email itself with set_campaign_test first.` };
  const other = Object.keys(input).filter((k) => k !== "version" && k !== "document" && k !== "still" && (input as Record<string, unknown>)[k] !== undefined);
  if (other.length) return { error: `A version's save changes only its email (document): change ${other.join(", ")} on its own.` };
  if (input.document === undefined) return current;
  const before = (await getVersions(db, current.id))[key];
  const read = await readForSave(db, by, input.document, before ?? current.document);
  if (refused(read)) return read;
  if (before && JSON.stringify(before) === JSON.stringify(read.document)) return current;
  const waiting = current.state === "waiting";
  return db.transaction(async (tx) => {
    // The campaign's row before its versions, in the order listening's strip takes them, so a save and a Forget on the
    // same campaign never deadlock.
    const [locked] = await tx.select().from(campaigns).where(eq(campaigns.id, current.id)).for("update");
    if (input.still && (!locked || !input.still(locked, (await getVersions(tx, current.id))[key]))) return { error: CAMPAIGN_REFUSE.stale };
    await saveVersion(tx, by, current.id, key, read.document);
    const [row] = await tx
      .update(campaigns)
      .set({ ...(waiting ? BACK_TO_DRAFT : {}), ...(by.kind === "agent" && !current.preparedByAgent ? { preparedByAgent: true } : {}), updatedBy: by.id, updatedAt: new Date() })
      .where(and(eq(campaigns.id, current.id), eq(campaigns.state, current.state)))
      .returning();
    if (!row) return { error: CAMPAIGN_REFUSE.notDraft };
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "campaign.updated", targetType: "campaign", targetId: current.id, meta: { fields: `version_${key}` } });
    if (waiting) await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "campaign.back_to_draft", targetType: "campaign", targetId: current.id, meta: { why: "changed" } });
    return row;
  });
}

export async function duplicateCampaign(db: DbOrTx, by: User, id: string, input: { name?: unknown } = {}): Promise<Refused | CampaignRow> {
  const made = await createCampaign(db, by, { from: { kind: "campaign", campaignId: id }, name: input.name });
  if (!refused(made)) await copyTranslations(db, id, made.id, by, await languagesNow(db));
  return made;
}

export async function saveCampaignAsTemplate(db: Db, by: User, id: string, input: { name?: unknown } = {}): Promise<Refused | TemplateRow> {
  const campaign = await getCampaign(db, id);
  if (!campaign) return { error: CAMPAIGN_REFUSE.notFound };
  const carrier = await carrierRefusal(db, campaign);
  if (carrier) return carrier;
  const name = input.name === undefined || input.name === "" ? campaign.name.slice(0, TEMPLATE_LIMITS.name) : input.name;
  return createTemplate(db, by, { name, description: campaign.subject.slice(0, TEMPLATE_LIMITS.description), document: freshIds(campaign.frozen?.document ?? campaign.document) });
}

/** To the person asking and nobody else. */
export async function sendCampaignTest(db: Db, by: User, id: string, input: { document?: unknown; senderId?: string; show?: unknown; asContactId?: string } = {}): Promise<Refused | TestSent> {
  const campaign = await getCampaign(db, id);
  if (!campaign) return { error: CAMPAIGN_REFUSE.notFound };
  const carrier = await carrierRefusal(db, campaign);
  if (carrier) return carrier;
  return sendDesignTest(db, by, {
    document: input.document ?? campaign.frozen?.document ?? campaign.document,
    senderId: input.senderId ?? campaign.senderId ?? undefined,
    subject: campaign.frozen?.subject ?? (campaign.subject || campaign.name),
    campaignId: campaign.id,
    ...(input.show !== undefined ? { show: input.show } : {}),
    ...(input.asContactId ? { asContactId: input.asContactId } : {}),
  });
}

export function topicScope(topicId: string, rule: AudienceRule | string): SQL {
  return rule === "not_unsubscribed" ? sql`TRUE` : sql`EXISTS (SELECT 1 FROM subscriptions s0 WHERE s0.contact_id = c.id AND s0.topic_id = ${topicId})`;
}

export interface AudienceChoice {
  topicId: string | null;
  audience: CampaignAudience | null;
  segmentId: string | null;
}

export async function audienceOf(dbx: DbOrTx, choice: AudienceChoice): Promise<Refused | { where: SQL; topic: { id: string; name: string; rule: AudienceRule }; segment: { id: string; name: string } | null }> {
  if (!choice.topicId) return { error: "Choose a topic: what the email is about, and who agreed to get it." };
  const [topic] = await dbx.select().from(topics).where(eq(topics.id, choice.topicId)).limit(1);
  if (!topic) return { error: "No topic has that id: list_topics, or the Topics page, names them." };
  if (topic.archivedAt) return { error: `${topic.name} is archived: no mail goes out on it. Choose a live topic.` };
  if (choice.audience === "segment") {
    if (!choice.segmentId) return { error: "Choose a segment, or send to everyone on the topic." };
    const scope = await segmentScope(dbx, choice.segmentId);
    if ("error" in scope) return scope;
    if (scope.row.archivedAt) return { error: `${scope.row.name} is archived: choose a live segment.` };
    return { where: scope.where, topic: { id: topic.id, name: topic.name, rule: topic.audienceRule }, segment: { id: scope.row.id, name: scope.row.name } };
  }
  return { where: topicScope(topic.id, topic.audienceRule), topic: { id: topic.id, name: topic.name, rule: topic.audienceRule }, segment: null };
}

/** A frozen audience, as the fan-out reads it: the rules as they were when the send started. */
export function frozenAudienceWhere(frozen: Frozen): SQL | Refused {
  const a = frozen.audience;
  if (a.kind === "topic") return topicScope(frozen.topic.id, a.rule);
  return scopeOf({ id: a.id, kind: a.segmentKind, rules: a.rules }, { now: new Date(frozen.at) });
}

/** Why a contact of the audience will not get it, or null when it will: the topic's rule, then an address mail can go to. */
export const WHY_LEFT_OUT: SQL = sql`CASE WHEN (${WHY_NOT_MAILABLE}) IS NULL AND btrim(c.email) = '' THEN 'no_address' ELSE (${WHY_NOT_MAILABLE}) END`;

export interface AudienceSplit {
  total: number;
  receive: number;
  groups: Record<SplitKey, number>;
  byReason: Partial<Record<SkipReason, number>>;
  topic: { id: string; name: string };
  segment: { id: string; name: string } | null;
}

export async function audienceSplit(dbx: DbOrTx, choice: AudienceChoice): Promise<Refused | AudienceSplit> {
  const audience = await audienceOf(dbx, choice);
  if ("error" in audience) return audience;
  const rows = (await dbx.execute(sql`
    SELECT ${WHY_LEFT_OUT} AS why, count(*)::int AS n
    FROM contacts c ${MAILABILITY_JOINS(audience.topic.id)}
    WHERE ${audience.where}
    GROUP BY 1`)) as unknown as Array<{ why: SkipReason | null; n: number }>;
  return splitFrom(rows.map((r) => ({ reason: r.why, n: r.n })), audience);
}

export function splitFrom(rows: Array<{ reason: SkipReason | null; n: number }>, where: { topic: { id: string; name: string }; segment: { id: string; name: string } | null }): AudienceSplit {
  const groups = Object.fromEntries(SPLIT_GROUPS.map((g) => [g.key, 0])) as Record<SplitKey, number>;
  const byReason: Partial<Record<SkipReason, number>> = {};
  let total = 0;
  for (const r of rows) {
    total += r.n;
    const key = splitOf(r.reason);
    if (key) groups[key] += r.n;
    if (r.reason) byReason[r.reason] = (byReason[r.reason] ?? 0) + r.n;
  }
  return { total, receive: groups.receive, groups, byReason, topic: where.topic, segment: where.segment };
}

export interface AudienceContact {
  contactId: string;
  email: string;
  name: string | null;
  why: NotMailable | "no_address" | null;
  suppression: SuppressionReason | null;
}

export async function audienceGroup(
  dbx: DbOrTx,
  choice: AudienceChoice,
  group: SplitKey,
  opts: { after?: string | null; before?: string | null; limit?: number } = {},
): Promise<Refused | { rows: AudienceContact[]; next: string | null; prev: string | null }> {
  const audience = await audienceOf(dbx, choice);
  if ("error" in audience) return audience;
  const limit = clampLimit(opts.limit, { fallback: 50, max: 200 });
  const spec = SPLIT_GROUPS.find((g) => g.key === group)!;
  const inGroup = group === "receive" ? sql`(${WHY_LEFT_OUT}) IS NULL` : sql`(${WHY_LEFT_OUT}) IN ${[...spec.reasons]}`;
  const back = opts.before ?? null;
  const after = back ? null : (opts.after ?? null);
  const rows = (await dbx.execute(sql`
    SELECT c.id, c.email, nullif(btrim(concat_ws(' ', c.first_name, c.last_name)), '') AS name, ${WHY_LEFT_OUT} AS why, sup.reason AS suppression
    FROM contacts c ${MAILABILITY_JOINS(audience.topic.id)}
    WHERE ${audience.where} AND ${inGroup}${after ? sql` AND c.id > ${after}` : sql``}${back ? sql` AND c.id < ${back}` : sql``}
    ORDER BY c.id ${back ? sql`DESC` : sql`ASC`}
    LIMIT ${limit + 1}`)) as unknown as Array<{ id: string; email: string; name: string | null; why: AudienceContact["why"]; suppression: SuppressionReason | null }>;
  const more = rows.length > limit;
  const read = rows.slice(0, limit);
  const page = back ? read.reverse() : read;
  return {
    rows: page.map((r) => ({ contactId: r.id, email: r.email, name: r.name, why: r.why, suppression: r.suppression })),
    next: back || more ? (page.at(-1)?.id ?? null) : null,
    prev: back ? (more ? (page[0]?.id ?? null) : null) : after ? (page[0]?.id ?? null) : null,
  };
}

/** `willReceive` and every number in `heldBack` add up to the audience's total. */
export interface CampaignReach {
  at: Date;
  /**
   * True only for a send that goes now and all at once. False is an estimate: a time to come, or a send that takes hours
   * or days, or other mail on its way to the same people, so what is handed over before it may change who is at the cap.
   */
  exact: boolean;
  willReceive: number;
  /** How many will not get it, for each reason; `capped` is the frequency cap alone. */
  heldBack: Partial<Record<SkipReason, number>>;
  /** The first minute at which everyone held only by the cap could get it, if nothing else goes to them before; null when it holds nobody. */
  allClearAt: Date | null;
}

export interface CampaignCheck {
  blocking: string[];
  advice: string[];
  findings: Finding[];
  sender: (Pick<SenderRow, "id" | "name" | "email" | "domain" | "domainStatus">) | null;
  allowance: Allowance;
  /** By permission alone: `receive` still counts people at the frequency cap. `reach` is who will get it. */
  audience: AudienceSplit | null;
  /** Who gets it at the time asked about; null while there is no audience to count. */
  reach: CampaignReach | null;
  mailOn: boolean;
  addressSet: boolean;
  conditions: WhoSees[];
  frequencyCap: { emails: number; days: number } | null;
  /**
   * How the sender's domain's slow start spreads the send, today first. Null when it all goes in a day. Never
   * fingerprinted: it changes by the day and with other sends.
   */
  spread: { domain: string; days: number[] } | null;
}

async function capHeld(db: DbOrTx, campaign: CampaignRow, receive: number, cap: { emails: number; days: number } | null, at: Date) {
  const of = cap && !campaign.pastCap && receive > 0 ? await audienceOf(db, campaign) : null;
  const ids = of && !("error" in of) ? sql`SELECT c.id FROM contacts c ${MAILABILITY_JOINS(of.topic.id)} WHERE ${of.where} AND (${WHY_LEFT_OUT}) IS NULL` : null;
  const holds = cap && ids ? await capHolds(db, ids, cap, at) : { held: 0, clearAt: null };
  return { ids, ...holds };
}

/** How many of `receive` the frequency cap would hold back at `at` (nobody while the cap is off or the send goes past it). */
export async function capHeldAt(db: DbOrTx, campaign: CampaignRow, receive: number, at: Date): Promise<number> {
  return (await capHeld(db, campaign, receive, await frequencyCap(db), at)).held;
}

/**
 * `reach` is counted for `sendAt`, the time a person is choosing; left out, for the time the campaign is scheduled or
 * asked for, else now. A time that has passed is now. Everything else is read as it stands now.
 */
export async function checkCampaign(db: DbOrTx, campaign: CampaignRow, by: Pick<User, "name" | "email"> | null, now: Date = new Date(), sendAt?: Date | null): Promise<CampaignCheck> {
  const blocking: string[] = [];
  const advice: string[] = [];
  const mailOn = await mailConfigured(db);
  if (!mailOn) blocking.push(MAIL_OFF);
  const address = await companyAddress(db);
  const addressSet = Boolean(address?.trim());
  // Advice by default; a block only where the workspace refuses to send without one.
  if (!addressSet) {
    if (await refuseWithoutAddress(db)) blocking.push(ADDRESS_CHECK.block);
    else advice.push(ADDRESS_CHECK.advice);
  }
  if (!campaign.subject.trim()) blocking.push("Write a subject: it is the first thing a reader sees.");

  const split = await audienceSplit(db, campaign);
  const audience = refused(split) ? null : split;
  if (refused(split)) blocking.push(split.error);
  else if (split.receive === 0) blocking.push("Nobody on this audience may be mailed on this topic yet. Choose another topic or segment, or add subscribers.");

  const test = audience ? testBlocking(campaign, audience.receive) : null;
  if (test) blocking.push(test);

  const senderRow = campaign.senderId ? await senderOf(db, campaign.senderId) : null;
  const carry = mayCarry(senderRow, audience?.receive ?? 0);
  if (carry) blocking.push(campaign.senderId ? carry : "Choose who it comes from: a sender on Settings, Sending.");

  const ctx = await designContext(db);
  const values = by ? personValues(by, ctx.company.name) : { company: ctx.company.name };
  const { document, problems } = checkDocument(campaign.document, { attributeKeys: new Set(ctx.attributeKeys) });
  let findings: Finding[] = [];
  const unreadable = [...problems.filter((p) => p.level === "fix"), ...(document ? await checkConditions(db, document) : [])];
  if (!document || unreadable.length) blocking.push(refusalFor(unreadable.length ? unreadable : problems).replace("before it can be saved", "before it can go"));
  else {
    // Every block is read, whoever it shows to.
    findings = renderEmail(document, { ...ctx, values, show: "every", ...(campaign.subject.trim() ? { subject: campaign.subject } : {}) }).findings;
    const fixes = mustFix(findings).filter((f) => f.rule !== "address.missing");
    if (fixes.length) blocking.push(refusalFor(fixes).replace("before it can be saved", "before it can go"));
    for (const f of findings) if (f.level === "advice" && f.rule !== "address.missing") advice.push(f.where ? `${f.where}: ${f.sentence}` : f.sentence);
    const areas = await runEmailChecks(db, { kind: "campaign", id: campaign.id, document, subject: campaign.subject, audience: await audienceRules(db, campaign), conditions: await conditionRules(db, document) });
    blocking.push(...areas.blocking);
    advice.push(...areas.advice);
  }

  const versioned = readTest(campaign.subjectTest);
  if (versioned && versioned.what !== "subject" && audience) blocking.push(...(await testVersionBlocking(db, campaign, audience.receive)));
  if (versioned?.what === "body") {
    const docs = await getVersions(db, campaign.id);
    for (const key of otherKeys(versioned)) {
      const label = `Version ${key.toUpperCase()}`;
      const read = checkDocument(docs[key] ?? campaign.document, { attributeKeys: new Set(ctx.attributeKeys) });
      const unread = [...read.problems.filter((p) => p.level === "fix"), ...(read.document ? await checkConditions(db, read.document) : [])];
      if (!read.document || unread.length) {
        blocking.push(`${label}: ${refusalFor(unread.length ? unread : read.problems).replace("before it can be saved", "before it can go")}`);
        continue;
      }
      const found = renderEmail(read.document, { ...ctx, values, show: "every", ...(campaign.subject.trim() ? { subject: campaign.subject } : {}) }).findings;
      const fixes = mustFix(found).filter((f) => f.rule !== "address.missing");
      if (fixes.length) blocking.push(`${label}: ${refusalFor(fixes).replace("before it can be saved", "before it can go")}`);
      for (const f of found) if (f.level === "advice" && f.rule !== "address.missing") advice.push(`${label}: ${f.where ? `${f.where}: ` : ""}${f.sentence}`);
      const areas = await runEmailChecks(db, { kind: "campaign", id: campaign.id, document: read.document, subject: campaign.subject, audience: await audienceRules(db, campaign), conditions: await conditionRules(db, read.document) });
      blocking.push(...areas.blocking.map((b) => `${label}: ${b}`));
      advice.push(...areas.advice.map((a) => `${label}: ${a}`));
    }
  }

  // B's and C's subjects meet every check that reads a subject, each sentence said only where A's is not.
  if (versioned?.what === "subject" && document && !unreadable.length) {
    const subjects = { b: versioned.subject, c: versioned.c?.subject } as const;
    for (const key of otherKeys(versioned)) {
      const subject = subjects[key]?.trim();
      if (!subject) continue;
      const label = `Version ${key.toUpperCase()}`;
      const found = renderEmail(document, { ...ctx, values, show: "every", subject }).findings.filter((f) => f.rule.startsWith("subject"));
      const fixes = mustFix(found);
      if (fixes.length) blocking.push(`${label}: ${refusalFor(fixes).replace("before it can be saved", "before it can go")}`);
      for (const f of found) if (f.level === "advice") advice.push(`${label}: ${f.sentence}`);
      const areas = await runEmailChecks(db, { kind: "campaign", id: campaign.id, document, subject, audience: await audienceRules(db, campaign), conditions: await conditionRules(db, document) });
      const already = new Set(blocking);
      blocking.push(...areas.blocking.filter((b) => !already.has(b)).map((b) => `${label}: ${b}`));
    }
  }

  // Every translation that would ride is checked as the email is.
  const riding = campaign.releasedTranslations ?? (await readyTranslationsOf(db, campaign.id));
  const on = Object.keys(riding).length ? await languagesNow(db) : null;
  for (const [language, t] of Object.entries(riding)) {
    if (!on || !on.on.includes(language) || language === on.default) continue;
    const label = languageLabel(language).replace(/ \(.*\)$/, "");
    if (!t.subject.trim()) blocking.push(`${label}: Write a subject: it is the first thing a reader sees.`);
    const read = checkDocument(t.document, { attributeKeys: new Set(ctx.attributeKeys) });
    const unread = [...read.problems.filter((p) => p.level === "fix"), ...(read.document ? await checkConditions(db, read.document) : [])];
    if (!read.document || unread.length) {
      blocking.push(`${label}: ${refusalFor(unread.length ? unread : read.problems).replace("before it can be saved", "before it can go")}`);
      continue;
    }
    const found = renderEmail(read.document, { ...ctx, values, show: "every", ...(t.subject.trim() ? { subject: t.subject } : {}) }).findings;
    const fixes = mustFix(found).filter((f) => f.rule !== "address.missing");
    if (fixes.length) blocking.push(`${label}: ${refusalFor(fixes).replace("before it can be saved", "before it can go")}`);
    for (const f of found) if (f.level === "advice" && f.rule !== "address.missing") advice.push(`${label}: ${f.where ? `${f.where}: ` : ""}${f.sentence}`);
    const areas = await runEmailChecks(db, { kind: "campaign", id: campaign.id, document: read.document, subject: t.subject, audience: await audienceRules(db, campaign), conditions: await conditionRules(db, read.document) });
    blocking.push(...areas.blocking.map((b) => `${label}: ${b}`));
    advice.push(...areas.advice.map((a) => `${label}: ${a}`));
  }

  let conditions: WhoSees[] = [];
  if (document?.settings.conditions?.length && audience && campaign.topicId) {
    const where = await audienceOf(db, campaign);
    if (!refused(where)) conditions = await whoSeesWhat(db, where.topic.id, sql`${where.where} AND (${WHY_LEFT_OUT}) IS NULL`, document, now);
  }

  const allowance = await dailyAllowance(db, now);
  // In a test of who it comes from any version may go to everyone, so the version whose domain spreads it longest is
  // the one said.
  let spread: CampaignCheck["spread"] = null;
  if (audience && senderRow) {
    const versionSenders = versioned?.what === "sender" ? [versioned.b?.senderId, ...(versioned.versions === 3 ? [versioned.c?.senderId] : [])] : [];
    const domainIds = new Set([senderRow.domainId]);
    for (const id of versionSenders) {
      const row = id ? await senderOf(db, id) : null;
      if (row) domainIds.add(row.domainId);
    }
    for (const domainId of domainIds) {
      const s = await domainSpread(db, domainId, audience.receive, allowance, now);
      if (s && (!spread || s.days.length > spread.days.length)) spread = s;
    }
  }
  if (spread) advice.push(spreadWords(spread));
  else if (audience && audience.receive > allowance.left) {
    const later = audience.receive - allowance.left;
    advice.push(
      `${allowance.left > 0 ? `Today's limit lets ${messages(allowance.left)} go now` : "Today's limit is used up"}; the other ${messages(later)} go from midnight UTC, ${messages(allowance.limit)} a day. A person who can manage ${HEAD.name} can raise the limit on Settings, Sending.`,
    );
  }
  const cap = await frequencyCap(db);
  const asked = sendAt !== undefined ? sendAt : campaign.state === "scheduled" ? campaign.scheduledAt : campaign.state === "waiting" ? campaign.askedFor : null;
  const later = asked !== null && asked.getTime() > now.getTime();
  const at = later ? asked : now;
  let reach: CampaignReach | null = null;
  if (audience) {
    const { ids, held, clearAt } = await capHeld(db, campaign, audience.receive, cap, at);
    const willReceive = audience.receive - held;
    const atOnce = campaign.sendTiming !== "person_hour" && !campaign.subjectTest && !spread && willReceive <= allowance.left;
    const exact = !later && atOnce && !(ids && (await mailOnItsWay(db, ids, campaign.id, now)));
    reach = { at, exact, willReceive, heldBack: { ...audience.byReason, ...(held ? { capped: held } : {}) }, allClearAt: clearAt };
    if (cap && campaign.pastCap && audience.receive > 0) advice.push("Goes even to people at the frequency cap: each copy still counts towards it.");
    if (cap && held) advice.unshift(cappedWords(reach, audience.receive, cap, later));
  }
  return {
    blocking,
    advice,
    findings,
    sender: senderRow && { id: senderRow.id, name: senderRow.name, email: senderRow.email, domain: senderRow.domain, domainStatus: senderRow.domainStatus },
    allowance,
    audience,
    reach,
    mailOn,
    addressSet,
    conditions,
    frequencyCap: cap,
    spread,
  };
}

async function audienceRules(db: DbOrTx, campaign: CampaignRow): Promise<EmailCheckInput["audience"]> {
  const view = await viewCampaign(db, campaign.id);
  const words = view ? audienceWords(view) : "";
  const frozen = campaign.frozen?.audience;
  if (frozen) return { rules: frozen.kind === "segment" && frozen.rules ? [frozen.rules] : [], words };
  if (campaign.audience !== "segment" || !campaign.segmentId) return { rules: [], words };
  const [row] = await db.select({ rules: segments.rules }).from(segments).where(eq(segments.id, campaign.segmentId)).limit(1);
  const read = row ? readRules(row.rules) : null;
  return { rules: read && !("error" in read) ? [read.rules] : [], words };
}

export function blockedSentence(check: Pick<CampaignCheck, "blocking">): string | null {
  const [first, ...rest] = check.blocking;
  if (!first) return null;
  return rest.length ? `${first} (and ${rest.length} more thing${rest.length === 1 ? "" : "s"} to fix before it can go)` : first;
}

/** States in which a campaign still uses its segment and topic: its audience is not settled yet. */
export const LIVE_STATES: readonly CampaignState[] = ["draft", "waiting", "scheduled", "sending", "paused"];

/** What a campaign that waited for a person becomes when it goes back to draft: its ask forgotten. */
export const BACK_TO_DRAFT = { state: "draft", askedBy: null, askedAt: null, askedFor: null, askNote: null } as const;

/**
 * The campaign, by name, that holds this segment or topic in one of these states (the most recently changed when there
 * are several), or null: what a refusal to change or archive it names.
 */
export async function campaignHolding(dbx: DbOrTx, of: { segmentId: string } | { topicId: string }, states: readonly CampaignState[] = LIVE_STATES): Promise<{ name: string; state: CampaignState } | null> {
  const [row] = await dbx
    .select({ name: campaigns.name, state: campaigns.state })
    .from(campaigns)
    .where(and("segmentId" in of ? eq(campaigns.segmentId, of.segmentId) : eq(campaigns.topicId, of.topicId), inArray(campaigns.state, [...states]), onlyCampaigns()))
    .orderBy(desc(campaigns.updatedAt))
    .limit(1);
  return row ?? null;
}

/** States in which a campaign has been let go, or asked to be: what it reaches must be what was approved. */
export const APPROVED_STATES: readonly CampaignState[] = ["waiting", "scheduled", "sending", "paused"];

export async function senderDomainStatus(
  dbx: DbOrTx,
  domainId: string,
): Promise<{ status: DomainStatus; removed: boolean; domain: string; failsInRow: number; checks: DomainCheck | null } | null> {
  const [row] = await dbx
    .select({ status: sendingDomains.status, removedAt: sendingDomains.removedAt, domain: sendingDomains.domain, failsInRow: sendingDomains.failsInRow, checks: sendingDomains.checks })
    .from(sendingDomains)
    .where(eq(sendingDomains.id, domainId))
    .limit(1);
  return row ? { status: row.status, removed: row.removedAt !== null, domain: row.domain, failsInRow: row.failsInRow, checks: row.checks } : null;
}
