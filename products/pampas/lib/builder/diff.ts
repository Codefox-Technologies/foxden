import type { Field, FieldType, FormDefinition, Option } from "@codefoxai/pampas-core";

type FieldSummary = Pick<Field, "id" | "key" | "label" | "type">;

export type DefinitionDiff = {
  fieldsAdded: FieldSummary[];
  fieldsRemoved: FieldSummary[];
  fieldsRetyped: Array<{ id: string; key: string; from: FieldType; to: FieldType }>;
  requiredToggled: Array<{ id: string; key: string; required: boolean }>;
  optionsAdded: Array<{ fieldKey: string; label: string }>;
  optionsRemoved: Array<{ fieldKey: string; label: string }>;
  rulesAdded: number;
  rulesRemoved: number;
};

function optionChanges(
  fieldKey: string,
  previous: readonly Option[] | undefined,
  next: readonly Option[] | undefined,
): Pick<DefinitionDiff, "optionsAdded" | "optionsRemoved"> {
  const previousById = new Map((previous ?? []).map((option) => [option.id, option]));
  const nextById = new Map((next ?? []).map((option) => [option.id, option]));
  return {
    optionsAdded: [...nextById.values()]
      .filter((option) => !previousById.has(option.id))
      .map((option) => ({ fieldKey, label: option.label })),
    optionsRemoved: [...previousById.values()]
      .filter((option) => !nextById.has(option.id))
      .map((option) => ({ fieldKey, label: option.label })),
  };
}

export function definitionDiff(
  previous: FormDefinition | null,
  next: FormDefinition,
): DefinitionDiff {
  const previousFields = previous?.fields ?? [];
  const previousById = new Map(previousFields.map((field) => [field.id, field]));
  const nextById = new Map(next.fields.map((field) => [field.id, field]));
  const diff: DefinitionDiff = {
    fieldsAdded: next.fields
      .filter((field) => !previousById.has(field.id))
      .map(({ id, key, label, type }) => ({ id, key, label, type })),
    fieldsRemoved: previousFields
      .filter((field) => !nextById.has(field.id))
      .map(({ id, key, label, type }) => ({ id, key, label, type })),
    fieldsRetyped: [],
    requiredToggled: [],
    optionsAdded: [],
    optionsRemoved: [],
    rulesAdded: 0,
    rulesRemoved: 0,
  };

  for (const field of next.fields) {
    const previousField = previousById.get(field.id);
    if (!previousField) {
      diff.optionsAdded.push(...optionChanges(field.key, undefined, field.options).optionsAdded);
      continue;
    }
    if (field.type !== previousField.type) {
      diff.fieldsRetyped.push({
        id: field.id,
        key: field.key,
        from: previousField.type,
        to: field.type,
      });
    }
    if (field.required !== previousField.required) {
      diff.requiredToggled.push({ id: field.id, key: field.key, required: field.required });
    }
    const options = optionChanges(field.key, previousField.options, field.options);
    diff.optionsAdded.push(...options.optionsAdded);
    diff.optionsRemoved.push(...options.optionsRemoved);
  }

  for (const field of previousFields) {
    if (nextById.has(field.id)) continue;
    diff.optionsRemoved.push(...optionChanges(field.key, field.options, undefined).optionsRemoved);
  }

  const previousRules = new Set((previous?.logic ?? []).map((rule) => rule.id));
  const nextRules = new Set(next.logic.map((rule) => rule.id));
  diff.rulesAdded = [...nextRules].filter((id) => !previousRules.has(id)).length;
  diff.rulesRemoved = [...previousRules].filter((id) => !nextRules.has(id)).length;
  return diff;
}

function limitTightened(previous: number | undefined, next: number | undefined): boolean {
  return next !== undefined && next < (previous ?? Number.POSITIVE_INFINITY);
}

function acceptNarrowed(previous: readonly string[] | undefined, next: readonly string[] | undefined): boolean {
  if (!next?.length) return false;
  if (!previous?.length) return true;
  const nextValues = new Set(next.map((value) => value.toLowerCase()));
  return previous.some((value) => !nextValues.has(value.toLowerCase()));
}

export function uploadsTightened(previous: FormDefinition, next: FormDefinition): boolean {
  const nextById = new Map(next.fields.map((field) => [field.id, field]));
  return previous.fields.some((field) => {
    if (field.type !== "file_upload") return false;
    const nextField = nextById.get(field.id);
    if (!nextField || nextField.type !== "file_upload") return true;
    return limitTightened(field.validation.maxFiles, nextField.validation.maxFiles)
      || limitTightened(field.validation.maxFileBytes, nextField.validation.maxFileBytes)
      || acceptNarrowed(field.validation.accept, nextField.validation.accept);
  });
}
