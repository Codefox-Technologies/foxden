import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { noteWithSummary, summaryFits, wrapupAiBody } from "./ai-draft";

describe("the wrap-up's AI draft (plan 05 A3)", () => {
  it("inserts the summary as bullets after the agent's own words, whole lines only, within 500 characters", () => {
    expect(noteWithSummary("", ["Asked about the order.", "Confirmed Friday."])).toBe("• Asked about the order.\n• Confirmed Friday.");
    expect(noteWithSummary("Called back.  \n", ["Asked about the order."])).toBe("Called back.\n• Asked about the order.");
    const long = "x".repeat(480);
    expect(noteWithSummary(long, ["short", "this one does not fit"])).toBe(`${long}\n• short`);
    expect(noteWithSummary("y".repeat(499), ["a"])).toBe("y".repeat(499));
  });

  it("records ids and booleans only: accepted only when the saved outcome is the suggestion it chose", () => {
    const ai = { analysisId: "ana_xxxxxxxxxxxxxxxx", hintOutcome: "follow_up", hintShown: true, used: true, prefilled: false, summaryInserted: true };
    expect(wrapupAiBody(ai, "follow_up")).toEqual({ analysisId: ai.analysisId, hintShown: true, hintAccepted: true, summaryInserted: true });
    expect(wrapupAiBody(ai, "resolved").hintAccepted).toBe(false);
    expect(wrapupAiBody({ ...ai, used: false }, "follow_up").hintAccepted).toBe(false);
  });
});

/** Review 7c, red first: the reviewer's proofs with the last assertion turned round. */
describe("review 7c — Insert summary", () => {
  it("M-1: when no summary line fits after the agent's note, nothing is inserted and the wrap-up does not claim it was", () => {
    const typed = "x".repeat(480);
    expect(noteWithSummary(typed, ["The customer's parcel was a day late.", "The agent found it with the courier."])).toBe(typed);
    expect(summaryFits(typed, ["The customer's parcel was a day late."])).toBe(false);
    expect(summaryFits(`${typed}   \n`, ["The customer's parcel was a day late."])).toBe(false); // a trimmed end is not an insert
    expect(summaryFits(typed, ["Short."])).toBe(true);
    // Softphone's insertSummary must not set the flag whatever happened to the note (the browser check presses it).
    const src = readFileSync(path.join(__dirname, "Softphone.tsx"), "utf8");
    expect(src).not.toMatch(/note: noteWithSummary\(current\.note, draft\.summary\), ai: \{ \.\.\.current\.ai, summaryInserted: true \}/);
  });
  it("RV-U2 (holds): Insert summary never overwrites what the agent typed — it appends after it", () => {
    expect(noteWithSummary("Customer cross. Promised refund.", ["Line one."])).toBe("Customer cross. Promised refund.\n• Line one.");
  });
});
