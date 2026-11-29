import { afterAll, expect, it } from "vitest";
import { db, sql } from "@/db/client";
import * as s from "@/db/schema";
import { newId } from "@/common/ids";
import { processWebsiteLead } from "@/modules/capture/service";
import { websiteLeadSchema } from "@/modules/capture/validation";
import { findRecordFromArcticMeeting, findRecordFromPampasResponse } from "@/modules/source-records/service";
import { sourceRecordsRepo } from "@/modules/source-records/repository";

afterAll(() => sql.end({ timeout: 5 }));

/**
 * The finds Pampas and Arctic link to: a website lead carrying `pampasResponseId` is found by it,
 * the same response folded into a lead already being worked finds that lead, and a meeting's activity is found
 * by its Arctic id. Rolled back: nothing here stays in the database.
 */
it("finds a Pampas response's lead and an Arctic meeting's record by the sender's own id", async () => {
  const rollback = new Error("rollback fixture");
  try {
    await db.transaction(async (tx) => {
      const repo = sourceRecordsRepo(tx);
      const email = `${newId("x")}@example.test`;
      const responseId = `rsp_${newId("x")}`;
      expect(await findRecordFromPampasResponse(repo, responseId)).toBeNull();

      const first = await processWebsiteLead(tx, websiteLeadSchema.parse({ name: "Find Me", email, pampasResponseId: responseId }));
      expect(await findRecordFromPampasResponse(repo, responseId)).toEqual({
        kind: "lead",
        id: first.leadId,
        path: `/leads/${first.leadId}`,
      });

      // The same person again, a second response: folded into the lead being worked, and found there.
      const secondId = `rsp_${newId("x")}`;
      const second = await processWebsiteLead(tx, websiteLeadSchema.parse({ name: "Find Me", email, pampasResponseId: secondId }));
      expect(second.leadId).toBe(first.leadId);
      expect((await findRecordFromPampasResponse(repo, secondId))?.id).toBe(first.leadId);

      // A meeting filed on that person: found on the contact, and by recall activities only.
      const meetingId = `mtg_${newId("x")}`;
      expect(await findRecordFromArcticMeeting(repo, meetingId)).toBeNull();
      await tx.insert(s.activities).values({
        id: newId("act"),
        kind: "meeting",
        subjectType: "contact",
        subjectId: first.contactId,
        contactId: first.contactId,
        title: "Meeting",
        payload: { source: "recall", recallMeetingId: meetingId },
      });
      expect(await findRecordFromArcticMeeting(repo, meetingId)).toEqual({
        kind: "contact",
        id: first.contactId,
        path: `/contacts/${first.contactId}`,
      });
      throw rollback;
    });
  } catch (err) {
    if (err !== rollback) throw err;
  }
});
