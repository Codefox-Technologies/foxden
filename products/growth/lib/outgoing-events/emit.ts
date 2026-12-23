import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import { writeAudit } from "@/lib/audit/write";
import { companyName } from "@/lib/company/name";
import { env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { destinationEventDays, destinationEvents, destinations } from "@/lib/db/schema";
import { eventsToday, queuePost } from "@/lib/destinations/posts";
import { tellManagers } from "@/lib/notifications/tell";
import { emitSuiteEvent } from "@/lib/suite-events/emit";
import { CATALOGUE, wordsOf, type DataOf, type EventType, type SubjectOf } from "./catalogue";
import { cappedNotice, SEE_IT } from "./words";

/**
 * The one way an event leaves Growth, in the transaction of the act, so an act that rolls back posts nothing. The
 * act's own reference makes a writer that runs twice queue one post; erasing the contact deletes the post while it
 * waits. An input its catalogue entry refuses never fails the person's act: it is logged (the type and the field,
 * never a value) and posts nothing. A destination past its day's limit counts the skip, and the managers are told
 * once that day.
 */

/** Null for an address put on the do-not-mail list by hand. */
export interface EventContact {
  id: string | null;
  email: string | null;
  fennecId?: string | null;
}

export interface EmitInput<T extends EventType> {
  /** The act's own reference with its kind, such as `fsu:<sign-up id>`: the same act queues one post per destination. */
  ref: string;
  subject: SubjectOf<T>;
  data: DataOf<T>;
  contact?: EventContact | null;
  by?: string | null;
  now?: Date;
}

export function eventBody<T extends EventType>(
  type: T,
  input: { subject: SubjectOf<T>; data: DataOf<T>; contact?: EventContact | null; test?: boolean },
  carriesEmail: boolean,
  base: string = env().BASE_URL,
): { body: Record<string, unknown>; who: string | null; link: string } {
  const entry = CATALOGUE[type];
  const c = input.contact ?? null;
  const who = entry.person === "yes" && carriesEmail && c?.email ? c.email : null;
  const contact =
    entry.person === "id"
      ? c?.id
        ? { id: c.id }
        : null
      : entry.person === "yes" && (c?.id || who)
        ? { id: c?.id ?? null, fennec_id: c?.fennecId ?? null, ...(who ? { email: who } : {}) }
        : null;
  const link = `${base}${(entry.link as (s: unknown, c: string | null) => string)(input.subject, c?.id ?? null)}`;
  return { body: { v: entry.v, test: input.test === true, ...(contact ? { contact } : {}), subject: input.subject, data: input.data, link }, who, link };
}

export const emitGrowthEvent = <T extends EventType>(tx: DbOrTx, type: T, input: EmitInput<T>): Promise<number> => emitGrowthEvents(tx, type, [input]);

export async function emitGrowthEvents<T extends EventType>(tx: DbOrTx, type: T, inputs: readonly EmitInput<T>[]): Promise<number> {
  const entry = CATALOGUE[type];
  const valid = inputs.filter((input) => {
    const subject = entry.subjectSchema.safeParse(input.subject);
    const data = entry.dataSchema.safeParse(input.data);
    if (subject.success && data.success) return true;
    const issue = (!subject.success ? subject.error : !data.success ? data.error : null)?.issues[0];
    console.error(`outgoing events: ${type} refused its ${!subject.success ? "subject" : "data"} at ${issue?.path.join(".") || "(top)"}; nothing posted`);
    return false;
  });
  if (valid.length === 0) return 0;
  // Ids only, whatever the destinations chose.
  if ("suite" in entry && entry.suite) for (const input of valid) await toSuite(tx, type, input);

  const chosen = await chosenFor(tx, [type]);
  if (chosen.length === 0) return 0;

  const footer = await companyName(tx);
  let queued = 0;
  // Counted here and written once at the end: the act takes the day's row once, last, not once per skipped event.
  const skips = new Map<string, { dest: (typeof chosen)[number]; now: Date; n: number }>();
  for (const dest of chosen) {
    if (dest.kind !== "webhook" && entry.kinds !== "all") continue;
    const day = (valid[0]!.now ?? new Date()).toISOString().slice(0, 10);
    let today = await eventsToday(tx, dest.id, valid[0]!.now ?? new Date(), dest.cap);
    for (const input of valid) {
      const now = input.now ?? new Date();
      const { body, who, link } = eventBody(type, input, dest.carriesEmail);
      const line = (entry.line as (d: unknown, who: string | null) => string)(input.data, who);
      const result = await queuePost(
        tx,
        {
          destinationId: dest.id,
          source: "event",
          eventType: type,
          summary: wordsOf(type).label,
          message: { lines: [line], link: { label: SEE_IT, url: link }, footer, data: body },
          by: input.by ?? null,
          eventRef: input.ref,
          contactId: entry.person === "yes" ? (input.contact?.id ?? null) : null,
          // Counted once for the batch; a batch that crosses midnight counts again from the new day.
          countedToday: now.toISOString().slice(0, 10) === day ? today : undefined,
        },
        now,
      );
      if ("postId" in result) {
        queued++;
        today++;
      } else if (result.skipped === "cap") {
        const key = `${dest.id}:${now.toISOString().slice(0, 10)}`;
        const seen = skips.get(key);
        if (seen) seen.n++;
        else skips.set(key, { dest, now, n: 1 });
      }
    }
  }
  for (const s of skips.values()) await countSkipped(tx, s.dest, s.now, s.n);
  return queued;
}

/** Ids and enum facts, never an address, a name or words. */
async function toSuite<T extends EventType>(tx: DbOrTx, type: T, input: EmitInput<T>): Promise<void> {
  const s = input.subject as Record<string, unknown>;
  const d = input.data as Record<string, unknown>;
  if (type === "growth.form.signed_up" && input.contact?.id) {
    await emitSuiteEvent(tx, { ref: input.ref, type, subject: { signupId: String(s.signup_id), formId: String(s.form_id), contactId: input.contact.id }, data: { state: d.state as "confirmed" | "pending" } });
  } else if (type === "growth.campaign.sent") {
    await emitSuiteEvent(tx, { ref: input.ref, type, subject: { campaignId: String(s.campaign_id) }, data: { handed: Number(d.handed) } });
  } else if (type === "growth.post.published") {
    await emitSuiteEvent(tx, { ref: input.ref, type, subject: { postId: String(s.post_id) }, data: { networks: (d.networks as Array<{ network: string }>).map((n) => n.network) } });
  } else if (type === "growth.outreach.replied" && input.contact?.id) {
    await emitSuiteEvent(tx, { ref: input.ref, type, subject: { enrolmentId: String(s.enrolment_id), sequenceId: String(s.sequence_id), contactId: input.contact.id }, data: {} });
  }
}

/** Oldest id first. */
export async function chosenFor(dbx: DbOrTx, types: readonly EventType[]) {
  return dbx
    .selectDistinct({ id: destinations.id, kind: destinations.kind, name: destinations.name, carriesEmail: destinations.carriesEmail, cap: destinations.eventDailyCap })
    .from(destinationEvents)
    .innerJoin(destinations, eq(destinations.id, destinationEvents.destinationId))
    .where(and(inArray(destinationEvents.eventType, [...types]), ne(destinations.state, "off")))
    .orderBy(asc(destinations.id));
}

/**
 * One act's events skipped past a destination's day's limit; on the day's first the managers are told. In a savepoint
 * of its own: a lock or deadlock here never fails the person's act.
 */
async function countSkipped(tx: DbOrTx, dest: { id: string; name: string; cap: number }, now: Date, n: number): Promise<void> {
  const day = now.toISOString().slice(0, 10);
  try {
    await tx.transaction(async (sp) => {
      const [row] = await sp
        .insert(destinationEventDays)
        .values({ destinationId: dest.id, day, skipped: n })
        .onConflictDoUpdate({ target: [destinationEventDays.destinationId, destinationEventDays.day], set: { skipped: sql`${destinationEventDays.skipped} + ${n}` } })
        .returning({ skipped: destinationEventDays.skipped });
      // The day's first skips: the row holds this act's alone.
      if (row?.skipped !== n) return;
      await writeAudit(sp, { actor: { type: "system" }, action: "destination.events_capped", targetType: "destination", targetId: dest.id, meta: { cap: dest.cap } });
      await tellManagers(sp, { topic: "trouble", tone: "warning", title: cappedNotice(dest.name, dest.cap), href: `/settings/connections/${dest.id}`, groupKey: `destination-cap:${dest.id}:${day}` });
    });
  } catch (err) {
    console.error(`outgoing events: the day's skip for ${dest.id} was not counted (${(err as { code?: string }).code ?? "error"})`);
  }
}
