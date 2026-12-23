import { inArray, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { contacts, sequences } from "@/lib/db/schema";
import type { EnrolmentEnteredVia, OutreachReplyLabel } from "@/lib/db/schema/outbound";
import { emitGrowthEvent, emitGrowthEvents, type EventContact } from "@/lib/outgoing-events/emit";
import type { StopResult } from "./engine/stop";

/**
 * Each emitted once at the one place it happens, in that act's transaction, never with a message's words. Each act's
 * own reference makes the same act twice one post per destination.
 */

async function namesAndPeople(dbx: DbOrTx, sequenceIds: readonly string[], contactIds: readonly (string | null)[]) {
  const seqIds = [...new Set(sequenceIds)];
  const conIds = [...new Set(contactIds.filter((c): c is string => !!c))];
  const [seqRows, conRows] = await Promise.all([
    seqIds.length ? dbx.select({ id: sequences.id, name: sequences.name }).from(sequences).where(inArray(sequences.id, seqIds)) : [],
    conIds.length ? dbx.select({ id: contacts.id, email: contacts.email, fennecId: contacts.fennecContactId }).from(contacts).where(inArray(contacts.id, conIds)) : [],
  ]);
  const names = new Map(seqRows.map((r) => [r.id, r.name]));
  const people = new Map<string, EventContact>(conRows.map((r) => [r.id, { id: r.id, email: r.email, fennecId: r.fennecId }]));
  return { name: (id: string) => names.get(id) ?? "An outreach sequence", person: (id: string | null) => (id ? (people.get(id) ?? { id, email: null }) : null) };
}

export async function enrolmentsStarted(tx: DbOrTx, enrolmentIds: readonly string[], now: Date = new Date()): Promise<void> {
  if (!enrolmentIds.length) return;
  const rows = (await tx.execute(sql`
    SELECT id, sequence_id, contact_id, entered_via FROM enrolments WHERE id IN ${[...new Set(enrolmentIds)]} AND state = 'active'`)) as unknown as Array<{
    id: string;
    sequence_id: string;
    contact_id: string | null;
    entered_via: EnrolmentEnteredVia;
  }>;
  if (!rows.length) return;
  const { name, person } = await namesAndPeople(tx, rows.map((r) => r.sequence_id), rows.map((r) => r.contact_id));
  await emitGrowthEvents(
    tx,
    "growth.outreach.enrolled",
    rows.map((r) => ({ ref: `oen:${r.id}`, subject: { sequence_id: r.sequence_id, enrolment_id: r.id }, data: { sequence_name: name(r.sequence_id), via: r.entered_via }, contact: person(r.contact_id), now })),
  );
}

export async function outreachSent(tx: DbOrTx, s: { stepRowId: string; enrolmentId: string; sequenceId: string; contactId: string | null; step: number; at: Date }): Promise<void> {
  const { name, person } = await namesAndPeople(tx, [s.sequenceId], [s.contactId]);
  await emitGrowthEvent(tx, "growth.outreach.sent", { ref: `osn:${s.stepRowId}`, subject: { sequence_id: s.sequenceId, enrolment_id: s.enrolmentId }, data: { sequence_name: name(s.sequenceId), step: s.step }, contact: person(s.contactId), now: s.at });
}

/** Never its words. */
export async function outreachReplied(tx: DbOrTx, r: { messageId: string; enrolmentId: string; sequenceId: string; contactId: string | null; label: OutreachReplyLabel | null; at: Date }): Promise<void> {
  const { name, person } = await namesAndPeople(tx, [r.sequenceId], [r.contactId]);
  await emitGrowthEvent(tx, "growth.outreach.replied", { ref: `orp:${r.messageId}`, subject: { sequence_id: r.sequenceId, enrolment_id: r.enrolmentId }, data: { sequence_name: name(r.sequenceId), label: r.label }, contact: person(r.contactId), now: r.at });
}

export async function eventsAfterStop(tx: DbOrTx, stop: StopResult): Promise<void> {
  if (!stop.stopped.length) return;
  const { name, person } = await namesAndPeople(tx, stop.stopped.map((e) => e.sequenceId), stop.stopped.map((e) => e.contactId));
  await emitGrowthEvents(
    tx,
    "growth.outreach.stopped",
    stop.stopped.map((e) => ({
      ref: `ost:${e.id}`,
      subject: { sequence_id: e.sequenceId, enrolment_id: e.id },
      data: { sequence_name: name(e.sequenceId), reason: stop.reason },
      // A stop with no contact names nobody: an erase's own stops would otherwise queue a post carrying the erased address
      // that no cascade takes.
      contact: person(e.contactId) ?? null,
      by: stop.by.userId,
      now: stop.at,
    })),
  );
}
