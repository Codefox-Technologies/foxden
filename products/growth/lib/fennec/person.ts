import { and, desc, eq, inArray, isNull, notInArray, sql } from "drizzle-orm";
import { FENNEC_PERSON_MAX as MAX, type FennecPersonRequest, type FennecPersonResponse } from "@codefox/shared/contracts/growth-fennec.ts";
import { logAccessDecision } from "@codefox/shared/auth/grants.ts";
import { decideAccess } from "@/lib/access/feed";
import { topicStates } from "@/lib/audience/consent";
import { scopeOf } from "@/lib/audience/rules/scope";
import { suppressionOf } from "@/lib/audience/suppressions";
import { REASON_COPY } from "@/lib/audience/words";
import type { User } from "@/lib/auth/session";
import { contactEmails, type ContactEmail } from "@/lib/campaigns/overview";
import { RECIPIENT_STATE_COPY } from "@/lib/campaigns/words";
import { env } from "@/lib/config/env";
import type { Db, DbOrTx } from "@/lib/db/client";
import { contacts, enrolments, segments, sequences, sequenceVersions, users, type EnrolmentHeldBy, type EnrolmentStopReason, type OutreachEnrolmentState } from "@/lib/db/schema";
import { listJourneyPeople } from "@/lib/journeys/people";
import { dealConditions } from "@/lib/journeys/stages";
import { HELD_WORDS, STOP_REASON_WORDS } from "@/lib/outbound/words";
import { mayReadRevenue } from "@/lib/revenue/revenue";
import { PERSON_WORDS } from "./words";

/** A segment whose rules read Fennec's deals is named only for someone who may see revenue here. */
const NAME = 300;
const LIVE = ["waiting", "active", "paused"] as const;

export const growthUrl = (path: string): string => `${env().BASE_URL.replace(/\/+$/, "")}${path}`;

/** Null for anyone Foxden Admin does not let in. */
export async function fennecActor(dbx: DbOrTx, email: string): Promise<User | null> {
  const [user] = await dbx.select().from(users).where(sql`lower(${users.email}) = ${email.toLowerCase()}`).limit(1);
  return user && logAccessDecision(user.id, await decideAccess(user.id)) ? user : null;
}

export async function contactFromFennec(dbx: DbOrTx, fennecContactId: string) {
  const [row] = await dbx.select({ id: contacts.id, email: contacts.email }).from(contacts).where(and(eq(contacts.fennecContactId, fennecContactId), isNull(contacts.archivedAt))).limit(1);
  return row ?? null;
}

export function enrolmentWords(e: { state: OutreachEnrolmentState; heldBy: EnrolmentHeldBy | null; stopReason: EnrolmentStopReason | null }): string {
  if (e.state === "waiting") return e.heldBy === "ask" ? PERSON_WORDS.waitsForPerson : e.heldBy ? PERSON_WORDS.waits(HELD_WORDS[e.heldBy] ?? e.heldBy) : PERSON_WORDS.waiting;
  if (e.state === "stopped") return e.stopReason ? STOP_REASON_WORDS[e.stopReason] : PERSON_WORDS.stopped;
  return PERSON_WORDS[e.state];
}

function emailWords(e: ContactEmail): string {
  const did = [e.opens > 0 ? "opened" : null, e.clicks > 0 ? "clicked" : null, e.unsubscribedAt ? "unsubscribed" : null].filter(Boolean);
  return [RECIPIENT_STATE_COPY[e.state].label, ...did].join(", ");
}

/** Every segment's WHERE asked of the one contact in one read. */
async function segmentsOf(dbx: DbOrTx, contactId: string, actor: User | null): Promise<Array<{ name: string; url: string }>> {
  const revenue = actor ? await mayReadRevenue(dbx, actor) : false;
  const rows = await dbx.select().from(segments).where(isNull(segments.archivedAt)).orderBy(desc(segments.updatedAt), desc(segments.id)).limit(200);
  const asked = rows.flatMap((row) => {
    if (!revenue && dealConditions(row.rules).size > 0) return [];
    const where = scopeOf(row);
    return "error" in where ? [] : [{ row, where }];
  });
  if (!asked.length) return [];
  const held = (await dbx.execute(sql`${sql.join(asked.map((a) => sql`SELECT ${a.row.id}::text AS id FROM contacts c WHERE c.id = ${contactId} AND (${a.where})`), sql` UNION ALL `)}`)) as unknown as Array<{ id: string }>;
  const ids = new Set(held.map((h) => h.id));
  return asked.filter((a) => ids.has(a.row.id)).slice(0, MAX.segments).map((a) => ({ name: a.row.name.slice(0, NAME), url: growthUrl(`/segments/${a.row.id}`) }));
}

