import { and, eq, gte, inArray, isNull, sql as dsql } from "drizzle-orm";
import { isWithinBusinessHours, nextSendWindow } from "@/common/business-days";
import { businessTimeZone, env, features } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { activities, contacts, dealPapers, deals, pipelines, users, webhookDeliveries } from "@/db/schema";
import { activeUserIdByEmail } from "@/modules/auth/members";
import { blockedNumbers } from "@/modules/calls/blocked-numbers";
import { callableNumbers } from "@/modules/calls/click-to-call";
import { enqueueJob } from "@/modules/jobs/service";
import { notifyUsers, type PushPayload } from "@/modules/notifications/service";
import { staffMail, subjectLine } from "@/modules/messaging/layout";
import { sendAlertMail } from "@/modules/portal/mail";
import { getSettings } from "@/modules/settings/registry";
import { catalogue } from "@/common/catalogue";
import { DEFAULT_LEAD_NOUN } from "@/modules/leads/noun";
import { paperKindLabel } from "@/modules/paper/kinds";
import { thePaper } from "@/modules/paper/quote-kind";
import { isRingingRow, isRoomKey, viewKeysOf } from "./read";
import { dateLocale } from "@/common/date-format";

/**
 * Whether a view becomes a pop-up is decided here and recorded on its timeline line (`payload.push`). It
 * is a job, not an inline `notifyUsers`: the outbox key is the once-ever rule, and everything that can
 * change (the switch, the deal, the signature, the hour) is read at send time.
 */

const VIEW_PUSH_TTL_SECONDS = 30 * 60;

/** How far back the morning summary looks for views that waited for it. */
const BRIEF_LOOKBACK_MS = 4 * 86_400_000;

type PushOutcome =
  /** The switch was off; nobody was told. */
  | "off"
  /** The deal was already won or lost. */
  | "closed"
  /** Signed, declined, voided or expired before it could be sent. */
  | "settled"
  /** Outside working hours: held for the next morning's summary. */
  | "quiet_hours"
  /** VAPID keys are not configured — this instance cannot push at all. */
  | "unavailable"
  /** No owner, nobody active named for unowned deals, and no active admin. */
  | "no_one"
  /** Sent to people with no device subscribed; nobody saw it. */
  | "unreachable"
  | "sent"
  /** Went out in the morning summary. */
  | "briefed";

interface ViewRow {
  id: string;
  occurredAt: Date;
  who: string;
  documentTitle: string;
  documentId: string;
  recipientId: string;
  paperId: string | null;
  /** `nda` / `sow` when it is paper Fennec drew. */
  paperKind: string | null;
  contactId: string | null;
  dealId: string | null;
  /** What was already decided for it, if anything. */
  push: string | null;
  canCall: boolean;
}

const words = () => catalogue("popups", { leadNoun: DEFAULT_LEAD_NOUN });

interface PushView {
  /** The view's timeline line, which makes a Call button's link one-use. */
  viewId: string;
  who: string;
  documentTitle: string;
  viewedAt: Date;
  dealId: string;
  documentId: string;
  recipientId: string;
  contactId: string | null;
  /** Whether the person has a number that may be rung (and is not Do-Not-Call). */
  canCall: boolean;
}

/**
 * A tap lands on the deal. The button lands on the same page told to dial; `dial` carries the view's id,
 * so the page can refuse to ring twice for one notification.
 */
function callParts(view: PushView): Pick<PushPayload, "url" | "actions"> & { tail: string } {
  const deal = `/deals/${view.dealId}`;
  if (!view.canCall || !view.contactId) return { url: deal, tail: "" };
  const here = `${deal}?call=${view.contactId}`;
  const t = words();
  return {
    url: here,
    actions: [{ action: "call", title: t("call"), url: `${here}&dial=${view.viewId}` }],
    tail: ` ${t("tapToCall")}`,
  };
}

