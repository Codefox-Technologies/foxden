import { eq } from "drizzle-orm";
import { contacts, journeyFennecTasks, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import type { FennecTaskStep } from "../definition";
import { fillTaskFields } from "../fennec-tasks";
import type { ActionModule } from "./index";

/**
 * The person goes on at once; `journeys.fennec_tasks` delivers the row and settles the run. A person Growth does not
 * mirror from Fennec gets no row: skipped `not_in_fennec`.
 */
export const fennecTaskAction: ActionModule<FennecTaskStep> = {
  async run(tx, e, step, ctx) {
    const [c] = await tx.select().from(contacts).where(eq(contacts.id, e.contactId)).limit(1);
    if (!c) return { outcome: "skipped", detail: "contact_gone" };
    if (!c.fennecContactId) return { outcome: "skipped", detail: "not_in_fennec" };
    let assignEmail: string | null = null;
    if (step.assign.to === "member" && step.assign.member_id) {
      const [m] = await tx.select({ email: users.email }).from(users).where(eq(users.id, step.assign.member_id)).limit(1);
      assignEmail = m?.email?.toLowerCase() ?? null;
    }
    const fill = (text: string) => fillTaskFields(text, { firstName: c.firstName, lastName: c.lastName, email: c.email, company: c.company, journey: ctx.journey.name });
    await tx
      .insert(journeyFennecTasks)
      .values({
        id: newId("jft"),
        journeyId: ctx.journey.id,
        versionId: e.versionId,
        stepId: step.id,
        enrolmentId: e.id,
        contactId: c.id,
        fennecContactId: c.fennecContactId,
        title: fill(step.title).slice(0, 200) || step.label,
        body: fill(step.body).slice(0, 2000),
        dueBusinessDays: step.due_business_days,
        assignEmail,
        state: "queued",
        queuedAt: ctx.now,
      })
      .onConflictDoNothing();
    return { outcome: "queued" };
  },
};