export async function personForFennec(db: Db, body: FennecPersonRequest): Promise<FennecPersonResponse> {
  const contact = await contactFromFennec(db, body.contactId);
  if (!contact) return { known: false };
  const actor = await fennecActor(db, body.actorEmail);
  const [suppression, topics, inSegments, emails, journeys, outreach] = await Promise.all([
    suppressionOf(db, contact.email),
    topicStates(db, contact.id),
    segmentsOf(db, contact.id, actor),
    contactEmails(db, contact.id, MAX.campaigns),
    listJourneyPeople(db, { contactId: contact.id, limit: 200 }),
    db
      .select({ sequenceId: sequences.id, name: sequences.name, state: enrolments.state, heldBy: enrolments.heldBy, stopReason: enrolments.stopReason, createdAt: enrolments.createdAt, stoppedAt: enrolments.stoppedAt })
      .from(enrolments)
      .innerJoin(sequences, eq(sequences.id, enrolments.sequenceId))
      .where(eq(enrolments.contactId, contact.id))
      .orderBy(sql`${enrolments.state} IN ('waiting', 'active', 'paused') DESC`, desc(enrolments.createdAt), desc(enrolments.id))
      .limit(MAX.enrolments),
  ]);
  return {
    known: true,
    url: growthUrl(`/contacts/${contact.id}`),
    doNotMail: suppression && !suppression.removedAt ? PERSON_WORDS.doNotMail(REASON_COPY[suppression.reason]) : null,
    topics: topics.filter((t) => t.state === "subscribed").slice(0, MAX.topics).map((t) => t.topic.slice(0, NAME)),
    segments: inSegments,
    campaigns: emails.map((e) => ({ name: e.name.slice(0, NAME), url: growthUrl(`/campaigns/${e.campaignId}`), words: emailWords(e), at: e.sentAt?.toISOString() ?? null })),
    journeys: journeys.rows
      .sort((a, b) => b.enteredAt.getTime() - a.enteredAt.getTime())
      .slice(0, MAX.journeys)
      .map((j) => ({ name: j.journey.slice(0, NAME), url: growthUrl(`/journeys/${j.journeyId}`), words: j.stateWords, at: (j.endedAt ?? j.enteredAt).toISOString() })),
    enrolments: outreach.map((e) => ({
      name: e.name.slice(0, NAME),
      url: growthUrl(`/outreach/${e.sequenceId}`),
      words: enrolmentWords(e),
      at: (e.stoppedAt ?? e.createdAt).toISOString(),
      live: (LIVE as readonly string[]).includes(e.state),
    })),
    add: actor ? { ok: true, sequences: await openSequences(db, contact.id) } : { ok: false, reason: "not_a_user", words: PERSON_WORDS.notAUser },
  };
}

async function openSequences(dbx: DbOrTx, contactId: string): Promise<Array<{ id: string; name: string }>> {
  const already = dbx.select({ id: enrolments.sequenceId }).from(enrolments).where(and(eq(enrolments.contactId, contactId), inArray(enrolments.state, [...LIVE])));
  const rows = await dbx
    .select({ id: sequences.id, name: sequences.name })
    .from(sequences)
    .innerJoin(sequenceVersions, and(eq(sequenceVersions.sequenceId, sequences.id), eq(sequenceVersions.state, "live")))
    .where(and(eq(sequences.state, "live"), notInArray(sequences.id, already)))
    .orderBy(sequences.name, sequences.id)
    .limit(MAX.sequences);
  return rows.map((r) => ({ id: r.id, name: r.name.slice(0, NAME) }));
}
