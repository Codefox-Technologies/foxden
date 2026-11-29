import { describe, expect, it } from "vitest";
import { validateField, validateAnswers, evaluate, validateDefinition } from "../src/index";

const fld = (type: string, extra: object = {}) => ({ id: "f", key: "f", type, label: "F", pageId: "p1", required: false, prefillable: false, hiddenByDefault: false, validation: {}, allowOther: false, randomize: false, multiple: false, layout: {}, ...extra }) as any;

describe("validateField", () => {
  it("email", () => { expect(validateField(fld("email"), "a@b.co")).toBeNull(); expect(validateField(fld("email"), "nope")).toBe("invalid_email"); });
  it("url", () => { expect(validateField(fld("url"), "https://x.y")).toBeNull(); expect(validateField(fld("url"), "x y")).toBe("invalid_url"); });
  it("number range and type", () => { expect(validateField(fld("number", { validation: { min: 1, max: 5 } }), 7)).toBe("out_of_range"); expect(validateField(fld("number"), "abc")).toBe("type_mismatch"); });
  it("text length + regex", () => {
    expect(validateField(fld("short_text", { validation: { maxLength: 3 } }), "abcd")).toBe("too_long");
    expect(validateField(fld("short_text", { validation: { regex: "^[A-Z]+$" } }), "abc")).toBe("pattern");
  });
  it("a stored pattern that fails the safety check is skipped, not run", () => {
    const started = performance.now();
    expect(validateField(fld("short_text", { validation: { regex: "^((a+))+$" } }), "a".repeat(40) + "!")).toBeNull();
    expect(performance.now() - started).toBeLessThan(100);
    expect(validateField(fld("short_text", { validation: { regex: "^\\d{3}-\\d{4}$" } }), "12-34")).toBe("pattern");
  });
  it("long_text hard cap",() => expect(validateField(fld("long_text"), "x".repeat(50_001))).toBe("too_long"));
  it("select must be a known option unless allowOther", () => {
    const f = fld("select", { options: [{ id: "a", label: "A" }] });
    expect(validateField(f, "a")).toBeNull(); expect(validateField(f, "z")).toBe("invalid_option");
    expect(validateField({ ...f, allowOther: true }, "other:zzz")).toBeNull();
  });
  it("multi_select min selections", () => {
    const f = fld("multi_select", { options: [{ id: "a", label: "A" }, { id: "b", label: "B" }], validation: { minSelections: 2 } });
    expect(validateField(f, ["a"])).toBe("too_few"); expect(validateField(f, ["a", "b"])).toBeNull();
  });
  it("date shape + range", () => { expect(validateField(fld("date"), "2026-13-01")).toBe("type_mismatch"); expect(validateField(fld("date", { validation: { minDate: "2026-01-01" } }), "2025-06-01")).toBe("date_range"); });
  it("yes_no boolean; rating within scale", () => {
    expect(validateField(fld("yes_no"), "yes")).toBe("type_mismatch");
    expect(validateField(fld("rating", { scale: { min: 1, max: 5 } }), 6)).toBe("out_of_range");
  });
});

describe("validateAnswers (server parity)", () => {
  const r = validateDefinition({ schemaVersion: 1, pages: [{ id: "p1" }], variables: [], hiddenFields: [], screens: { thankYou: { message: "x" } },
    fields: [{ id: "gate", key: "gate", type: "yes_no", label: "G", pageId: "p1" }, { id: "x", key: "x", type: "short_text", label: "X", pageId: "p1", required: true }],
    logic: [{ id: "r", when: { all: [{ source: "field:gate", operator: "is", value: true }] }, then: [{ action: "hide", fieldId: "x" }] }] });
  if (!r.ok) throw new Error("bad def");
  const d = r.definition;
  const ctx = { now: "2026-08-20", currentPageId: "p1", hidden: {} };
  it("flags a required visible field that is missing", () => expect(validateAnswers(d, { gate: false }, evaluate(d, { gate: false }, ctx))).toEqual([{ fieldId: "x", code: "required_missing" }]));
  it("flags an answer to a hidden field", () => expect(validateAnswers(d, { gate: true, x: "hi" }, evaluate(d, { gate: true, x: "hi" }, ctx))).toEqual([{ fieldId: "x", code: "hidden_field_answered" }]));
  it("flags unknown field ids", () => expect(validateAnswers(d, { gate: false, x: "ok", zz: 1 }, evaluate(d, { gate: false, x: "ok" }, ctx))).toEqual([{ fieldId: "zz", code: "unknown_field" }]));
});