/** Measured from Corsac's own timestamp, never from when the delivery came in. */
export function elapsedPhrase(viewedAt: Date, now: Date): string {
  const t = words();
  const minutes = Math.max(0, Math.floor((now.getTime() - viewedAt.getTime()) / 60_000));
  if (minutes < 2) return t("justNow");
  if (minutes < 60) return t("minutesAgo", { n: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours === 1 ? t("anHourAgo") : t("hoursAgo", { n: hours });
  const days = Math.floor(hours / 24);
  return days === 1 ? t("yesterday") : t("daysAgo", { n: days });
}

/** Nothing that looks like an address may reach a lock screen, even in a title somebody typed. */
function lockScreenSafe(text: string): string {
  return text.replace(/[^\s@<>()]+@[^\s@<>()]+/g, "…").trim();
}

/** A name, a title and an elapsed time only: no address, no IP, nothing about what they looked at. */
export function viewPushCopy(view: PushView, now: Date): PushPayload {
  const { tail, ...call } = callParts(view);
  const t = words();
  return {
    title: lockScreenSafe(t("viewTitle", { who: view.who, document: view.documentTitle })),
    body: `${t("viewBody", { elapsed: elapsedPhrase(view.viewedAt, now) })}${tail}`,
    tag: `corsac-view:${view.documentId}:${view.recipientId}`,
    ...call,
  };
}

export function briefPushCopy(views: PushView[], zone: string = businessTimeZone()): PushPayload {
  const [first] = views;
  if (!first) throw new Error("briefPushCopy needs at least one view");
  const t = words();
  const at = (d: Date) =>
    d.toLocaleString("en-GB", { timeZone: zone, weekday: "short", hour: "2-digit", minute: "2-digit" });
  if (views.length === 1) {
    const { tail, ...call } = callParts(first);
    return {
      title: lockScreenSafe(t("viewTitle", { who: first.who, document: first.documentTitle })),
      body: `${t("viewBriefBody", { at: at(first.viewedAt) })}${tail}`,
      tag: `corsac-view:${first.documentId}:${first.recipientId}`,
      ...call,
    };
  }
  const names = [...new Set(views.map((v) => v.who))];
  const shown = names.slice(0, 2).join(", ");
  const listed = names.length > 2 ? t("viewBriefMore", { names: shown, more: names.length - 2 }) : shown;
  return {
    title: t("viewBriefTitle", { count: views.length }),
    body: lockScreenSafe(t("viewBriefNames", { names: listed })),
    url: `/deals/${first.dealId}`,
    tag: "corsac-view-brief",
  };
}

/**
 * Off means off at the moment the view arrived: that view never rings, even if the pop-ups are switched on
 * a minute later.
 */
export async function queueViewPush(
  tx: DbOrTx,
  input: { activityId: string; documentId: string; recipientId: string; dealOpen: boolean },
): Promise<void> {
  if (!input.dealOpen) return markPush(tx, input.activityId, "closed");
  if (!(await getSettings(tx)).corsacViewPush) return markPush(tx, input.activityId, "off");
  // The key is the promise: one pop-up per recipient per document, ever, even if a delivery is processed
  // twice.
  await enqueueJob(
    tx,
    "corsac.view_push",
    { activityId: input.activityId },
    { idempotencyKey: `corsac-view-push:${input.documentId}:${input.recipientId}` },
  );
}

export async function sendViewPush(tx: DbOrTx, activityId: string, now = new Date()): Promise<PushOutcome | null> {
  const view = await viewRow(tx, activityId);
  if (!view?.dealId) return null;
  // The pop-up and this mark commit together, but the job is marked done after that commit, so a worker that
  // dies in between runs this again.
  if (view.push) return null;

  const stop = await decide(tx, view, { now, workingHoursOnly: true });
  if (stop) {
    await markPush(tx, view.id, stop);
    if (stop === "quiet_hours") await queueBrief(tx, now);
    return stop;
  }
  const targets = await viewTarget(tx, view.dealId);
  if (targets.length === 0) {
    await markPush(tx, view.id, "no_one");
    return "no_one";
  }
  // High urgency, or a sleeping phone holds the push past the minutes this exists for.
  const devices = await notifyUsers(tx, targets, viewPushCopy(pushView(view), now), {
    ttlSeconds: VIEW_PUSH_TTL_SECONDS,
    urgency: "high",
  });
  const outcome: PushOutcome = devices > 0 ? "sent" : "unreachable";
  await markPush(tx, view.id, outcome, { pushedAt: now.toISOString() });
  return outcome;
}

/** Null means send it. The morning summary asks the same questions except the hour. */
async function decide(
  tx: DbOrTx,
  view: ViewRow,
  opts: { now: Date; workingHoursOnly: boolean },
): Promise<PushOutcome | null> {
  if (!(await getSettings(tx)).corsacViewPush) return "off";
  const [deal] = await tx.select({ status: deals.status }).from(deals).where(eq(deals.id, view.dealId!)).limit(1);
  if (!deal || deal.status !== "open") return "closed";
  if (await documentSettled(tx, view)) return "settled";
  // After the signed check, so a document signed overnight never reaches the morning summary either.
  if (opts.workingHoursOnly && !isWithinBusinessHours(opts.now)) return "quiet_hours";
  if (!features.push()) return "unavailable";
  return null;
}

/**
 * A document can be signed between the view and its delivery, and chasing a signed one looks careless, so
 * this checks before anything is sent: Fennec's own paper row, the suite's `document.completed` delivery,
 * any settling event from Corsac's public webhook, and, for Fennec's own paper only (the one kind its API
 * key can read), Corsac itself. A Corsac that does not answer is no reason to stay silent: it falls back
 * to what Fennec knows.
 */
export async function documentSettled(
  tx: DbOrTx,
  view: { documentId: string; recipientId: string; paperId: string | null },
): Promise<boolean> {
  // Nothing settles a room's visit but the deal itself.
  if (isRoomKey(view.documentId)) return false;
  const [paper] = await tx
    .select({ status: dealPapers.status })
    .from(dealPapers)
    .where(eq(dealPapers.corsacDocumentId, view.documentId))
    .limit(1);
  if (paper && ["completed", "declined", "voided", "expired"].includes(paper.status)) return true;

  const doc = view.documentId;
  const rcp = view.recipientId;
  const [event] = await tx
    .select({ id: webhookDeliveries.id })
    .from(webhookDeliveries)
    .where(
      dsql`(${webhookDeliveries.source} = 'corsac' AND ${webhookDeliveries.idempotencyKey} = ${`corsac:${doc}`})
        OR (${webhookDeliveries.source} = 'corsac_activity' AND ${webhookDeliveries.idempotencyKey} IN (
          ${`corsac-recipient.signed:${doc}:${rcp}`},
          ${`corsac-recipient.declined:${doc}:${rcp}`},
          ${`corsac-document.completed:${doc}:document`},
          ${`corsac-document.declined:${doc}:document`},
          ${`corsac-document.voided:${doc}:document`},
          ${`corsac-document.expired:${doc}:document`}))`,
    )
    .limit(1);
  if (event) return true;

  if (paper && features.corsacPaper()) {
    const { getDocument } = await import("@/modules/integrations/corsac/client");
    const live = await getDocument(doc);
    if (live.ok) {
      if (live.value.status !== "pending") return true;
      const them = live.value.recipients.find((r) => r.id === rcp);
      if (them?.completedAt || them?.declinedAt) return true;
    }
  }
  return false;
}

/**
 * The deal's owner, or every active admin when it has none, its owner is disabled, or the agent owns it.
 * Empty means there is nobody to tell. `unowned` is a sign-in email that hears about an unowned deal
 * instead of the admins, while it names somebody active; only a view passes one (`viewTarget`).
 */
export async function dealTarget(tx: DbOrTx, dealId: string, unowned = ""): Promise<string[]> {
  const [row] = await tx
    .select({ ownerId: deals.ownerId, disabledAt: users.disabledAt, kind: users.kind })
    .from(deals)
    .leftJoin(users, eq(users.id, deals.ownerId))
    .where(eq(deals.id, dealId))
    .limit(1);
  if (row?.ownerId && !row.disabledAt && row.kind === "person") return [row.ownerId];
  const named = await activeUserIdByEmail(tx, unowned);
  if (named) return [named];
  const admins = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.role, "admin"), isNull(users.disabledAt), eq(users.kind, "person")));
  return admins.map((a) => a.id);
}

