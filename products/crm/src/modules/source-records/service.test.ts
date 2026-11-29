import { describe, expect, it } from "vitest";
import {
  findRecordFromArcticMeeting,
  findRecordFromPampasResponse,
  findRecordFromSource,
  type SourceActivity,
  type SourceRecordsRepo,
} from "./service";

/** A repository with one activity per (key, id), and the leads that still exist. */
function fakeRepo(
  activities: Record<string, Partial<SourceActivity>>,
  leadIds: string[] = [],
): SourceRecordsRepo & { asked: unknown[] } {
  const asked: unknown[] = [];
  return {
    asked,
    async latestActivity(match) {
      asked.push(match);
      const row = activities[`${match.key}:${match.id}`];
      return row
        ? { dealId: null, contactId: null, subjectType: "contact", subjectId: "cnt_1", payload: null, ...row }
        : null;
    },
    async existingLeadIds(ids) {
      return new Set(ids.filter((id) => leadIds.includes(id)));
    },
  };
}

describe("findRecordFromArcticMeeting", () => {
  it("asks for the recall activity of that meeting only", async () => {
    const repo = fakeRepo({});
    expect(await findRecordFromArcticMeeting(repo, "mtg_1")).toBeNull();
    expect(repo.asked).toEqual([{ key: "recallMeetingId", id: "mtg_1", source: "recall" }]);
  });

  it("prefers the deal over everything else the activity carries", async () => {
    const repo = fakeRepo(
      { "recallMeetingId:mtg_1": { dealId: "dl_1", contactId: "cnt_1", payload: { leadId: "lead_1" } } },
      ["lead_1"],
    );
    expect(await findRecordFromArcticMeeting(repo, "mtg_1")).toEqual({ kind: "deal", id: "dl_1", path: "/deals/dl_1" });
  });

  it("falls to the lead it names, then the contact, then the company", async () => {
    const lead = fakeRepo({ "recallMeetingId:m": { contactId: "cnt_1", payload: { leadId: "lead_1" } } }, ["lead_1"]);
    expect(await findRecordFromArcticMeeting(lead, "m")).toEqual({ kind: "lead", id: "lead_1", path: "/leads/lead_1" });
    const contact = fakeRepo({ "recallMeetingId:m": { contactId: "cnt_1", payload: { source: "recall" } } });
    expect(await findRecordFromArcticMeeting(contact, "m")).toEqual({ kind: "contact", id: "cnt_1", path: "/contacts/cnt_1" });
    const company = fakeRepo({ "recallMeetingId:m": { subjectType: "company", subjectId: "cmp_1" } });
    expect(await findRecordFromArcticMeeting(company, "m")).toEqual({ kind: "company", id: "cmp_1", path: "/companies/cmp_1" });
  });

  it("skips a lead that was deleted rather than sending the person to a 404", async () => {
    const repo = fakeRepo({ "recallMeetingId:m": { contactId: "cnt_1", payload: { leadId: "lead_gone" } } });
    expect(await findRecordFromArcticMeeting(repo, "m")).toEqual({ kind: "contact", id: "cnt_1", path: "/contacts/cnt_1" });
  });
});

describe("findRecordFromPampasResponse", () => {
  it("finds the lead the response became", async () => {
    const repo = fakeRepo({ "pampasResponseId:rsp_1": { contactId: "cnt_1", payload: { leadId: "lead_1" } } }, ["lead_1"]);
    expect(await findRecordFromPampasResponse(repo, "rsp_1")).toEqual({ kind: "lead", id: "lead_1", path: "/leads/lead_1" });
    expect(repo.asked).toEqual([{ key: "pampasResponseId", id: "rsp_1" }]);
  });

  it("finds the person when the lead is gone, and nothing while it is not filed", async () => {
    const repo = fakeRepo({ "pampasResponseId:rsp_1": { contactId: "cnt_1", payload: { leadId: "lead_gone" } } });
    expect(await findRecordFromPampasResponse(repo, "rsp_1")).toEqual({ kind: "contact", id: "cnt_1", path: "/contacts/cnt_1" });
    expect(await findRecordFromPampasResponse(repo, "rsp_2")).toBeNull();
  });

  it("never answers with a deal, whatever the activity was filed on", async () => {
    const repo = fakeRepo({ "pampasResponseId:rsp_1": { dealId: "dl_1", contactId: "cnt_1", payload: { leadId: "lead_1" } } }, ["lead_1"]);
    expect((await findRecordFromPampasResponse(repo, "rsp_1"))?.kind).toBe("lead");
  });
});

describe("findRecordFromSource", () => {
  it("routes each source to its own find", async () => {
    const repo = fakeRepo({
      "recallMeetingId:x": { dealId: "dl_1" },
      "pampasResponseId:x": { contactId: "cnt_1" },
    });
    expect((await findRecordFromSource(repo, "arctic_meeting", "x"))?.kind).toBe("deal");
    expect((await findRecordFromSource(repo, "pampas_response", "x"))?.kind).toBe("contact");
  });
});
