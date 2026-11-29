import { describe, expect, it } from "vitest";
import { AUTO_RUNGS, OUTREACH_RUNGS, activeRung, autoAdvanceVerdict } from "./auto-advance";
import { LEAD_WORKING_STAGES } from "./service";
import { LEAD_STAGES } from "./stage-labels";

/**
 * C-3's table, every cell. The four that do nothing matter as much as the eight
 * that do: each of them is a way this feature could quietly corrupt the funnel.
 */
describe("autoAdvanceVerdict — what evidence of a meeting may do to a lead", () => {
  const cases: Array<[string, (typeof AUTO_RUNGS)[number], string]> = [
    ["new", "discovery_booked", "advanced"],
    ["new", "discovery_completed", "advanced"],
    ["outreach_attempted", "discovery_booked", "advanced"],
    ["outreach_attempted", "discovery_completed", "advanced"],
    ["contacted", "discovery_booked", "advanced"],
    ["contacted", "discovery_completed", "advanced"],
    ["discovery_booked", "discovery_booked", "already_there"],
    ["discovery_booked", "discovery_completed", "advanced"],
    ["discovery_completed", "discovery_booked", "never_back"],
    ["discovery_completed", "discovery_completed", "already_there"],
    ["converted", "discovery_booked", "terminal"],
    ["converted", "discovery_completed", "terminal"],
    ["disqualified", "discovery_booked", "terminal"],
    ["disqualified", "discovery_completed", "terminal"],
    // Nurture is off the ladder: until the nurture work gives it its own way
    // back, a meeting moves it nowhere.
    ["nurture", "discovery_booked", "terminal"],
    ["nurture", "discovery_completed", "terminal"],
  ];

  for (const [from, to, expected] of cases) {
    it(`${from} + ${to} → ${expected}`, () => {
      expect(autoAdvanceVerdict(from as never, to)).toBe(expected);
    });
  }

  it("covers every status the database can hold", () => {
    const covered = new Set(cases.map(([from]) => from));
    expect([...covered].sort()).toEqual([...LEAD_STAGES].sort());
    expect(cases).toHaveLength(LEAD_STAGES.length * AUTO_RUNGS.length);
  });

  it("climbs the working ladder in the PRD's order, outreach attempted between new and contacted", () => {
    expect(LEAD_WORKING_STAGES).toEqual([
      "new",
      "outreach_attempted",
      "contacted",
      "discovery_booked",
      "discovery_completed",
    ]);
  });

  it("only ever names a rung a meeting can prove", () => {
    expect(AUTO_RUNGS).toEqual(["discovery_booked", "discovery_completed"]);
  });
});

/**
 * Bastian's PRD of 5 October, section 3: outreach moves a lead forward only,
 * and never one at Discovery booked or later, in Nurture, converted or
 * disqualified.
 */
describe("autoAdvanceVerdict: what evidence of outreach may do to a lead", () => {
  const cases: Array<[string, (typeof OUTREACH_RUNGS)[number], string]> = [
    ["new", "outreach_attempted", "advanced"],
    ["new", "contacted", "advanced"],
    ["outreach_attempted", "outreach_attempted", "already_there"],
    ["outreach_attempted", "contacted", "advanced"],
    ["contacted", "outreach_attempted", "never_back"],
    ["contacted", "contacted", "already_there"],
    ["discovery_booked", "outreach_attempted", "never_back"],
    ["discovery_booked", "contacted", "never_back"],
    ["discovery_completed", "outreach_attempted", "never_back"],
    ["discovery_completed", "contacted", "never_back"],
    ["converted", "outreach_attempted", "terminal"],
    ["converted", "contacted", "terminal"],
    ["disqualified", "outreach_attempted", "terminal"],
    ["disqualified", "contacted", "terminal"],
    ["nurture", "outreach_attempted", "terminal"],
    ["nurture", "contacted", "terminal"],
  ];

  for (const [from, to, expected] of cases) {
    it(`${from} + ${to} gives ${expected}`, () => {
      expect(autoAdvanceVerdict(from as never, to)).toBe(expected);
    });
  }

  it("covers every status the database can hold", () => {
    expect([...new Set(cases.map(([from]) => from))].sort()).toEqual([...LEAD_STAGES].sort());
    expect(cases).toHaveLength(LEAD_STAGES.length * OUTREACH_RUNGS.length);
  });
});

/** Corwin: an archived outreach rung hands its evidence to the other one, never to a meeting stage. */
describe("activeRung", () => {
  const all = ["new", "outreach_attempted", "contacted", "discovery_booked", "discovery_completed"];
  const without = (key: string) => all.filter((k) => k !== key);
  it("keeps the rung while it is on the ladder", () => {
    expect(activeRung("outreach_attempted", all)).toBe("outreach_attempted");
    expect(activeRung("contacted", all)).toBe("contacted");
  });
  it("moves an attempt to the reached stage while the attempted one is archived", () => {
    expect(activeRung("outreach_attempted", without("outreach_attempted"))).toBe("contacted");
  });
  it("moves a reply to the attempted stage while the reached one is archived", () => {
    expect(activeRung("contacted", without("contacted"))).toBe("outreach_attempted");
  });
  it("moves nothing while both are archived", () => {
    const neither = ["new", "discovery_booked", "discovery_completed"];
    expect(activeRung("outreach_attempted", neither)).toBeNull();
    expect(activeRung("contacted", neither)).toBeNull();
  });
});
