import { describe, expect, it } from "vitest";
import type { PipelineWithStages, Stage } from "@/modules/pipelines/service";
import { businessDateString } from "@/common/business-days";
import { guessDealMapping, planDealRow, type DealImportContext } from "./csv";

const stage = (id: string, name: string, position: number, flags: Partial<Stage> = {}) =>
  ({ id, pipelineId: "pip_sales", name, slug: name.toLowerCase().replace(/\s+/g, "-"), position, isWon: false, isLost: false, archivedAt: null, ...flags }) as Stage;

const sales = {
  id: "pip_sales",
  name: "Sales",
  slug: "sales",
  stages: [stage("stg_new", "New", 1), stage("stg_prop", "Proposal sent", 2), stage("stg_won", "Won", 3, { isWon: true }), stage("stg_lost", "Lost", 4, { isLost: true })],
} as unknown as PipelineWithStages;

const ctx: DealImportContext = {
  pipelines: [sales],
  defaultPipelineId: "pip_sales",
  users: [
    { id: "usr_a", name: "Sam Rep", email: "sam@example.test", disabledAt: null },
    { id: "usr_b", name: "Lee Gone", email: "lee@example.test", disabledAt: new Date("2026-01-01") },
    { id: "usr_c", name: "Twin", email: "t1@example.test", disabledAt: null },
    { id: "usr_d", name: "Twin", email: "t2@example.test", disabledAt: null },
  ],
  fields: [],
  currencies: ["USD", "EUR"],
  regions: [],
  nouns: { leadNoun: ["Lead", "Leads"] },
};

const HEAD = ["Title", "Pipeline", "Stage", "Owner", "Value", "Currency", "Close date", "Closed on", "Contact", "Contact email", "Company"];
const columns = guessDealMapping(HEAD);
const row = (over: Partial<Record<(typeof HEAD)[number], string>> = {}) =>
  HEAD.map((h) => over[h] ?? ({ Title: "Rebuild", Contact: "Ada Lovelace", "Contact email": "ada@example.test" } as Record<string, string>)[h] ?? "");
const NOW = new Date("2026-11-04T08:00:00Z");

describe("guessDealMapping", () => {
  it("maps the Opportunities export's headings straight back", () => {
    const exported = ["Title", "Stage", "Status", "Value", "Currency", "Contact", "Company", "Source", "Owner", "Created", "Close date", "Pipeline", "Contact email", "Contact phone", "Closed on"];
    expect(guessDealMapping(exported)).toEqual([
      "title", "stage", "skip", "value", "currency", "fullName", "companyName", "skip", "owner", "openedOn", "expectedClose", "pipeline", "email", "phone", "closedOn",
    ]);
  });

  it("reads the day an opportunity opened, and never a person's column for it", () => {
    expect(guessDealMapping(["Create date", "Opened on", "Date created", "Created by"])).toEqual(["openedOn", "openedOn", "openedOn", "skip"]);
  });

  it("reads the usual spreadsheet words", () => {
    expect(guessDealMapping(["Deal name", "Deal stage", "Amount", "Expected close", "Won on", "Lost reason", "Region", "First name", "Last name"])).toEqual([
      "title", "stage", "value", "expectedClose", "closedOn", "lostReason", "location", "firstName", "lastName",
    ]);
  });
});

