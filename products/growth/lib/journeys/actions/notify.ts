import { inArray } from "drizzle-orm";
import { users } from "@/lib/db/schema";
import { tellPerson } from "@/lib/notifications/tell";
import type { NotifyStep } from "../definition";
import type { ActionModule } from "./index";

/**
 * It never names a contact: a name in the bell would outlive an erase. Unread notices about one step fold into one,
 * counted.
 */
export const notifyAction: ActionModule<NotifyStep> = {
  async run(tx, _e, step, ctx) {
    const here = step.member_ids.length ? await tx.select({ id: users.id }).from(users).where(inArray(users.id, step.member_ids)) : [];
    if (!here.length) return { outcome: "skipped", detail: "member_gone" };
    for (const m of here) {
      await tellPerson(tx, m.id, {
        topic: "journey_alerts",
        tone: "accent",
        title: `${ctx.journey.name}: someone reached "${step.label}"`,
        body: step.note || null,
        href: `/journeys/${ctx.journey.id}?step=${step.id}`,
        groupKey: `journey:${ctx.journey.id}:tell:${step.id}`,
      });
    }
    return { outcome: "done" };
  },
};
