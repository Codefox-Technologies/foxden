import { eq } from "drizzle-orm";
import { LIMITS } from "@/lib/audience/words";
import { contacts } from "@/lib/db/schema";
import type { FieldStep } from "../definition";
import { localDay } from "../time";
import type { ActionModule } from "./index";

/**
 * One of the contact's own attributes, never a field Fennec owns. Today's date is the journey's zone's, as
 * YYYY-MM-DD, which the date trigger and the date rules read.
 */
export const fieldAction: ActionModule<FieldStep> = {
  async run(tx, e, step, ctx) {
    const [c] = await tx.select({ attributes: contacts.attributes }).from(contacts).where(eq(contacts.id, e.contactId)).limit(1);
    if (!c) return { outcome: "skipped", detail: "contact_gone" };
    const attrs: Record<string, string> = { ...c.attributes };
    const key = step.attribute_key;
    if (step.set.to === "clear") {
      if (!(key in attrs)) return { outcome: "unchanged" };
      delete attrs[key];
    } else {
      const value = step.set.to === "text" ? step.set.value : localDay(ctx.now, ctx.def.time_zone);
      if (attrs[key] === value) return { outcome: "unchanged" };
      if (!(key in attrs) && Object.keys(attrs).length >= LIMITS.attributes) return { outcome: "skipped", detail: "attributes_full" };
      attrs[key] = value;
    }
    await tx.update(contacts).set({ attributes: attrs, updatedAt: ctx.now }).where(eq(contacts.id, e.contactId));
    return { outcome: "done" };
  },
};
