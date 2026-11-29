import { afterAll, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, sql } from "@/db/client";
import * as s from "@/db/schema";
import { newId } from "@/common/ids";
import { importLeadsCsv } from "@/modules/leads/import";
import { createInboundLead } from "@/modules/leads/service";
import { defaultPipeline } from "@/modules/pipelines/service";

afterAll(() => sql.end({ timeout: 5 }));

/**
 * PLAT-17 (Corwin): an import skips a person already here, as always, or
 * fills their empty fields from the row, never changing one they have. Rolled
 * back, since the people are shared.
 */
it("skips a person already here, or fills only their blanks, and says how many", async () => {
  const rollback = new Error("rollback fixture");
  try {
    await db.transaction(async (tx) => {
      const rep = newId("usr");
      await tx.insert(s.users).values({ id: rep, email: `${rep}@example.test`, name: "Rep", role: "member" });
      const pipeline = await defaultPipeline(tx);
      const email = `${newId("x")}@example.test`;
      const { contactId, leadId } = await createInboundLead(tx, { firstName: "Thandi", lastName: "Nkosi", email, jobTitle: "Buyer", brandId: pipeline!.brandId, source: "manual", createSlaTask: false, actorUserId: rep });
      const csv = `Name,Email,Job title,Region,Vertical\nThandi Nkosi,${email},Head of buying,Cape Town,Retail\n`;

      const skipped = await importLeadsCsv(tx, csv, rep);
      expect(skipped).toMatchObject({ created: 0, filled: 0 });
      expect(skipped.skippedDuplicates).toHaveLength(1);
      const [untouched] = await tx.select().from(s.contacts).where(eq(s.contacts.id, contactId));
      expect([untouched?.location, untouched?.vertical]).toEqual([null, null]);

      const filled = await importLeadsCsv(tx, csv, rep, "fill_blanks");
      expect(filled).toMatchObject({ created: 0, filled: 1 });
      expect(filled.skippedDuplicates).toHaveLength(1);
      const [person] = await tx.select().from(s.contacts).where(eq(s.contacts.id, contactId));
      // The job title they had stays; the region and vertical they lacked arrive, on them and on their lead.
      expect([person?.jobTitle, person?.location, person?.vertical]).toEqual(["Buyer", "Cape Town", "Retail"]);
      const [lead] = await tx.select().from(s.leads).where(eq(s.leads.id, leadId));
      expect([lead?.location, lead?.vertical]).toEqual(["Cape Town", "Retail"]);

      // Nothing left to fill: the row is a duplicate and nobody counts as filled.
      expect(await importLeadsCsv(tx, csv, rep, "fill_blanks")).toMatchObject({ filled: 0 });
      throw rollback;
    });
  } catch (err) {
    if (err !== rollback) throw err;
  }
});
