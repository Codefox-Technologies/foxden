import {
  OPERATOR_LABELS,
  type Action,
  type Condition,
  type ConditionGroup,
  type Field,
  type FormDefinition,
  type Rule,
} from "@codefoxai/pampas-core";

export type FieldReferences = {
  rules: Array<{ ruleId: string; role: "condition" | "action" }>;
  pipes: Array<{ location: string }>;
  redirects: Array<{ location: string; param: string }>;
};

const PIPE_TOKEN = /@\{field\.([a-z][a-z0-9_]*)(?:\|[^}]*)?\}/g;

function isConditionGroup(
  item: Condition | ConditionGroup,
): item is ConditionGroup {
  return "all" in item || "any" in item;
}

function groupReferencesSource(group: ConditionGroup, source: string): boolean {
  const members = "all" in group ? group.all : group.any;
  return members.some((member) =>
    isConditionGroup(member)
      ? groupReferencesSource(member, source)
      : member.source === source,
  );
}

function actionReferencesField(action: Action, fieldId: string): boolean {
  if (
    (action.action === "show" || action.action === "hide" || action.action === "require") &&
    action.fieldId === fieldId
  ) {
    return true;
  }
  return action.action === "calculate" &&
    "field" in action.operand &&
    action.operand.field === fieldId;
}

function containsFieldPipe(text: string | undefined, key: string): boolean {
  if (!text) return false;
  return Array.from(text.matchAll(PIPE_TOKEN)).some((match) => match[1] === key);
}

export function findFieldReferences(
  def: FormDefinition,
  fieldId: string,
): FieldReferences {
  const rules: FieldReferences["rules"] = [];
  for (const rule of def.logic) {
    if (groupReferencesSource(rule.when, `field:${fieldId}`)) {
      rules.push({ ruleId: rule.id, role: "condition" });
    }
    if (rule.then.some((action) => actionReferencesField(action, fieldId))) {
      rules.push({ ruleId: rule.id, role: "action" });
    }
  }

  const field = def.fields.find((item) => item.id === fieldId);
  const pipes: FieldReferences["pipes"] = [];
  const redirects: FieldReferences["redirects"] = [];
  if (!field) return { rules, pipes, redirects };

  for (const [index, item] of def.fields.entries()) {
    for (const property of ["label", "hint", "placeholder"] as const) {
      if (containsFieldPipe(item[property], field.key)) {
        pipes.push({ location: `fields[${index}].${property}` });
      }
    }
  }

  for (const screenName of ["welcome", "thankYou"] as const) {
    const screen = def.screens[screenName];
    if (!screen) continue;
    for (const property of ["title", "message"] as const) {
      if (containsFieldPipe(screen[property], field.key)) {
        pipes.push({ location: `screens.${screenName}.${property}` });
      }
    }
    for (const [param, key] of Object.entries(screen.redirectParams ?? {})) {
      if (key === field.key) {
        redirects.push({
          location: `screens.${screenName}.redirectParams.${param}`,
          param,
        });
      }
    }
  }

  return { rules, pipes, redirects };
}

export type SourceKind = "hidden" | "variable";

export type SourceReferences = {
  rules: Array<{ ruleId: string; role: "condition" | "action" }>;
  pipes: Array<{ location: string }>;
};

const SOURCE_PIPE_TOKEN = /@\{(hidden|var)\.([a-z][a-z0-9_]*)(?:\|[^}]*)?\}/g;

const PIPE_PREFIX: Record<SourceKind, string> = { hidden: "hidden", variable: "var" };

function actionReferencesVariable(action: Action, name: string): boolean {
  return action.action === "calculate" &&
    (action.variable === name ||
      ("variable" in action.operand && action.operand.variable === name));
}

function containsSourcePipe(
  text: string | undefined,
  kind: SourceKind,
  name: string,
): boolean {
  if (!text) return false;
  return Array.from(text.matchAll(SOURCE_PIPE_TOKEN)).some(
    (match) => match[1] === PIPE_PREFIX[kind] && match[2] === name,
  );
}

