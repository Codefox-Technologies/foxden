import { describe, expect, it } from "vitest";
import type { LeadRow } from "./repository";
import { leadsToCsv } from "./export";

describe("the leads export", () => {
  it("writes the lead source and the channel by the names the list shows", () => {
    const row = {
      contactName: "Ada Lovelace",
      lead: { leadSource: "event", source: "manual", status: "new", location: null, createdAt: new Date("2026-11-23T10:00:00Z"), customFields: {} },
    } as unknown as LeadRow;
    const csv = leadsToCsv([row], (s) => s, [], undefined, (v) => (v === "event" ? "Event" : v), (v) => (v === "manual" ? "Manual" : v));
    const [, line] = csv.split(/\r?\n/);
    expect(line).toContain(",Event,Manual,new,");
  });
});
