// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import {
  FIELD_TYPES,
  validateDefinition,
  type FormDefinition,
} from "@codefoxai/pampas-core";
import { describe, expect, it } from "vitest";
import {
  applyGenerated,
  insertField,
  moveField,
  removeField,
  removeHiddenField,
  removeOption,
  removePage,
  removeVariable,
  updateField,
  updateSettings,
} from "./commands";
import { useBuilderStore } from "./store";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function parseDefinition(input: unknown): FormDefinition {
  const result = validateDefinition(input);
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.definition;
}

function fixture(): FormDefinition {
  return parseDefinition({
    schemaVersion: 1,
    pages: [{ id: "p1", title: "First" }, { id: "p2", title: "Second" }],
    fields: [
      {
        id: "f1",
        key: "email",
        type: "select",
        label: "Email",
        pageId: "p1",
        options: [{ id: "old_o1", label: "One" }, { id: "old_o2", label: "Two" }],
      },
      {
        id: "f2",
        key: "email_copy",
        type: "short_text",
        label: "Existing copy key",
        pageId: "p1",
      },
      { id: "f3", key: "age", type: "number", label: "Age", pageId: "p2" },
    ],
    logic: [],
    variables: [],
    hiddenFields: [],
    screens: { thankYou: { message: "Thanks" } },
  });
}

function fieldIds(def: FormDefinition, pageId: string): string[] {
  return def.fields.filter((field) => field.pageId === pageId).map((field) => field.id);
}

function renderBuilderHook(initial: Parameters<typeof useBuilderStore>[0]) {
  let current!: ReturnType<typeof useBuilderStore>;
  const container = document.createElement("div");
  const root = createRoot(container);

  function Harness() {
    current = useBuilderStore(initial);
    return null;
  }

  act(() => root.render(createElement(Harness)));
  return {
    result: {
      get current() {
        return current;
      },
    },
    unmount() {
      act(() => root.unmount());
    },
  };
}

