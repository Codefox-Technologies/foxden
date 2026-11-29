import { describe, expect, it } from "vitest";
import { autoNeedsEvaluationWords, evaluationLapsesOn } from "@/lib/ai/reasons";

describe("the Auto evaluation's lapse, as AI settings shows it", () => {
  it("lapses the window's days after it ran, so the screen can name the day", () => {
    expect(evaluationLapsesOn("2026-11-23T10:00:00.000Z", 30).toISOString()).toBe("2026-12-23T10:00:00.000Z");
  });

  it("says who records one, with what, and for how long", () => {
    const words = autoNeedsEvaluationWords(30);
    expect(words).toContain("Whoever runs this server");
    expect(words).toContain("npm run evaluate:assistance");
    expect(words).toContain("available for 30 days");
  });
});
