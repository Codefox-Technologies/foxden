import { describe, expect, it } from "vitest";
import {
  validateDefinition,
  type Field,
  type FormDefinition,
  type Rule,
} from "@codefoxai/pampas-core";
import { definitionDiff, uploadsTightened } from "./diff";

function definition(fields: unknown[], logic: unknown[] = []): FormDefinition {
  const result = validateDefinition({
    schemaVersion: 1,
    pages: [{ id: "page_1" }],
    fields,
    logic,
    screens: { thankYou: { title: "Thanks" } },
  });
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.definition;
}

function field(
  id: string,
  key: string,
  type: Field["type"] = "short_text",
  extra: Record<string, unknown> = {},
) {
  return { id, key, type, label: key, pageId: "page_1", ...extra };
}

function rule(id: string): Rule {
  return {
    id,
    when: { all: [{ source: "field:kept", operator: "is_not_empty" }] },
    then: [{ action: "show", fieldId: "kept" }],
  };
}

describe("definitionDiff", () => {
  it("reports every bucket by stable field and option ids", () => {
    const previous = definition([
      field("kept", "old_key", "select", {
        label: "Old label",
        required: false,
        options: [
          { id: "kept_option", label: "Kept" },
          { id: "removed_option", label: "Removed" },
        ],
      }),
      field("removed", "removed_field", "email"),
    ], [rule("kept_rule"), rule("removed_rule")]);
    const next = definition([
      field("kept", "new_key", "multi_select", {
        label: "New label",
        required: true,
        options: [
          { id: "kept_option", label: "Kept renamed" },
          { id: "added_option", label: "Added" },
        ],
      }),
      field("added", "added_field", "number"),
    ], [rule("kept_rule"), rule("added_rule")]);

    expect(definitionDiff(previous, next)).toEqual({
      fieldsAdded: [{ id: "added", key: "added_field", label: "added_field", type: "number" }],
      fieldsRemoved: [{ id: "removed", key: "removed_field", label: "removed_field", type: "email" }],
      fieldsRetyped: [{ id: "kept", key: "new_key", from: "select", to: "multi_select" }],
      requiredToggled: [{ id: "kept", key: "new_key", required: true }],
      optionsAdded: [{ fieldKey: "new_key", label: "Added" }],
      optionsRemoved: [{ fieldKey: "new_key", label: "Removed" }],
      rulesAdded: 1,
      rulesRemoved: 1,
    });
  });

  it("treats every field, option, and rule as added on a first publish", () => {
    const next = definition([
      field("kept", "kept", "select", {
        options: [{ id: "first_option", label: "First" }],
      }),
    ], [rule("first_rule")]);

    expect(definitionDiff(null, next)).toEqual({
      fieldsAdded: [{ id: "kept", key: "kept", label: "kept", type: "select" }],
      fieldsRemoved: [],
      fieldsRetyped: [],
      requiredToggled: [],
      optionsAdded: [{ fieldKey: "kept", label: "First" }],
      optionsRemoved: [],
      rulesAdded: 1,
      rulesRemoved: 0,
    });
  });
});

describe("uploadsTightened", () => {
  const upload = (validation: Record<string, unknown> = {}) => definition([
    field("upload", "attachments", "file_upload", { validation }),
  ]);

  it("detects a removed or retyped upload field", () => {
    expect(uploadsTightened(upload(), definition([]))).toBe(true);
    expect(uploadsTightened(upload(), definition([field("upload", "attachments")]))).toBe(true);
  });

  it("detects reduced file limits and a newly bounded limit", () => {
    expect(uploadsTightened(upload({ maxFiles: 5 }), upload({ maxFiles: 4 }))).toBe(true);
    expect(uploadsTightened(upload({ maxFileBytes: 1_000 }), upload({ maxFileBytes: 999 }))).toBe(true);
    expect(uploadsTightened(upload(), upload({ maxFiles: 5 }))).toBe(true);
  });

  it("detects a narrowed accept list", () => {
    expect(uploadsTightened(
      upload({ accept: ["image/png", "image/jpeg"] }),
      upload({ accept: ["image/png"] }),
    )).toBe(true);
    expect(uploadsTightened(upload(), upload({ accept: ["application/pdf"] }))).toBe(true);
  });

  it("does not flag unchanged or widened upload constraints", () => {
    expect(uploadsTightened(
      upload({ maxFiles: 2, maxFileBytes: 1_000, accept: ["image/png"] }),
      upload({ maxFiles: 3, maxFileBytes: 2_000, accept: ["image/png", "image/jpeg"] }),
    )).toBe(false);
    expect(uploadsTightened(upload(), upload())).toBe(false);
    expect(uploadsTightened(definition([]), upload({ maxFiles: 1 }))).toBe(false);
  });
});
