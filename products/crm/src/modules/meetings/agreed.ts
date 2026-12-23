import { createHash } from "node:crypto";
import { and, desc, eq, inArray, sql as dsql } from "drizzle-orm";
import { originFor } from "@codefox/shared/apps/registry.ts";
import { actionItemsRead } from "@codefox/shared/suite/app-messages.ts";
import { askPeer } from "@codefox/shared/suite/call.ts";
import { closeOfBusinessIn } from "@/common/business-days";
import { arcticWebhookSecrets } from "@/config/env";
import type { Db, DbOrTx } from "@/db/client";
import { activities, tasks, webhookDeliveries } from "@/db/schema";
import { arcticDisplayUrl, arcticMeetingLinkFromPayload } from "@/lib/arctic-display";
import { normalizeArcticMeeting } from "@/modules/capture/arctic-webhook";
import { actionItemOwners } from "@/modules/capture/service";
import type { RecallMeeting } from "@/modules/capture/validation";
import { activeUserByEmail } from "@/modules/leads/meeting-moves";
import { createTask } from "@/modules/tasks/service";

/**
 * As they stand in Arctic when it answers (`action_item.read`, ticks included), else as last received:
 * never copied into tasks on arrival, since copies drift. One button makes a task from one item. What the
 * client took on is theirs, listed and never a task of ours.
 */
export type AgreedItem = {
  /** A hash of its words, the same from Arctic and from the stored copy. */
  key: string;
  text: string;
  owner: string | null;
  /** The client's own: no task is offered for it. */
  theirs: boolean;
  /** When the notes name one person who works here. */
  colleague: { id: string; name: string | null } | null;
  /** Ticked in Arctic; null when shown as last received, which carries no ticks. */
  done: boolean | null;
  due: string | null;
  /** The task a person made from it, while that task still exists. */
  task: { id: string; done: boolean } | null;
  /** From an older meeting whose items were all made tasks on arrival. */
  taskedOnArrival: boolean;
  /** On a work board already, where it is finished: no task is offered beside it. */
  onBoard: boolean;
};

export type AgreedOn = { dealId: string } | { contactId: string };

export type AgreedMeeting = {
  meetingId: string;
  title: string;
  at: Date;
  /** `arctic`: as it stands there now. `received`: as it arrived with the meeting. */
  source: "arctic" | "received";
  arcticUrl: string | null;
  contactId: string | null;
  guests: string[];
  followedUp: { at: string; to: string } | null;
  items: AgreedItem[];
};

/** Newest first. */
const MAX_MEETINGS = 5;
/** Longer than this and the items are shown as last received: the page is not held for Arctic. */
const READ_TIMEOUT_MS = 2_500;

type Options = { fetchImpl?: typeof fetch };
type Item = { text: string; owner: string | null; ownerEmail: string | null; done: boolean | null; due: string | null; onBoard?: boolean };

const plain = (text: string) => text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").replace(/[\s.!?;:,]+$/, "").trim();

