import { eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { journeyEnrolments, journeys } from "@/lib/db/schema";
import { chosenFor, emitGrowthEvent, emitGrowthEvents } from "./emit";
import { contactsFor } from "./people";

/**
 * The journey events' single places: who entered a journey active (never one held or passed over), and who reached
 * its end or its goal (never a removal, an archive or an exit rule).
 */

export async function enrolmentsEntered(tx: DbOrTx, journey: { id: string; name: string }, entered: ReadonlyArray<{ enrolmentId: string; contactId: string }>, now: Date): Promise<void> {
  if (entered.length === 0) return;
  if ((await chosenFor(tx, ["growth.journey.entered"])).length === 0) return;
  const people = await contactsFor(tx, entered.map((e) => e.contactId));
  await emitGrowthEvents(
    tx,
    "growth.journey.entered",
    entered.map((e) => ({
      ref: `jen:${e.enrolmentId}:entered`,
      contact: people.get(e.contactId) ?? { id: e.contactId, email: null },
      subject: { journey_id: journey.id, enrolment_id: e.enrolmentId },
      data: { journey_name: journey.name },
      now,
    })),
  );
}

export async function enrolmentEnded(tx: DbOrTx, e: { id: string; contactId: string }, reason: "finished" | "goal", now: Date): Promise<void> {
  if ((await chosenFor(tx, ["growth.journey.finished"])).length === 0) return;
  const [row] = await tx
    .select({ journeyId: journeys.id, name: journeys.name })
    .from(journeyEnrolments)
    .innerJoin(journeys, eq(journeys.id, journeyEnrolments.journeyId))
    .where(eq(journeyEnrolments.id, e.id))
    .limit(1);
  if (!row) return;
  const contact = (await contactsFor(tx, [e.contactId])).get(e.contactId) ?? { id: e.contactId, email: null };
  await emitGrowthEvent(tx, "growth.journey.finished", {
    ref: `jen:${e.id}:ended`,
    contact,
    subject: { journey_id: row.journeyId, enrolment_id: e.id },
    data: { journey_name: row.name, reason },
    now,
  });
}
