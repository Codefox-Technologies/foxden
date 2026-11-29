import { describe, expect, it } from "vitest";
import { headcount, headcountLine } from "./headcount";

describe("headcount", () => {
  const rows = [
    ...Array.from({ length: 5 }, () => ({ kind: "person" as const, status: "active" as const })),
    { kind: "agent" as const, status: "active" as const },
    { kind: "person" as const, status: "suspended" as const },
  ];

  it("counts active people apart from agents and the suspended", () => {
    expect(headcount(rows)).toEqual({ people: 5, agents: 1, suspended: 1 });
  });

  it("says each part only when there are some", () => {
    expect(headcountLine(headcount(rows))).toBe("5 people, 1 agent, 1 suspended");
    expect(headcountLine({ people: 1, agents: 0, suspended: 0 })).toBe("1 person");
    expect(headcountLine({ people: 0, agents: 0, suspended: 2 })).toBe("2 suspended");
    expect(headcountLine({ people: 0, agents: 0, suspended: 0 })).toBe("0 people");
  });
});