/**
 * An open on an unowned deal goes to the person `corsac_view_push_unowned` names, or to the admins while
 * it is blank or names somebody who has left. The pop-up, the summary, the email and the Call button's
 * guard all ask this. The guard asks when the button is pressed, so it admits whoever the pop-up would go
 * to now.
 */
export async function viewTarget(tx: DbOrTx, dealId: string): Promise<string[]> {
  return dealTarget(tx, dealId, (await getSettings(tx)).corsacViewPushUnowned);
}

/** The key is the working-hours window, so a night with three opens is one run, and one pop-up per person. */
async function queueBrief(tx: DbOrTx, now: Date): Promise<void> {
  const runAt = nextSendWindow(now);
  await enqueueJob(
    tx,
    "corsac.view_brief",
    {},
    { idempotencyKey: `corsac-view-brief:${Math.floor(runAt.getTime() / 3_600_000)}`, runAt },
  );
}

/**
 * Each view is checked again (a document signed overnight drops out). Gathered per person: a second
 * summary would replace the first on their phone.
 */
export async function sendViewBrief(tx: DbOrTx, now = new Date()): Promise<number> {
  const waiting = await tx
    .select({ id: activities.id })
    .from(activities)
    .where(
      and(
        isRingingRow(),
        dsql`${activities.payload}->>'push' = 'quiet_hours'`,
        gte(activities.occurredAt, new Date(now.getTime() - BRIEF_LOOKBACK_MS)),
      ),
    );

  const perPerson = new Map<string, ViewRow[]>();
  const waited: ViewRow[] = [];
  for (const { id } of waiting) {
    const view = await viewRow(tx, id);
    if (!view?.dealId) continue;
    const stop = await decide(tx, view, { now, workingHoursOnly: false });
    if (stop) {
      await markPush(tx, view.id, stop);
      continue;
    }
    const targets = await viewTarget(tx, view.dealId);
    if (targets.length === 0) {
      await markPush(tx, view.id, "no_one");
      continue;
    }
    waited.push(view);
    for (const userId of targets) perPerson.set(userId, [...(perPerson.get(userId) ?? []), view]);
  }

  // A view counts as briefed if its summary reached anybody's phone.
  const reached = new Set<string>();
  let pushed = 0;
  for (const [userId, views] of perPerson) {
    views.sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime());
    const devices = await notifyUsers(tx, [userId], briefPushCopy(views.map(pushView)), {
      ttlSeconds: VIEW_PUSH_TTL_SECONDS,
    });
    if (devices === 0) continue;
    pushed += 1;
    for (const v of views) reached.add(v.id);
  }
  for (const v of waited) {
    await markPush(tx, v.id, reached.has(v.id) ? "briefed" : "unreachable", { pushedAt: now.toISOString() });
  }
  return pushed;
}