describe("field commands", () => {
  it("inserts a minimal valid field for all 20 field types", () => {
    const empty = parseDefinition({
      schemaVersion: 1,
      pages: [{ id: "p1" }],
      fields: [],
      logic: [],
      variables: [],
      hiddenFields: [],
      screens: { thankYou: {} },
    });

    expect(FIELD_TYPES).toHaveLength(20);
    for (const [index, type] of FIELD_TYPES.entries()) {
      const def = insertField(type, "p1", 0, `field_${index}`).apply(empty);
      const result = validateDefinition(def);
      expect(result, type).toMatchObject({ ok: true });
    }
  });

  it("inserts, removes, and ignores missing field targets", () => {
    const original = fixture();
    const inserted = insertField("short_text", "p1", 1, "newfield").apply(original);
    expect(fieldIds(inserted, "p1")).toEqual(["f1", "newfield", "f2"]);
    expect(inserted.fields.find((field) => field.id === "newfield")?.key).toBe("short_text");

    const removed = removeField("newfield").apply(inserted);
    expect(removed).toEqual(original);
    expect(removeField("missing").apply(original)).toBe(original);
  });

  it("moves a field across pages at the requested page-relative index", () => {
    const moved = moveField("f1", "p2", 1).apply(fixture());
    expect(fieldIds(moved, "p1")).toEqual(["f2"]);
    expect(fieldIds(moved, "p2")).toEqual(["f3", "f1"]);
    expect(moved.fields.map((field) => field.id)).toEqual(["f2", "f3", "f1"]);
  });

  it("freezes auto-follow after a hand edit or when keys are locked", () => {
    const handEdited = updateField("f1", { key: "contact" }).apply(fixture());
    const renamed = updateField("f1", { label: "Work email" }).apply(handEdited);
    expect(renamed.fields.find((field) => field.id === "f1")?.key).toBe("contact");

    const locked = updateField("f1", { label: "Work email" }, { keysLocked: true }).apply(fixture());
    expect(locked.fields.find((field) => field.id === "f1")?.key).toBe("email");
  });

  it("removeOption drops the conditions that compare with the option and stays valid", () => {
    const original: FormDefinition = {
      ...fixture(),
      fields: fixture().fields.map((field) => (
        field.id === "f1"
          ? { ...field, type: "multi_select" as const, options: [...field.options!, { id: "old_o3", label: "Three" }] }
          : field
      )),
      logic: [
        {
          id: "single",
          when: { all: [{ source: "field:f1", operator: "includes", value: "old_o1" }] },
          then: [{ action: "show", fieldId: "f2" }],
        },
        {
          id: "list",
          when: {
            all: [
              { source: "field:f1", operator: "includes_any", value: ["old_o1", "old_o2"] },
              { source: "field:f3", operator: "gte", value: 18 },
            ],
          },
          then: [{ action: "show", fieldId: "f2" }],
        },
        {
          id: "untouched",
          when: { all: [{ source: "field:f1", operator: "includes", value: "old_o3" }] },
          then: [{ action: "hide", fieldId: "f2" }],
        },
      ],
    };
    expect(validateDefinition(original)).toMatchObject({ ok: true });

    const removed = removeOption("f1", "old_o1").apply(original);
    expect(removed.fields[0].options?.map((option) => option.id)).toEqual(["old_o2", "old_o3"]);
    expect(removed.logic.map((rule) => rule.id)).toEqual(["list", "untouched"]);
    expect(removed.logic[0].when).toEqual({
      all: [
        { source: "field:f1", operator: "includes_any", value: ["old_o2"] },
        { source: "field:f3", operator: "gte", value: 18 },
      ],
    });
    expect(removed.logic[1]).toBe(original.logic[2]);
    expect(validateDefinition(removed)).toMatchObject({ ok: true });

    const emptied = removeOption("f1", "old_o2").apply(removed);
    expect(emptied.logic[0].when).toEqual({ all: [{ source: "field:f3", operator: "gte", value: 18 }] });
    expect(removeOption("f1", "missing").apply(original)).toBe(original);
  });

  it("drops a rule whose root condition group loses every member", () => {
    const original: FormDefinition = {
      ...fixture(),
      logic: [
        {
          id: "condition_only",
          when: { any: [{ source: "field:f1", operator: "is_not_empty" }] },
          then: [{ action: "show", fieldId: "f2" }],
        },
      ],
    };

    expect(removeField("f1").apply(original).logic).toEqual([]);
  });

  it("partially prunes referenced conditions and actions in place", () => {
    const original: FormDefinition = {
      ...fixture(),
      logic: [
        {
          id: "partial",
          when: {
            all: [
              { source: "field:f1", operator: "is_not_empty" },
              { source: "field:f3", operator: "gte", value: 18 },
            ],
          },
          then: [
            { action: "require", fieldId: "f1" },
            {
              action: "calculate",
              variable: "score",
              op: "set",
              operand: { field: "f1" },
            },
            { action: "jump", pageId: "p2" },
          ],
        },
      ],
      variables: [{ name: "score", type: "number", initial: 0 }],
    };

    expect(removeField("f1").apply(original).logic).toEqual([
      {
        id: "partial",
        when: { all: [{ source: "field:f3", operator: "gte", value: 18 }] },
        then: [{ action: "jump", pageId: "p2" }],
      },
    ]);
  });
});

function redirectFixture(): FormDefinition {
  return parseDefinition({
    ...fixture(),
    screens: {
      welcome: { title: "Hi", redirectParams: { ref: "email" } },
      thankYou: {
        message: "Thanks",
        redirectUrl: "https://example.com/done",
        redirectParams: { contact: "email", age: "age" },
      },
    },
  });
}

describe("redirectParams guards", () => {
  it("removeField drops params pointing at the removed key on both screens and stays valid", () => {
    const removed = removeField("f1").apply(redirectFixture());
    expect(removed.screens.welcome?.redirectParams).toEqual({});
    expect(removed.screens.thankYou.redirectParams).toEqual({ age: "age" });
    expect(validateDefinition(removed)).toMatchObject({ ok: true });
  });
});

