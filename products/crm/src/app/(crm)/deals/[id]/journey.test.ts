import { describe, expect, it } from "vitest";
import { dealJourney } from "./journey";

const at = (minute: number) => new Date(Date.UTC(2026, 10, 23, 13, minute));

describe("an opportunity's journey", () => {
  it("leaves out an archived stage it went through that sits after where it is now", () => {
    // Qualified, Proposal, Negotiation, then a "Review" stage added at the end and since archived. The deal went
    // Qualified -> Review -> Proposal (moved there when Review was archived) -> Negotiation.
    const stages = [
      { id: "q", isWon: false, isLost: false },
      { id: "p", isWon: false, isLost: false },
      { id: "n", isWon: false, isLost: false },
      { id: "r", isWon: false, isLost: false, archived: true },
      { id: "won", isWon: true, isLost: false },
    ];
    const moves = [
      { id: "m3", at: at(18), from: "p", to: "n", actorName: null },
      { id: "m2", at: at(15), from: "r", to: "p", actorName: null },
      { id: "m1", at: at(14), from: "q", to: "r", actorName: null },
    ];
    const { steps } = dealJourney({ stages, moves, createdAt: at(0), currentStageId: "n", now: at(30) });
    expect(steps.map((s) => [s.stage, s.state])).toEqual([
      ["q", "done"],
      ["p", "done"],
      ["n", "current"],
    ]);
  });

  it("keeps an archived stage it went through that sits before where it is now", () => {
    const stages = [
      { id: "q", isWon: false, isLost: false },
      { id: "r", isWon: false, isLost: false, archived: true },
      { id: "n", isWon: false, isLost: false },
    ];
    const moves = [
      { id: "m2", at: at(15), from: "r", to: "n", actorName: null },
      { id: "m1", at: at(14), from: "q", to: "r", actorName: null },
    ];
    const { steps } = dealJourney({ stages, moves, createdAt: at(0), currentStageId: "n", now: at(30) });
    expect(steps.map((s) => s.stage)).toEqual(["q", "r", "n"]);
  });
});
