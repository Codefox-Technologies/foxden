import { describe, expect, it } from "vitest";
import { validateDefinition, FIELD_TYPES } from "../src/index";

const minimal = {
  schemaVersion: 1,
  pages: [{ id: "p1" }],
  fields: [{ id: "f1", key: "name", type: "short_text", label: "Your name", pageId: "p1", required: true }],
  logic: [], variables: [], hiddenFields: [],
  screens: { thankYou: { message: "Thanks!" } },
  layout: "classic",
  theme: {},
  settings: {},
};

describe("validateDefinition", () => {
  it("accepts a minimal definition and fills defaults", () => {
    const r = validateDefinition(minimal);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.definition.fields[0].prefillable).toBe(false);
      expect(r.definition.settings.captureUtm).toBe(true);
      expect(r.definition.theme.customCss).toBe("");
    }
  });
  it("knows all 20 field types", () => {
    expect(FIELD_TYPES).toHaveLength(20);
    for (const type of FIELD_TYPES) {
      const r = validateDefinition({ ...minimal, fields: [{ id: "f1", key: "k", type, label: "L", pageId: "p1", options: ["select", "multi_select", "picture_choice", "ranking"].includes(type) ? [{ id: "o1", label: "A" }] : undefined, rows: type === "matrix" ? [{ id: "r1", label: "R" }] : undefined, columns: type === "matrix" ? [{ id: "c1", label: "C" }] : undefined }] });
      expect(r.ok, type).toBe(true);
    }
  });
  it("rejects duplicate field keys with a path", () => {
    const r = validateDefinition({ ...minimal, fields: [minimal.fields[0], { ...minimal.fields[0], id: "f2" }] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues[0]).toMatchObject({ path: "fields.1.key", code: "duplicate_key" });
  });
  it("rejects a field whose pageId does not exist", () => {
    const r = validateDefinition({ ...minimal, fields: [{ ...minimal.fields[0], pageId: "nope" }] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues[0].code).toBe("unknown_page");
  });
  it("type-checks operators against the source field", () => {
    const r = validateDefinition({ ...minimal, logic: [{ id: "r1", when: { all: [{ source: "field:f1", operator: "gt", value: 3 }] }, then: [{ action: "hide", fieldId: "f1" }] }] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues[0]).toMatchObject({ path: "logic.0.when.all.0.operator", code: "operator_type_mismatch" });
  });
  it("type-checks operators against variable and hidden sources", () => {
    const base = { ...minimal, variables: [{ name: "score", type: "number", initial: 0 }], hiddenFields: ["ref"] };
    const v = validateDefinition({ ...base, logic: [{ id: "r1", when: { all: [{ source: "variable:score", operator: "contains", value: "x" }] }, then: [{ action: "hide", fieldId: "f1" }] }] });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.issues[0]).toMatchObject({ path: "logic.0.when.all.0.operator", code: "operator_type_mismatch" });
    const h = validateDefinition({ ...base, logic: [{ id: "r1", when: { all: [{ source: "hidden:ref", operator: "gt", value: 3 }] }, then: [{ action: "hide", fieldId: "f1" }] }] });
    expect(h.ok).toBe(false);
    if (!h.ok) expect(h.issues[0]).toMatchObject({ path: "logic.0.when.all.0.operator", code: "operator_type_mismatch" });
  });
  it("rejects a choice condition whose value is not one of the field's options", () => {
    const pick = { id: "f2", key: "pick", type: "multi_select", label: "Pick", pageId: "p1", options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] };
    const rule = (operator: string, value: unknown) => ({ ...minimal, fields: [minimal.fields[0], pick], logic: [{ id: "r1", when: { all: [{ source: "field:f2", operator, value }] }, then: [{ action: "hide", fieldId: "f1" }] }] });
    for (const [operator, value] of [["includes", "gone"], ["includes_any", ["a", "gone"]], ["includes_all", ["gone"]]] as const) {
      const r = validateDefinition(rule(operator, value));
      expect(r.ok, operator).toBe(false);
      if (!r.ok) expect(r.issues[0]).toMatchObject({ path: "logic.0.when.all.0.value", code: "unknown_option" });
    }
    expect(validateDefinition(rule("includes_any", ["a", "b"])).ok).toBe(true);
    expect(validateDefinition(rule("is_empty", undefined)).ok).toBe(true);
    const single = { ...minimal, fields: [minimal.fields[0], { ...pick, type: "select" }], logic: [{ id: "r1", when: { all: [{ source: "field:f2", operator: "is", value: "gone" }] }, then: [{ action: "hide", fieldId: "f1" }] }] };
    const s = validateDefinition(single);
    expect(s.ok).toBe(false);
    if (!s.ok) expect(s.issues[0]).toMatchObject({ path: "logic.0.when.all.0.value", code: "unknown_option" });
  });
  it("rejects a require action on a field that takes no answer", () => {
    for (const type of ["statement", "section"]) {
      const r = validateDefinition({ ...minimal, fields: [minimal.fields[0], { id: "f2", key: "note", type, label: "Note", pageId: "p1" }], logic: [{ id: "r1", when: { all: [{ source: "field:f1", operator: "is_not_empty" }] }, then: [{ action: "require", fieldId: "f2" }] }] });
      expect(r.ok, type).toBe(false);
      if (!r.ok) expect(r.issues[0]).toMatchObject({ path: "logic.0.then.0.fieldId", code: "require_not_answerable" });
    }
  });
  it("enforces limits: >500 fields", () => {
    const fields = Array.from({ length: 501 }, (_, i) => ({ id: `f${i}`, key: `k${i}`, type: "short_text", label: "L", pageId: "p1" }));
    const r = validateDefinition({ ...minimal, fields });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues[0].code).toBe("too_many_fields");
  });
  it("rejects an unsafe regex", () => {
    const r = validateDefinition({ ...minimal, fields: [{ ...minimal.fields[0], validation: { regex: "(a+)+$" } }] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues[0].code).toBe("unsafe_regex");
  });
  it("reports the supported rating and opinion-scale ranges", () => {
    const rating = validateDefinition({
      ...minimal,
      fields: [{ ...minimal.fields[0], type: "rating", scale: { min: 1, max: 11 } }],
    });
    expect(rating.ok).toBe(false);
    if (!rating.ok) expect(rating.issues).toContainEqual({
      path: "fields.0.scale.max",
      code: "scale_range",
      message: "rating scale max must be between 1 and 10",
    });

    const opinion = validateDefinition({
      ...minimal,
      fields: [{ ...minimal.fields[0], type: "opinion_scale", scale: { min: -1, max: 10 } }],
    });
    expect(opinion.ok).toBe(false);
    if (!opinion.ok) expect(opinion.issues).toContainEqual({
      path: "fields.0.scale.min",
      code: "scale_range",
      message: "opinion scale min must be between 0 and 10",
    });
  });
  it("rejects a javascript: redirect and accepts https", () => {
    expect(validateDefinition({ ...minimal, screens: { thankYou: { redirectUrl: "javascript:alert(1)" } } }).ok).toBe(false);
    expect(validateDefinition({ ...minimal, screens: { thankYou: { redirectUrl: "https://codefox.ai/thanks" } } }).ok).toBe(true);
  });
  it("accepts a welcome coverImage and rejects a bad one with its path", () => {
    const ok = validateDefinition({ ...minimal, screens: { welcome: { title: "Hi", coverImage: "https://cdn.example/cover.png" }, thankYou: {} } });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.definition.screens.welcome?.coverImage).toBe("https://cdn.example/cover.png");
    const bad = validateDefinition({ ...minimal, screens: { welcome: { coverImage: "javascript:alert(1)" }, thankYou: {} } });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.issues[0]).toMatchObject({ path: "screens.welcome.coverImage", code: "url_scheme" });
  });
  it("checks the thankYou coverImage like page covers", () => {
    const bad = validateDefinition({ ...minimal, screens: { thankYou: { coverImage: "http://insecure.example/x.png" } } });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.issues[0]).toMatchObject({ path: "screens.thankYou.coverImage", code: "url_scheme" });
  });
  it("applies the URL policy to settings.privacy.url (http rejected outside dev)", () => {
    const bad = validateDefinition({ ...minimal, settings: { privacy: { url: "http://example.com/privacy" } } });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.issues[0]).toMatchObject({ path: "settings.privacy.url", code: "url_scheme" });
    expect(validateDefinition({ ...minimal, settings: { privacy: { url: "https://example.com/privacy" } } }).ok).toBe(true);
    expect(validateDefinition({ ...minimal, settings: { privacy: { url: "http://example.com/privacy" } } }, { dev: true }).ok).toBe(true);
  });
  it("strips unknown keys and reports them", () => {
    const r = validateDefinition({ ...minimal, customHeadHtml: "<script>", allowedOrigins: ["*"] });
    expect(r.ok).toBe(true);
    if (r.ok) expect((r as any).stripped).toEqual(["allowedOrigins", "customHeadHtml"]);
  });
  it("rejects an oversized definition hidden under an unknown key before stripping", () => {
    const r = validateDefinition({ ...minimal, junkBlob: "x".repeat(1_500_000) });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues[0].code).toBe("definition_too_large");
  });
});
