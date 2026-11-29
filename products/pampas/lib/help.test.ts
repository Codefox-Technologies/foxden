import { describe, expect, it } from "vitest";
import { HELP_ROUTES, helpFor } from "./help";

describe("helpFor (gate G3: Help says what this screen shows)", () => {
  it("never gives two screens the same words", () => {
    const words = HELP_ROUTES.map(([, about]) => about);
    expect(new Set(words).size).toBe(words.length);
  });

  it("finds each form screen through the form's id", () => {
    expect(helpFor("/forms/frm_1/summary")).toBe(HELP_ROUTES.find(([r]) => r === "/forms/:id/summary")![1]);
    expect(helpFor("/forms/frm_1/responses")).toBe(HELP_ROUTES.find(([r]) => r === "/forms/:id/responses")![1]);
    expect(helpFor("/forms/frm_1/responses/rsp_2")).toBe(HELP_ROUTES.find(([r]) => r === "/forms/:id/responses/:response")![1]);
  });

  it("gives the list its own words, not a form screen's", () => {
    expect(helpFor("/forms")).toBe(HELP_ROUTES.find(([r]) => r === "/forms")![1]);
  });
});