describe("planDealRow", () => {
  const plan = (over: Parameters<typeof row>[0]) => planDealRow(ctx, row(over), columns, NOW);

  it("puts a blank pipeline and stage in the default pipeline's first open stage", () => {
    const checked = plan({});
    expect("plan" in checked && [checked.plan.pipeline.id, checked.plan.stage.id, checked.plan.ownerId]).toEqual(["pip_sales", "stg_new", null]);
  });

  it("finds a pipeline, stage and owner by name or key in any case", () => {
    const checked = plan({ Pipeline: "SALES", Stage: "proposal-sent", Owner: "sam rep" });
    expect("plan" in checked && [checked.plan.stage.id, checked.plan.ownerId]).toEqual(["stg_prop", "usr_a"]);
    // A rep who has left still owns their history.
    const left = plan({ Owner: "LEE@example.test" });
    expect("plan" in left && left.plan.ownerId).toBe("usr_b");
  });

  it("refuses what the workspace does not have, saying what it does", () => {
    expect(plan({ Pipeline: "Renewals" })).toEqual({ problem: "No pipeline is called “Renewals”: Sales" });
    expect(plan({ Stage: "Signed" })).toEqual({ problem: "Sales has no stage called “Signed”: New, Proposal sent, Won, Lost" });
    expect(plan({ Owner: "Nobody" })).toMatchObject({ problem: expect.stringContaining("Nobody on the team is called “Nobody”") });
    expect(plan({ Owner: "Twin" })).toMatchObject({ problem: expect.stringContaining("2 people are called “Twin”") });
    expect(plan({ Currency: "GBP" })).toEqual({ problem: "GBP is not one of this workspace's currencies: USD, EUR" });
    expect(plan({ Value: "lots" })).toMatchObject({ problem: expect.stringContaining("is not an amount") });
    expect(plan({ "Close date": "next week" })).toMatchObject({ problem: expect.stringContaining("is not a date") });
    expect(plan({ Title: "" })).toMatchObject({ problem: expect.stringContaining("No title") });
    expect(plan({ "Contact email": "" })).toMatchObject({ problem: expect.stringContaining("Contact: No email or phone") });
  });

  it("closes a won or lost row on the day it closed, made in the first open stage", () => {
    const won = plan({ Stage: "Won", "Closed on": "28/03/2026" });
    expect("plan" in won && [won.plan.openStage.id, won.plan.stage.id, won.plan.closedAt?.toISOString().slice(0, 10)]).toEqual(["stg_new", "stg_won", "2026-03-28"]);
    // Close date stands in for Closed on.
    const lost = plan({ Stage: "lost", "Close date": "2026-02-01" });
    expect("plan" in lost && lost.plan.closedAt?.toISOString().slice(0, 10)).toBe("2026-02-01");
    expect(plan({ Stage: "Won" })).toMatchObject({ problem: expect.stringContaining("needs the day it closed") });
    expect(plan({ Stage: "Won", "Closed on": "2027-01-01" })).toMatchObject({ problem: expect.stringContaining("in the future") });
  });

  it("dates a row by the day it opened, which may not come after the day it closed", () => {
    const cols = [...columns, "openedOn" as const];
    const opened = (over: Parameters<typeof row>[0], day: string) => planDealRow(ctx, [...row(over), day], cols, NOW);
    const won = opened({ Stage: "Won", "Closed on": "28/03/2026" }, "2026-01-19");
    expect("plan" in won && [businessDateString(won.plan.openedAt!), businessDateString(won.plan.closedAt!)]).toEqual(["2026-01-19", "2026-03-28"]);
    // An open row may say when it opened too; a blank leaves it to the import.
    expect(opened({}, "2026-10-01")).toMatchObject({ plan: { openedAt: expect.any(Date) } });
    expect(opened({}, "")).toMatchObject({ plan: { openedAt: undefined } });
    expect(opened({ Stage: "Won", "Closed on": "2026-03-28" }, "2026-04-02")).toMatchObject({ problem: expect.stringContaining("after the day it closed") });
    expect(opened({}, "2027-01-01")).toMatchObject({ problem: expect.stringContaining("in the future") });
    expect(opened({}, "soon")).toMatchObject({ problem: expect.stringContaining("is not a date") });
  });

  it("holds a region to the region list once there is one", () => {
    const listed = { ...ctx, regions: [{ key: "Europe", label: "Europe", position: 1, active: true }] };
    const cols = [...columns, "location" as const];
    expect(planDealRow(listed, [...row(), "europe"], cols, NOW)).toMatchObject({ plan: { location: "Europe" } });
    expect(planDealRow(listed, [...row(), "Mars"], cols, NOW)).toEqual({ problem: "“Mars” is not one of the regions: Europe" });
  });
});

describe("planDealRow with a value map", () => {
  const mapped = (valueMap: DealImportContext["valueMap"], over: Parameters<typeof row>[0]) =>
    planDealRow({ ...ctx, valueMap }, row(over), columns, NOW);

  it("reads the file's word for a stage, pipeline and owner as the instance's, in any case", () => {
    const checked = mapped(
      { stage: { "appointment scheduled": "Proposal sent" }, pipeline: { "Default Pipeline": "Sales" }, owner: { "Sam R.": "sam@example.test" } },
      { Pipeline: "default pipeline", Stage: "Appointment Scheduled", Owner: "Sam R." },
    );
    expect("plan" in checked && [checked.plan.pipeline.id, checked.plan.stage.id, checked.plan.ownerId]).toEqual(["pip_sales", "stg_prop", "usr_a"]);
  });

  it("never makes a stage: a target the instance lacks refuses the row, naming its stages", () => {
    const checked = mapped({ stage: { Qualified: "Discovery" } }, { Stage: "Qualified" });
    expect(checked).toEqual({ problem: "Sales has no stage called “Discovery”: New, Proposal sent, Won, Lost" });
  });

  it("leaves a value the map does not list as it stands, so it is still refused", () => {
    const checked = mapped({ stage: { Qualified: "New" } }, { Stage: "Contract sent" });
    expect(checked).toMatchObject({ problem: expect.stringContaining("no stage called “Contract sent”") });
  });
});