/** A hash of its words, a repeat numbered (`_2`), so a key names one item of one meeting. */
export function itemKeys(items: readonly { text: string }[]): string[] {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const base = createHash("sha256").update(plain(item.text)).digest("hex").slice(0, 12);
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base}_${n}`;
  });
}

function arcticPeer(): { origin: string; secret: string } | null {
  const origin = originFor("recall", process.env);
  const secret = arcticWebhookSecrets()[0];
  return origin && secret ? { origin, secret } : null;
}

async function liveItems(meetingIds: string[], opts: Options): Promise<Map<string, Item[]>> {
  const peer = arcticPeer();
  if (!peer || meetingIds.length === 0) return new Map();
  const result = await askPeer(actionItemsRead, { meetingIds }, { from: "fennec", to: "recall", peer, timeoutMs: READ_TIMEOUT_MS, fetchImpl: opts.fetchImpl });
  return result.ok ? new Map(result.data.meetings.map((m) => [m.meetingId, m.items])) : new Map();
}

/** From the delivery Fennec stored; null once Arctic withdrew it or the copy cannot be read. */
async function received(db: DbOrTx, meetingId: string): Promise<RecallMeeting | null> {
  const [row] = await db
    .select({ payload: webhookDeliveries.payload })
    .from(webhookDeliveries)
    .where(and(eq(webhookDeliveries.source, "recall"), eq(webhookDeliveries.idempotencyKey, `recall:${meetingId}`)))
    .limit(1);
  if (!row) return null;
  try {
    return normalizeArcticMeeting(row.payload);
  } catch {
    return null;
  }
}

/** Empty when there are none, or none of them agreed anything. */
export async function meetingsAgreed(db: DbOrTx, on: AgreedOn, opts: Options = {}): Promise<AgreedMeeting[]> {
  const rows = await db
    .select({ title: activities.title, at: activities.occurredAt, payload: activities.payload, contactId: activities.contactId })
    .from(activities)
    .where(and("dealId" in on ? eq(activities.dealId, on.dealId) : eq(activities.contactId, on.contactId), eq(activities.kind, "meeting"), dsql`${activities.payload}->>'source' = 'recall'`))
    .orderBy(desc(activities.occurredAt))
    .limit(MAX_MEETINGS * 4);
  // One meeting is one activity per matched person: the deal's card says it once.
  const byMeeting = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    const id = (row.payload as { recallMeetingId?: unknown } | null)?.recallMeetingId;
    if (typeof id === "string" && id && !byMeeting.has(id) && byMeeting.size < MAX_MEETINGS) byMeeting.set(id, row);
  }
  if (byMeeting.size === 0) return [];

  const live = await liveItems([...byMeeting.keys()], opts);
  const arcticOrigin = originFor("recall", process.env);
  const out: AgreedMeeting[] = [];
  for (const [meetingId, row] of byMeeting) {
    const payload = (row.payload ?? {}) as { actionItemsTasked?: unknown; itemTasks?: unknown; followUp?: { at?: unknown; to?: unknown } };
    const stored = await received(db, meetingId);
    const fromArctic = live.get(meetingId);
    const items: Item[] =
      fromArctic ?? (stored?.summary?.actionItems ?? []).map((a) => ({ text: a.text, owner: a.owner ?? null, ownerEmail: null, done: null, due: null }));
    if (items.length === 0) continue;

    const attendees = stored?.attendees ?? [];
    const whose = actionItemOwners(attendees);
    const made = payload.itemTasks && typeof payload.itemTasks === "object" ? (payload.itemTasks as Record<string, unknown>) : {};
    const madeIds = Object.values(made).filter((v): v is string => typeof v === "string");
    const madeTasks = madeIds.length
      ? await db.select({ id: tasks.id, completedAt: tasks.completedAt }).from(tasks).where(inArray(tasks.id, madeIds))
      : [];
    const keys = itemKeys(items);
    const agreed: AgreedItem[] = [];
    for (const [i, item] of items.entries()) {
      const email = item.ownerEmail?.toLowerCase() ?? null;
      const person = (email ? attendees.find((a) => a.email.toLowerCase() === email) : undefined) ?? whose(item.owner);
      const theirs = person?.external === true;
      const colleague = theirs ? null : await activeUserByEmail(db, person?.email ?? email);
      const task = madeTasks.find((t) => t.id === made[keys[i]!]);
      agreed.push({
        key: keys[i]!,
        text: item.text,
        owner: item.owner,
        theirs,
        colleague,
        done: item.done,
        due: item.due,
        task: task ? { id: task.id, done: task.completedAt !== null } : null,
        taskedOnArrival: !theirs && payload.actionItemsTasked === true,
        onBoard: item.onBoard === true,
      });
    }
    out.push({
      meetingId,
      title: (stored?.title ?? row.title ?? "").replace(/^Meeting — /, ""),
      at: row.at,
      source: fromArctic ? "arctic" : "received",
      arcticUrl: arcticMeetingLinkFromPayload(row.payload, arcticOrigin),
      contactId: row.contactId,
      guests: attendees.filter((a) => a.external === true).map((a) => a.email.toLowerCase()),
      followedUp: typeof payload.followUp?.at === "string" && typeof payload.followUp.to === "string" ? { at: payload.followUp.at, to: payload.followUp.to } : null,
      items: agreed,
    });
  }
  return out;
}

export type TaskFromItem = { ok: true; taskId: string; created: boolean } | { ok: false; error: "not_found" | "theirs" };

/**
 * For the colleague the meeting gave it to, else for the person who pressed, due in two business days. The
 * item is read again here, never taken from the page, and the client's own items are refused. Noted on the
 * meeting's entries under a lock, so a second press answers the task the first made while it still exists.
 */
export async function taskFromMeetingItem(
  db: Db,
  input: { on: AgreedOn; meetingId: string; key: string; actorUserId: string },
  opts: Options = {},
): Promise<TaskFromItem> {
  const meeting = (await meetingsAgreed(db, input.on, opts)).find((m) => m.meetingId === input.meetingId);
  const item = meeting?.items.find((i) => i.key === input.key);
  if (!meeting || !item) return { ok: false, error: "not_found" };
  if (item.theirs) return { ok: false, error: "theirs" };
  return db.transaction(async (tx) => {
    const ofMeeting = dsql`${activities.payload}->>'recallMeetingId' = ${input.meetingId}`;
    const entries = await tx.select({ id: activities.id, payload: activities.payload }).from(activities).where(ofMeeting).for("update");
    if (entries.length === 0) return { ok: false as const, error: "not_found" as const };
    const noted = entries.map((e) => (e.payload as { itemTasks?: Record<string, unknown> } | null)?.itemTasks?.[input.key]).find((v) => typeof v === "string");
    if (typeof noted === "string") {
      const [existing] = await tx.select({ id: tasks.id }).from(tasks).where(eq(tasks.id, noted)).limit(1);
      if (existing) return { ok: true as const, taskId: existing.id, created: false };
    }
    const taskId = await createTask(tx, {
      title: item.text.slice(0, 300),
      body: [
        `Action item from meeting "${meeting.title}"`,
        item.owner ? `Owner in meeting: ${item.owner}` : null,
        meeting.arcticUrl ? `Notes: ${arcticDisplayUrl(meeting.arcticUrl)}` : null,
      ]
        .filter(Boolean)
        .join("\n"),
      contactId: meeting.contactId,
      dealId: "dealId" in input.on ? input.on.dealId : null,
      ownerId: item.colleague?.id ?? input.actorUserId,
      createdBy: input.actorUserId,
      dueAt: closeOfBusinessIn(2, new Date()),
    });
    await tx
      .update(activities)
      .set({
        payload: dsql`jsonb_set(coalesce(${activities.payload}, '{}'::jsonb), '{itemTasks}', coalesce(${activities.payload}->'itemTasks', '{}'::jsonb) || jsonb_build_object(${input.key}::text, ${taskId}::text))`,
      })
      .where(ofMeeting);
    return { ok: true as const, taskId, created: true };
  });
}
