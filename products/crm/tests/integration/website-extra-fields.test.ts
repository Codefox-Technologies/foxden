import { afterAll, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, sql } from "@/db/client";
import * as s from "@/db/schema";
import { newId } from "@/common/ids";
import { leadExtras, processWebsiteLead } from "@/modules/capture/service";
import { websiteExtras, websiteLeadSchema } from "@/modules/capture/validation";
import { createCustomField } from "@/modules/custom-fields/service";

afterAll(() => sql.end({ timeout: 5 }));

/**
 * PART-10 (Corwin): a key the website webhook does not know lands in the
 * lead custom field with the same key, held to its type; any other is dropped,
 * and named in the door's `ignored`. Rolled back: the fields are shared.
 */
it("stores a sender's extra keys in the lead's custom fields of the same key, and names the rest", async () => {
  const rollback = new Error("rollback fixture");
  try {
    await db.transaction(async (tx) => {
      const admin = newId("usr");
      await tx.insert(s.users).values({ id: admin, email: `${admin}@example.test`, name: "Admin", role: "admin" });
      await createCustomField(tx, admin, { entity: "lead", label: "Budget note", key: "budget_note", type: "text" });
      await createCustomField(tx, admin, { entity: "lead", label: "Seats", key: "seats", type: "number" });
      const email = `${newId("x")}@example.test`;
      const payload = { name: "Extra Fields", email, budget_note: "About 10k", seats: "many", utm_campaign: "autumn" };

      const extras = websiteExtras(payload);
      expect(extras).toEqual({ budget_note: "About 10k", seats: "many", utm_campaign: "autumn" });
      expect((await leadExtras(tx, extras)).ignored).toEqual(["seats", "utm_campaign"]);

      const { leadId } = await processWebsiteLead(tx, websiteLeadSchema.parse(payload), { extras });
      const [lead] = await tx.select({ customFields: s.leads.customFields }).from(s.leads).where(eq(s.leads.id, leadId));
      expect(lead?.customFields).toEqual({ budget_note: "About 10k" });

      // The same person again: the lead keeps the value it has, and fills a blank.
      const again = await processWebsiteLead(tx, websiteLeadSchema.parse({ ...payload, budget_note: "20k", seats: 12 }), {
        extras: websiteExtras({ ...payload, budget_note: "20k", seats: 12 }),
      });
      expect(again.leadId).toBe(leadId);
      const [after] = await tx.select({ customFields: s.leads.customFields }).from(s.leads).where(eq(s.leads.id, leadId));
      expect(after?.customFields).toEqual({ budget_note: "About 10k", seats: 12 });
      throw rollback;
    });
  } catch (err) {
    if (err !== rollback) throw err;
  }
});