describe("renames keep piping", () => {
  function piped(): FormDefinition {
    return parseDefinition({
      schemaVersion: 1,
      pages: [{ id: "p1", title: "Hi @{hidden.src}" }],
      fields: [
        { id: "f1", key: "rating", type: "rating", label: "Rate us", pageId: "p1" },
        { id: "f2", key: "rating_2", type: "short_text", label: "Why @{field.rating|that}?", pageId: "p1" },
      ],
      logic: [{
        id: "r1",
        when: { all: [{ source: "hidden:src", operator: "is", value: "x" }] },
        then: [{ action: "calculate", variable: "score", op: "add", operand: { variable: "score" } }],
      }],
      variables: [{ name: "score", type: "number", initial: 0 }],
      hiddenFields: ["src"],
      screens: { thankYou: { title: "Thanks", message: "You chose @{field.rating|chosen}, @{field.rating_2} @{var.score}" } },
      settings: { closing: { closedMessage: "Bye @{field.rating}" } },
    });
  }

  it("rewrites a renamed field key everywhere it is piped, and only that key", () => {
    const next = updateField("f1", { key: "key_d" }).apply(piped());
    expect(next.screens.thankYou?.message).toBe("You chose @{field.key_d|chosen}, @{field.rating_2} @{var.score}");
    expect(next.fields[1].label).toBe("Why @{field.key_d|that}?");
    expect(next.settings.closing.closedMessage).toBe("Bye @{field.key_d}");
    expect(validateDefinition(next).ok).toBe(true);
  });
});

describe("page and form commands", () => {
  it("refuses to remove the last page and adopts removed-page fields into the previous page", () => {
    const removed = removePage("p2").apply(fixture());
    expect(removed.pages.map((page) => page.id)).toEqual(["p1"]);
    expect(fieldIds(removed, "p1")).toEqual(["f1", "f2", "f3"]);
    expect(removePage("p1").apply(removed)).toBe(removed);
    expect(validateDefinition(removed)).toMatchObject({ ok: true });
  });
});


describe("rule and settings commands", () => {

  it("merges a settings patch without touching other settings", () => {
    const cmd = updateSettings({ closing: { responseLimit: 100, closedMessage: "Closed." } });
    expect(cmd.label).toBe("Edit settings");

    const original = fixture();
    const updated = cmd.apply(original);
    expect(updated.settings.closing).toEqual({ responseLimit: 100, closedMessage: "Closed." });
    expect(updated.settings.captureUtm).toBe(true);
    expect(original.settings.closing).toEqual({});
    expect(validateDefinition(updated)).toMatchObject({ ok: true });
  });
});

function sourceRuleFixture(): FormDefinition {
  return {
    ...fixture(),
    fields: fixture().fields.map((field) =>
      field.id === "f2" ? { ...field, hint: "Campaign @{hidden.ref|none}" } : field,
    ),
    hiddenFields: ["ref"],
    variables: [
      { name: "score", type: "number", initial: 0 },
      { name: "total", type: "number", initial: 0 },
    ],
    logic: [
      {
        id: "hidden_and_field",
        when: {
          all: [
            { any: [{ source: "hidden:ref", operator: "is", value: "vip" }] },
            { source: "field:f3", operator: "gte", value: 18 },
          ],
        },
        then: [{ action: "show", fieldId: "f2" }],
      },
      {
        id: "score_only_action",
        when: { all: [{ source: "field:f1", operator: "is_not_empty" }] },
        then: [{ action: "calculate", variable: "score", op: "add", operand: { literal: 1 } }],
      },
      {
        id: "score_read",
        when: { all: [{ source: "field:f1", operator: "is_not_empty" }] },
        then: [
          { action: "calculate", variable: "total", op: "set", operand: { variable: "score" } },
          { action: "show", fieldId: "f2" },
        ],
      },
      {
        id: "score_condition_only",
        when: { any: [{ source: "variable:score", operator: "gte", value: 5 }] },
        then: [{ action: "hide", fieldId: "f2" }],
      },
    ],
  };
}