/**
 * Not the pop-up on another channel: it has its own setting (`document_open_email`), waits for no working
 * hours and does not care whether the pop-up is on. Same people (`viewTarget`), and keyed the same way:
 * one email per signer per document, ever. A view on a closed deal, or of a document made by hand, queues
 * nothing.
 */
export async function queueViewEmail(
  tx: DbOrTx,
  input: { activityId: string; documentId: string; recipientId: string; dealOpen: boolean; paperKind: string | null },
): Promise<void> {
  if (!input.dealOpen || !input.paperKind) return;
  if (!(await getSettings(tx)).documentOpenEmail.includes(input.paperKind)) return;
  await enqueueJob(
    tx,
    "corsac.view_email",
    { activityId: input.activityId },
    { idempotencyKey: `corsac-view-email:${input.documentId}:${input.recipientId}` },
  );
}

interface EmailView {
  who: string;
  /** The kind's word from its pipeline's list ("NDA"), not its key. */
  kind: string;
  dealTitle: string;
  viewedAt: Date;
  /** Absolute: the mail is opened outside Fennec. */
  dealUrl: string;
}

/**
 * Nothing else than who, which document, which opportunity and when: no address, no token, nothing about
 * what they read. It can be read hours later, so it names the moment, on the business clock and with its
 * zone.
 */
export function viewEmailCopy(
  view: EmailView,
  zone: string = businessTimeZone(),
): { subject: string; text: string; html: string } {
  const line = `${view.who} opened ${thePaper(view.kind)} for ${view.dealTitle}`;
  const day = view.viewedAt.toLocaleDateString(dateLocale(), { timeZone: zone, weekday: "short", day: "numeric", month: "short" });
  const time = view.viewedAt.toLocaleTimeString("en-GB", {
    timeZone: zone,
    hour: "2-digit",
    minute: "2-digit",
    timeZoneName: "short",
  });
  const sentence = `${line} on ${day} at ${time}.`;
  return {
    // A header, not markup: a CR or LF in the name Corsac sent would start a header of its own. `subjectLine`
    // collapses every control character to a space.
    subject: subjectLine(line),
    ...staffMail({ title: line, body: [sentence], action: { url: view.dealUrl, label: "View opportunity" } }),
  };
}

