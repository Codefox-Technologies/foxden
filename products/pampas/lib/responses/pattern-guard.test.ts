import { afterEach, describe, expect, it, vi } from "vitest";
import { evaluate, validateAnswers, validateDefinition, validateField, type Field } from "@codefoxai/pampas-core";
import { guardedPatternRunner } from "./pattern-guard";

// No groups, so the safety check accepts it, yet it grows with the fifth power of the answer's length.
const SLOW = "^a*a*a*a*a*$";
const SLOW_ANSWER = "a".repeat(400) + "!";

const field = (id: string, regex: string) =>
  ({ id, key: id, type: "short_text", label: id, pageId: "p1", required: false, prefillable: false, hiddenByDefault: false, validation: { regex }, allowOther: false, randomize: false, multiple: false, layout: {} }) as unknown as Field;

afterEach(() => vi.restoreAllMocks());

describe("guardedPatternRunner", () => {
  it("answers an ordinary pattern, match and no match", () => {
    const run = guardedPatternRunner("frm_test");
    expect(run("^\\d{3}-\\d{4}$", "555-1234", "f")).toBe(true);
    expect(run("^\\d{3}-\\d{4}$", "55-1234", "f")).toBe(false);
  });

  it("stops a slow pattern, skips it for the answer, and logs the form and field only", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const started = performance.now();
    expect(validateField(field("fld_slow", SLOW), SLOW_ANSWER, guardedPatternRunner("frm_test"))).toBeNull();
    expect(performance.now() - started).toBeLessThan(200);
    expect(warn).toHaveBeenCalledTimes(1);
    const line = String(warn.mock.calls[0][0]);
    expect(line).toContain("frm_test");
    expect(line).toContain("fld_slow");
    expect(line).not.toContain(SLOW);
    expect(line).not.toContain("aaaa");
  });

  it("spends at most the submission's budget across all its patterns", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const ids = Array.from({ length: 10 }, (_, i) => `f${i}`);
    const v = validateDefinition({ schemaVersion: 1, pages: [{ id: "p1" }], variables: [], hiddenFields: [], screens: { thankYou: { message: "x" } },
      fields: ids.map((id) => ({ id, key: id, type: "short_text", label: id, pageId: "p1", validation: { regex: SLOW } })) });
    if (!v.ok) throw new Error("bad definition");
    const answers = Object.fromEntries(ids.map((id) => [id, SLOW_ANSWER]));
    const r = evaluate(v.definition, answers, { now: "2026-11-29", currentPageId: "p1", hidden: {} });
    const started = performance.now();
    expect(validateAnswers(v.definition, answers, r, guardedPatternRunner("frm_test"))).toEqual([]);
    expect(performance.now() - started).toBeLessThan(600);
  });

  it("still refuses an answer a safe pattern does not match", () => {
    expect(validateField(field("f", "^\\d{3}-\\d{4}$"), "55-1234", guardedPatternRunner("frm_test"))).toBe("pattern");
    expect(validateField(field("f", "^\\d{3}-\\d{4}$"), "555-1234", guardedPatternRunner("frm_test"))).toBeNull();
  });
});