describe("hidden field and variable commands", () => {
  it("removeHiddenField prunes its conditions, keeps the rest, and leaves pipes alone", () => {
    const original = sourceRuleFixture();
    const removed = removeHiddenField("ref").apply(original);

    expect(removed.hiddenFields).toEqual([]);
    expect(removed.logic.map((rule) => rule.id)).toEqual([
      "hidden_and_field",
      "score_only_action",
      "score_read",
      "score_condition_only",
    ]);
    expect(removed.logic[0].when).toEqual({
      all: [{ source: "field:f3", operator: "gte", value: 18 }],
    });
    expect(removed.logic[1]).toBe(original.logic[1]);
    expect(removed.fields.find((field) => field.id === "f2")?.hint).toBe(
      "Campaign @{hidden.ref|none}",
    );
    expect(validateDefinition(removed)).toMatchObject({ ok: true });
    expect(removeHiddenField("missing").apply(original)).toBe(original);
  });

  it("removeVariable drops its calculate actions, emptied rules, and condition-only rules", () => {
    const original = sourceRuleFixture();
    const removed = removeVariable("score").apply(original);

    expect(removed.variables).toEqual([{ name: "total", type: "number", initial: 0 }]);
    // score_only_action loses its only action; score_condition_only loses its
    // only condition — both rules drop. score_read keeps its show action.
    expect(removed.logic.map((rule) => rule.id)).toEqual(["hidden_and_field", "score_read"]);
    expect(removed.logic[0]).toBe(original.logic[0]);
    expect(removed.logic[1].then).toEqual([{ action: "show", fieldId: "f2" }]);
    expect(validateDefinition(removed)).toMatchObject({ ok: true });
    expect(removeVariable("missing").apply(original)).toBe(original);
  });
});

describe("useBuilderStore", () => {
  it("roundtrips commands through undo and redo and tracks save state", () => {
    const original = fixture();
    const hook = renderBuilderHook({ definition: original, revision: 4, keysLocked: false });

    act(() => hook.result.current.dispatch(removeField("f1")));
    expect(hook.result.current.def.fields).toHaveLength(2);
    expect(hook.result.current).toMatchObject({ canUndo: true, canRedo: false, dirty: true, saveState: "saving" });

    act(() => hook.result.current.undo());
    expect(hook.result.current.def).toBe(original);
    expect(hook.result.current).toMatchObject({ canUndo: false, canRedo: true, dirty: false, saveState: "saved" });

    act(() => hook.result.current.redo());
    expect(hook.result.current.def.fields).toHaveLength(2);
    act(() => hook.result.current.markConflict(5));
    expect(hook.result.current.saveState).toBe("conflict");
    act(() => hook.result.current.markSaved(6, hook.result.current.def));
    expect(hook.result.current).toMatchObject({ dirty: false, saveState: "saved" });
    hook.unmount();
  });

  it("marks only the definition that was sent as saved, not an edit made after it", () => {
    const original = fixture();
    const hook = renderBuilderHook({ definition: original, revision: 4, keysLocked: false });

    act(() => hook.result.current.dispatch(removeField("f1")));
    const sent = hook.result.current.def;
    act(() => hook.result.current.dispatch(removeField("f2")));
    act(() => hook.result.current.markSaved(5, sent));
    expect(hook.result.current).toMatchObject({ dirty: true, saveState: "saving" });
    hook.unmount();
  });
});

describe("applyGenerated", () => {
  it("replaces the questions and keeps the draft's theme, settings, layout, variables, hidden fields and welcome screen", () => {
    const current = parseDefinition({
      ...fixture(),
      layout: "focus",
      theme: { accent: "#112233", customCss: ".card { color: red; }" },
      settings: {
        closing: { responseLimit: 50, closeAt: "2030-01-01T00:00:00.000Z" },
        locale: "fr",
        captureUtm: false,
        privacy: { url: "https://example.test/privacy" },
      },
      variables: [{ name: "score", type: "number", initial: 0 }],
      hiddenFields: ["source"],
      screens: { welcome: { title: "Welcome" }, thankYou: { message: "Thanks" } },
    });
    // What the generator returns: content only, everything else at its defaults.
    const generated = parseDefinition({
      schemaVersion: 1,
      pages: [{ id: "g1" }],
      fields: [{ id: "g_f1", key: "name", type: "short_text", label: "Name", pageId: "g1" }],
      screens: { thankYou: { message: "All done" } },
    });

    const next = applyGenerated(generated).apply(current);

    expect(next.fields.map((field) => field.id)).toEqual(["g_f1"]);
    expect(next.pages.map((page) => page.id)).toEqual(["g1"]);
    expect(next.screens.thankYou.message).toBe("All done");
    expect(next.theme).toEqual(current.theme);
    expect(next.settings).toEqual(current.settings);
    expect(next.layout).toBe("focus");
    expect(next.variables).toEqual(current.variables);
    expect(next.hiddenFields).toEqual(["source"]);
    expect(next.screens.welcome).toEqual({ title: "Welcome" });
    expect(validateDefinition(next).ok).toBe(true);
  });
});