export function findSourceReferences(
  def: FormDefinition,
  kind: SourceKind,
  name: string,
): SourceReferences {
  const rules: SourceReferences["rules"] = [];
  for (const rule of def.logic) {
    if (groupReferencesSource(rule.when, `${kind}:${name}`)) {
      rules.push({ ruleId: rule.id, role: "condition" });
    }
    if (kind === "variable" && rule.then.some((action) => actionReferencesVariable(action, name))) {
      rules.push({ ruleId: rule.id, role: "action" });
    }
  }

  const pipes: SourceReferences["pipes"] = [];
  for (const [index, field] of def.fields.entries()) {
    for (const property of ["label", "hint", "placeholder"] as const) {
      if (containsSourcePipe(field[property], kind, name)) {
        pipes.push({ location: `fields[${index}].${property}` });
      }
    }
  }
  for (const screenName of ["welcome", "thankYou"] as const) {
    const screen = def.screens[screenName];
    if (!screen) continue;
    for (const property of ["title", "message"] as const) {
      if (containsSourcePipe(screen[property], kind, name)) {
        pipes.push({ location: `screens.${screenName}.${property}` });
      }
    }
  }

  return { rules, pipes };
}

function groupHasHiddenSource(group: ConditionGroup): boolean {
  const members = "all" in group ? group.all : group.any;
  return members.some((member) =>
    isConditionGroup(member)
      ? groupHasHiddenSource(member)
      : member.source.startsWith("hidden:"),
  );
}

/**
 * Spec §5: the builder warns when a require/jump rule depends on `hidden:*`,
 * because hidden values are client-supplied.
 */
export function ruleTrustsHidden(rule: Rule): boolean {
  return (
    rule.then.some((action) => action.action === "require" || action.action === "jump") &&
    groupHasHiddenSource(rule.when)
  );
}

function sourceName(source: string, def: FormDefinition): string {
  if (source.startsWith("field:")) {
    const fieldId = source.slice("field:".length);
    return def.fields.find((field) => field.id === fieldId)?.label ?? fieldId;
  }
  if (source.startsWith("variable:")) return source.slice("variable:".length);
  if (source.startsWith("hidden:")) return source.slice("hidden:".length);
  return source;
}

/**
 * A condition's value as the builder shows it: a choice question's option id reads as its label,
 * a yes/no answer as Yes or No. An id the field no longer offers reads as itself.
 */
function describeValue(value: unknown, field?: Field): string {
  if (typeof value === "boolean" && field?.type === "yes_no") return value ? "Yes" : "No";
  if (typeof value === "string" && field) {
    const option = field.options?.find((candidate) => candidate.id === value);
    if (option) return option.label;
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) return value.map((item) => describeValue(item, field)).join(", ");
  return JSON.stringify(value) ?? String(value);
}

function describeCondition(condition: Condition, def: FormDefinition): string {
  const field = condition.source.startsWith("field:")
    ? def.fields.find((candidate) => candidate.id === condition.source.slice("field:".length))
    : undefined;
  const value = condition.value === undefined ? "" : ` ${describeValue(condition.value, field)}`;
  return `${sourceName(condition.source, def)} ${OPERATOR_LABELS[condition.operator]}${value}`;
}

function describeConditionGroup(
  group: ConditionGroup,
  def: FormDefinition,
  nested = false,
): string {
  const isAll = "all" in group;
  const members = isAll ? group.all : group.any;
  const description = members
    .map((member) =>
      isConditionGroup(member)
        ? describeConditionGroup(member, def, true)
        : describeCondition(member, def),
    )
    .join(isAll ? " and " : " or ");
  return nested && members.length > 1 ? `(${description})` : description;
}

function fieldName(fieldId: string, def: FormDefinition): string {
  return def.fields.find((field) => field.id === fieldId)?.label ?? fieldId;
}

function pageName(pageId: string, def: FormDefinition): string {
  const index = def.pages.findIndex((page) => page.id === pageId);
  if (index === -1) return pageId;
  return def.pages[index].title?.trim() || `Page ${index + 1}`;
}

function describeOperand(
  operand: Extract<Action, { action: "calculate" }>["operand"],
  def: FormDefinition,
): string {
  if ("field" in operand) return fieldName(operand.field, def);
  if ("variable" in operand) return operand.variable;
  return describeValue(operand.literal);
}

function describeAction(action: Action, def: FormDefinition): string {
  switch (action.action) {
    case "show":
    case "hide":
    case "require":
      return `${action.action} ${fieldName(action.fieldId, def)}`;
    case "jump":
      return `jump to ${pageName(action.pageId, def)}`;
    case "calculate":
      return `calculate ${action.variable} ${action.op} ${describeOperand(action.operand, def)}`;
  }
}

export function describeRule(rule: Rule, def: FormDefinition): string {
  const conditions = describeConditionGroup(rule.when, def);
  const actions = rule.then.map((action) => describeAction(action, def)).join(" and ");
  return `When ${conditions} then ${actions}`;
}