/** Returns what it decided, for the log; throws when the provider refused the mail. */
export async function sendViewEmail(
  db: DbOrTx,
  activityId: string,
): Promise<"sent" | "off" | "unavailable" | "closed" | "no_one" | null> {
  const view = await viewRow(db, activityId);
  if (!view?.dealId) return null;
  // Read again at send time: a kind taken off the setting since the view landed mails nobody.
  if (!view.paperKind || !(await getSettings(db)).documentOpenEmail.includes(view.paperKind)) return "off";
  // Not an outage: no retry would change it.
  if (!features.email()) return "unavailable";
  const [deal] = await db
    .select({ title: deals.title, status: deals.status, brandId: pipelines.brandId })
    .from(deals)
    .innerJoin(pipelines, eq(pipelines.id, deals.pipelineId))
    .where(eq(deals.id, view.dealId))
    .limit(1);
  if (!deal || deal.status !== "open") return "closed";
  const targets = await viewTarget(db, view.dealId);
  if (targets.length === 0) return "no_one";
  const to = await db.select({ email: users.email }).from(users).where(inArray(users.id, targets));
  const sent = await sendAlertMail(db, {
    // Sent as the brand the deal's pipeline belongs to.
    brandId: deal.brandId,
    // One mail to them all, so a retry repeats it for everybody or nobody.
    to: to.map((u) => u.email),
    ...viewEmailCopy({
      who: view.who,
      // The kind's own word, not its key.
      kind: await paperKindLabel(db, view.paperKind, view.dealId),
      dealTitle: deal.title,
      viewedAt: view.occurredAt,
      dealUrl: `${env().APP_ORIGIN.replace(/\/+$/, "")}/deals/${view.dealId}`,
    }),
  });
  // `sendAlertMail` answers false rather than throwing. Swallowed here, the job would be done for a mail
  // nobody received.
  if (!sent) throw new Error(`document-open email for ${activityId} was not accepted`);
  return "sent";
}

async function viewRow(tx: DbOrTx, activityId: string): Promise<ViewRow | null> {
  const [row] = await tx
    .select({
      id: activities.id,
      occurredAt: activities.occurredAt,
      title: activities.title,
      participants: activities.participants,
      payload: activities.payload,
      contactId: activities.contactId,
      dealId: activities.dealId,
      phone: contacts.phone,
      directPhone: contacts.directPhone,
      hqPhone: contacts.hqPhone,
      doNotCall: contacts.doNotCall,
    })
    .from(activities)
    .leftJoin(contacts, eq(contacts.id, activities.contactId))
    .where(and(eq(activities.id, activityId), isRingingRow()))
    .limit(1);
  if (!row) return null;
  const p = (row.payload ?? {}) as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === "string" && v ? v : null);
  const keys = viewKeysOf(p);
  return {
    id: row.id,
    occurredAt: row.occurredAt,
    who: row.participants?.[0] ?? "A signer",
    // A room's visit names the room, as a document's open names the document.
    documentTitle: text(p.documentTitle) ?? text(p.roomName) ?? "the document",
    documentId: keys.documentId,
    recipientId: keys.recipientId,
    paperId: text(p.paperId),
    paperKind: text(p.paperKind),
    contactId: row.contactId,
    dealId: row.dealId,
    push: text(p.push),
    canCall:
      callableNumbers({
        phone: row.phone,
        directPhone: row.directPhone,
        hqPhone: row.hqPhone,
        doNotCall: row.doNotCall ?? true,
      }, await blockedNumbers(tx, [row.phone, row.directPhone, row.hqPhone])).length > 0,
  };
}

function pushView(view: ViewRow): PushView {
  return {
    viewId: view.id,
    contactId: view.contactId,
    canCall: view.canCall,
    who: view.who,
    documentTitle: view.documentTitle,
    viewedAt: view.occurredAt,
    dealId: view.dealId!,
    documentId: view.documentId,
    recipientId: view.recipientId,
  };
}

async function markPush(
  tx: DbOrTx,
  activityId: string,
  outcome: PushOutcome,
  extra: Record<string, unknown> = {},
): Promise<void> {
  await tx
    .update(activities)
    .set({ payload: dsql`coalesce(${activities.payload}, '{}'::jsonb) || ${JSON.stringify({ push: outcome, ...extra })}::jsonb` })
    .where(eq(activities.id, activityId));
}
