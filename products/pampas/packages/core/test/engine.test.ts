import { describe, expect, it } from "vitest";
import { evaluate, isEmpty, validateDefinition, type FormDefinition } from "../src/index";

// `fields` is typed loosely (not `FormDefinition["fields"]`) because these fixtures omit
// zod-defaulted properties (required, prefillable, validation, ...); validateDefinition
// applies the defaults at runtime, so this is a type-only relaxation, not a behavior change.
function def(partial: Omit<Partial<FormDefinition>, "fields"> & { fields: Record<string, unknown>[] }): FormDefinition {
  const r = validateDefinition({ schemaVersion: 1, pages: [{ id: "p1" }, { id: "p2" }, { id: "p3" }], logic: [], variables: [], hiddenFields: [], screens: { thankYou: { message: "x" } }, ...partial });
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return r.definition;
}
const f = (id: string, type = "short_text", extra: object = {}) => ({ id, key: id, type, label: id, pageId: "p1", ...extra });
const ctx = { now: "2026-08-20", currentPageId: "p1", hidden: {} };

describe("evaluate", () => {
  it("shows every field by default and requires the required ones", () => {
    const d = def({ fields: [f("a", "short_text", { required: true }), f("b")] });
    const r = evaluate(d, {}, ctx);
    expect([...r.visible]).toEqual(["a", "b"]);
    expect([...r.required]).toEqual(["a"]);
    expect(r.nextPageId).toBe("p2");
  });
  it("hides and un-requires via a rule; hiddenByDefault starts hidden", () => {
    const d = def({ fields: [f("a", "yes_no"), f("b", "short_text", { required: true }), f("c", "short_text", { hiddenByDefault: true })],
      logic: [{ id: "r1", when: { all: [{ source: "field:a", operator: "is", value: true }] }, then: [{ action: "hide", fieldId: "b" }, { action: "show", fieldId: "c" }] }] });
    expect([...evaluate(d, {}, ctx).visible]).toEqual(["a", "b"]);
    const r = evaluate(d, { a: true }, ctx);
    expect([...r.visible]).toEqual(["a", "c"]);
    expect(r.required.has("b")).toBe(false);
  });
  it("hidden-source rule: a condition on a hidden field evaluates as empty", () => {
    const d = def({ fields: [f("gate", "yes_no"), f("x", "short_text"), f("y", "short_text")],
      logic: [
        { id: "r1", when: { all: [{ source: "field:gate", operator: "is", value: true }] }, then: [{ action: "hide", fieldId: "x" }] },
        { id: "r2", when: { all: [{ source: "field:x", operator: "is_not_empty" }] }, then: [{ action: "hide", fieldId: "y" }] },
      ] });
    const r = evaluate(d, { gate: true, x: "filled" }, ctx);
    expect(r.visible.has("x")).toBe(false);
    expect(r.visible.has("y")).toBe(true);
  });
  it("calculate over a hidden field's { field } operand reads as absent, not its retained answer", () => {
    const d = def({ fields: [f("gate", "yes_no"), f("a", "number")], variables: [{ name: "total", type: "number", initial: 10 }],
      logic: [
        { id: "r1", when: { all: [{ source: "field:gate", operator: "is", value: true }] }, then: [{ action: "hide", fieldId: "a" }] },
        { id: "r2", when: { all: [{ source: "field:gate", operator: "is_not_empty" }] }, then: [{ action: "calculate", variable: "total", op: "add", operand: { field: "a" } }] },
      ] });
    expect(evaluate(d, { gate: false, a: 5 }, ctx).variables.total).toBe(15);
    expect(evaluate(d, { gate: true, a: 5 }, ctx).variables.total).toBeNull();
  });
  it("last writer wins for show/hide; jump is first match; jump only on the current page", () => {
    const d = def({ fields: [f("a", "number")],
      logic: [
        { id: "r1", when: { all: [{ source: "field:a", operator: "gt", value: 5 }] }, then: [{ action: "hide", fieldId: "a" }] },
        { id: "r2", when: { all: [{ source: "field:a", operator: "gt", value: 5 }] }, then: [{ action: "show", fieldId: "a" }] },
        { id: "j1", when: { all: [{ source: "field:a", operator: "gt", value: 5 }] }, then: [{ action: "jump", pageId: "p3" }] },
        { id: "j2", when: { all: [{ source: "field:a", operator: "gt", value: 5 }] }, then: [{ action: "jump", pageId: "p2" }] },
      ] });
    const r = evaluate(d, { a: 9 }, ctx);
    expect(r.visible.has("a")).toBe(true);
    expect(r.nextPageId).toBe("p3");
  });
  it("a jump only moves forward: on its target page Next goes on in order, not back to itself", () => {
    const d = def({ pages: [{ id: "p1" }, { id: "p2" }, { id: "p3" }, { id: "p4" }],
      fields: [f("cust", "yes_no"), f("c", "short_text", { pageId: "p3" }), f("e", "short_text", { pageId: "p4" })],
      logic: [{ id: "j", when: { all: [{ source: "field:cust", operator: "is", value: false }] }, then: [{ action: "jump", pageId: "p3" }] }] });
    expect(evaluate(d, { cust: false }, ctx).nextPageId).toBe("p3");
    expect(evaluate(d, { cust: false }, { ...ctx, currentPageId: "p3" }).nextPageId).toBe("p4");
    expect(evaluate(d, { cust: false }, { ...ctx, currentPageId: "p4" }).nextPageId).toBeNull();
  });
  it("a jumped-over page's fields are not visible or required, whatever page is current", () => {
    const d = def({ fields: [f("cust", "yes_no"), f("acct", "short_text", { pageId: "p2", required: true }), f("c", "short_text", { pageId: "p3" })],
      logic: [
        { id: "j", when: { all: [{ source: "field:cust", operator: "is", value: false }] }, then: [{ action: "jump", pageId: "p3" }] },
        { id: "h", when: { all: [{ source: "field:acct", operator: "is_not_empty" }] }, then: [{ action: "hide", fieldId: "c" }] },
      ] });
    for (const currentPageId of ["p1", "p3"]) {
      const r = evaluate(d, { cust: false, acct: "retained" }, { ...ctx, currentPageId });
      expect(r.path).toEqual(["p1", "p3"]);
      expect(r.visible.has("acct")).toBe(false);
      expect(r.required.has("acct")).toBe(false);
      expect(r.visible.has("c")).toBe(true);   // the skipped answer reads as empty
    }
    const taken = evaluate(d, { cust: true }, { ...ctx, currentPageId: "p3" });
    expect(taken.path).toEqual(["p1", "p2", "p3"]);
    expect(taken.required.has("acct")).toBe(true);
  });
  it("calculate starts from initial each evaluation; divide by zero yields null", () => {
    const d = def({ fields: [f("a", "number"), f("b", "number")], variables: [{ name: "total", type: "number", initial: 10 }, { name: "ratio", type: "number", initial: 0 }],
      logic: [
        { id: "r1", when: { all: [{ source: "field:a", operator: "is_not_empty" }] }, then: [{ action: "calculate", variable: "total", op: "add", operand: { field: "a" } }] },
        { id: "r2", when: { all: [{ source: "field:b", operator: "is_not_empty" }] }, then: [{ action: "calculate", variable: "ratio", op: "set", operand: { field: "a" } }, { action: "calculate", variable: "ratio", op: "divide", operand: { field: "b" } }] },
      ] });
    expect(evaluate(d, { a: 5 }, ctx).variables.total).toBe(15);
    expect(evaluate(d, { a: 5 }, ctx).variables.total).toBe(15);
    expect(evaluate(d, { a: 5, b: 0 }, ctx).variables.ratio).toBeNull();
    expect(evaluate(d, { a: 6, b: 3 }, ctx).variables.ratio).toBe(2);
  });
  it("null propagates through calculate: a later op over a null variable stays null", () => {
    const d = def({ fields: [f("a", "number"), f("b", "number")], variables: [{ name: "ratio", type: "number", initial: 0 }],
      logic: [{ id: "r1", when: { all: [{ source: "field:a", operator: "is_not_empty" }] }, then: [
        { action: "calculate", variable: "ratio", op: "set", operand: { field: "a" } },
        { action: "calculate", variable: "ratio", op: "divide", operand: { field: "b" } },
        { action: "calculate", variable: "ratio", op: "add", operand: { literal: 5 } },
      ] }] });
    expect(evaluate(d, { a: 6, b: 0 }, ctx).variables.ratio).toBeNull();
    expect(evaluate(d, { a: 6, b: 3 }, ctx).variables.ratio).toBe(7);
  });
  it("text comparison trims, NFC-normalises and lowercases; numbers coerce; NaN is false", () => {
    const d = def({ fields: [f("t"), f("n", "number")],
      logic: [
        { id: "r1", when: { all: [{ source: "field:t", operator: "is", value: "Café" }] }, then: [{ action: "hide", fieldId: "n" }] },
        { id: "r2", when: { all: [{ source: "field:n", operator: "gt", value: 3 }] }, then: [{ action: "hide", fieldId: "t" }] },
      ] });
    expect(evaluate(d, { t: "  café " }, ctx).visible.has("n")).toBe(false);
    expect(evaluate(d, { n: "4" as unknown as number }, ctx).visible.has("t")).toBe(false);
    expect(evaluate(d, { n: "four" as unknown as number }, ctx).visible.has("t")).toBe(true);
  });
  it("dates compare as YYYY-MM-DD strings", () => {
    const d = def({ fields: [f("d", "date"), f("x")], logic: [{ id: "r", when: { all: [{ source: "field:d", operator: "before", value: "2026-01-01" }] }, then: [{ action: "hide", fieldId: "x" }] }] });
    expect(evaluate(d, { d: "2025-12-31" }, ctx).visible.has("x")).toBe(false);
    expect(evaluate(d, { d: "2026-01-01" }, ctx).visible.has("x")).toBe(true);
  });
  it("multi operators: includes_all", () => {
    const d = def({ fields: [f("m", "multi_select", { options: [{ id: "a", label: "A" }, { id: "b", label: "B" }, { id: "c", label: "C" }] }), f("x")],
      logic: [{ id: "r", when: { any: [{ source: "field:m", operator: "includes_all", value: ["a", "b"] }] }, then: [{ action: "hide", fieldId: "x" }] }] });
    expect(evaluate(d, { m: ["a", "b", "c"] }, ctx).visible.has("x")).toBe(false);
    expect(evaluate(d, { m: ["a"] }, ctx).visible.has("x")).toBe(true);
  });
  it("hidden: sources read ctx.hidden", () => {
    const d = def({ fields: [f("x")], hiddenFields: ["plan"], logic: [{ id: "r", when: { all: [{ source: "hidden:plan", operator: "is", value: "pro" }] }, then: [{ action: "hide", fieldId: "x" }] }] });
    expect(evaluate(d, {}, { ...ctx, hidden: { plan: "pro" } }).visible.has("x")).toBe(false);
  });
  it("text operators on a phone answer compare its E.164 number", () => {
    const rule = (operator: "is" | "is_not" | "contains" | "starts_with", value: string) => def({ fields: [f("ph", "phone"), f("x")],
      logic: [{ id: "r", when: { all: [{ source: "field:ph", operator, value }] }, then: [{ action: "hide", fieldId: "x" }] }] });
    const phone = { e164: "+14155550123", country: "US" };
    expect(evaluate(rule("starts_with", "+1"), { ph: phone }, ctx).visible.has("x")).toBe(false);
    expect(evaluate(rule("is", "+14155550123"), { ph: phone }, ctx).visible.has("x")).toBe(false);
    expect(evaluate(rule("is_not", "+447700900000"), { ph: phone }, ctx).visible.has("x")).toBe(false);
    expect(evaluate(rule("contains", "555"), { ph: phone }, ctx).visible.has("x")).toBe(false);
    expect(evaluate(rule("starts_with", "+44"), { ph: phone }, ctx).visible.has("x")).toBe(true);
  });
  it("a visibility cycle resolves to a fixed point without throwing", () => {
    const d = def({ fields: [f("a", "yes_no"), f("b", "yes_no")],
      logic: [
        { id: "r1", when: { all: [{ source: "field:a", operator: "is", value: true }] }, then: [{ action: "hide", fieldId: "b" }] },
        { id: "r2", when: { all: [{ source: "field:b", operator: "is", value: true }] }, then: [{ action: "hide", fieldId: "a" }] },
      ] });
    expect(() => evaluate(d, { a: true, b: true }, ctx)).not.toThrow();
  });
});

describe("isEmpty", () => {
  it("treats the bare 'Other' sentinel (no text typed yet) as empty", () => {
    expect(isEmpty("other:")).toBe(true);
  });
  it("does not treat a filled-in Other answer as empty", () => {
    expect(isEmpty("other:something")).toBe(false);
  });
  it("still treats undefined, null, and blank strings as empty", () => {
    expect(isEmpty(undefined)).toBe(true);
    expect(isEmpty(null as unknown as undefined)).toBe(true);
    expect(isEmpty("  ")).toBe(true);
  });
});
