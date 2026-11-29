import {
  CHOICE_TYPES,
  type Action,
  type Condition,
  type ConditionGroup,
  type Field,
  type FieldType,
  type FormDefinition,
  type Page,
  type PortableSettings,
  type Rule,
  type Screen,
  type Theme,
} from "@codefoxai/pampas-core";
import { dedupeKey, deriveKey } from "./keys";
import type { Command } from "./types";

const FIELD_LABELS: Record<FieldType, string> = {
  short_text: "Short text",
  long_text: "Long text",
  email: "Email",
  phone: "Phone",
  url: "URL",
  number: "Number",
  select: "Select",
  multi_select: "Multi select",
  yes_no: "Yes / no",
  picture_choice: "Picture choice",
  date: "Date",
  rating: "Rating",
  opinion_scale: "Opinion scale",
  ranking: "Ranking",
  matrix: "Matrix",
  address: "Address",
  signature: "Signature",
  file_upload: "File upload",
  statement: "Statement",
  section: "Section",
};

const keysLockedFactories = new WeakMap<Command, (keysLocked: boolean) => Command>();

function command(label: string, apply: Command["apply"]): Command {
  return { label, apply };
}

function insertionPoint(
  fields: Field[],
  pageId: string,
  index: number,
  pages: Page[],
): number {
  const pageFields = fields.filter((field) => field.pageId === pageId);
  const target = Math.max(0, Math.min(index, pageFields.length));

  if (target < pageFields.length) return fields.indexOf(pageFields[target]);
  if (pageFields.length > 0) return fields.lastIndexOf(pageFields.at(-1)!) + 1;

  const pageIndex = pages.findIndex((page) => page.id === pageId);
  const nextPageField = fields.findIndex(
    (field) => pages.findIndex((page) => page.id === field.pageId) > pageIndex,
  );
  return nextPageField === -1 ? fields.length : nextPageField;
}

function insertFields(
  fields: Field[],
  additions: Field[],
  pageId: string,
  index: number,
  pages: Page[],
): Field[] {
  const at = insertionPoint(fields, pageId, index, pages);
  return [...fields.slice(0, at), ...additions, ...fields.slice(at)];
}

function baseField(type: FieldType, pageId: string, id: string): Field {
  const label = FIELD_LABELS[type];
  const field: Field = {
    id,
    key: deriveKey(label),
    type,
    label,
    pageId,
    required: false,
    prefillable: false,
    hiddenByDefault: false,
    validation: {},
    allowOther: false,
    randomize: false,
    multiple: false,
    layout: {},
  };

  if (CHOICE_TYPES.includes(type)) {
    field.options = [
      { id: `${id}_o1`, label: "Option 1" },
      { id: `${id}_o2`, label: "Option 2" },
    ];
  }
  if (type === "rating") field.scale = { min: 1, max: 5 };
  if (type === "opinion_scale") field.scale = { min: 0, max: 10 };
  if (type === "matrix") {
    field.rows = [
      { id: `${id}_r1`, label: "Row 1" },
      { id: `${id}_r2`, label: "Row 2" },
    ];
    field.columns = [
      { id: `${id}_c1`, label: "Column 1" },
      { id: `${id}_c2`, label: "Column 2" },
    ];
  }

  return field;
}

function freshCopiedOptions(
  options: Field["options"],
  idForIndex: (index: number) => string,
): Field["options"] {
  return options?.map((option, index) => ({ ...option, id: idForIndex(index) }));
}

export function insertField(
  type: FieldType,
  pageId: string,
  index: number,
  id: string,
): Command {
  return command(`Insert ${FIELD_LABELS[type]}`, (def) => {
    if (!def.pages.some((page) => page.id === pageId)) return def;
    const field = baseField(type, pageId, id);
    field.key = dedupeKey(field.key, new Set(def.fields.map((item) => item.key)));
    return { ...def, fields: insertFields(def.fields, [field], pageId, index, def.pages) };
  });
}

function isConditionGroup(
  item: Condition | ConditionGroup,
): item is ConditionGroup {
  return "all" in item || "any" in item;
}

/** `edit` keeps a condition (the same object), replaces it, or drops it (null). */
function pruneConditionGroup(
  group: ConditionGroup,
  edit: (condition: Condition) => Condition | null,
): ConditionGroup | null {
  const members = "all" in group ? group.all : group.any;
  const retained: Array<Condition | ConditionGroup> = [];
  let changed = false;

  for (const member of members) {
    const pruned = isConditionGroup(member) ? pruneConditionGroup(member, edit) : edit(member);
    if (pruned) retained.push(pruned);
    if (pruned !== member) changed = true;
  }

  if (retained.length === 0) return null;
  if (!changed) return group;
  return "all" in group ? { all: retained } : { any: retained };
}

/**
 * Drops every condition on `source` (an emptied group with it, and a rule
 * whose `when` or `then` empties), plus every action `dropAction` matches.
 * Rules untouched by both keep their identity.
 */
function pruneLogic(
  logic: Rule[],
  source: string,
  dropAction: (action: Action) => boolean,
): Rule[] {
  return logic.flatMap((rule) => {
    const when = pruneConditionGroup(rule.when, (condition) =>
      condition.source === source ? null : condition,
    );
    if (!when) return [];

    const then = rule.then.filter((action) => !dropAction(action));
    if (then.length === 0) return [];
    if (when === rule.when && then.length === rule.then.length) return [rule];
    return [{ ...rule, when, then }];
  });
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

/**
 * Rewrites redirectParams entries whose value is `fromKey` on both screens:
 * to `toKey` on a field-key rename, or dropped entirely when `toKey` is null
 * (field removal). Returns the same screens object when nothing matches.
 */
function remapRedirectParams(
  screens: FormDefinition["screens"],
  fromKey: string,
  toKey: string | null,
): FormDefinition["screens"] {
  let changed = false;
  const next = { ...screens };
  for (const name of ["welcome", "thankYou"] as const) {
    const screen = next[name];
    const params = screen?.redirectParams;
    if (!screen || !params) continue;
    const entries = Object.entries(params);
    if (!entries.some(([, key]) => key === fromKey)) continue;
    changed = true;
    const remapped = entries.flatMap(([param, key]): Array<[string, string]> => {
      if (key !== fromKey) return [[param, key]];
      return toKey === null ? [] : [[param, toKey]];
    });
    next[name] = { ...screen, redirectParams: Object.fromEntries(remapped) };
  }
  return changed ? next : screens;
}

type PipePrefix = "field" | "hidden" | "var";

function renamePipeTokens(text: string | undefined, prefix: PipePrefix, from: string, to: string) {
  if (!text?.includes(`@{${prefix}.${from}`)) return text;
  // keys are [a-z0-9_], so they need no escaping; the lookahead stops `rating` matching `rating_2`
  return text.replace(new RegExp(`@\\{${prefix}\\.${from}(?=[|}])`, "g"), `@{${prefix}.${to}`);
}

/**
 * Rewrites `@{<prefix>.<from>…}` to `@{<prefix>.<to>…}` in every piped text:
 * field labels, hints, placeholders and option/row/column labels, page titles,
 * both screens, and the closed message. A rename that left them would show
 * respondents the raw fallback. Returns `def` itself when nothing mentions `from`.
 */
export function renamePipes(def: FormDefinition, prefix: PipePrefix, from: string, to: string): FormDefinition {
  if (from === to || !JSON.stringify(def).includes(`@{${prefix}.${from}`)) return def;
  const text = (value: string | undefined) => renamePipeTokens(value, prefix, from, to);
  const options = (list: Field["options"]) => list?.map((option) => ({ ...option, label: text(option.label) ?? option.label }));
  const screens = { ...def.screens };
  for (const name of ["welcome", "thankYou"] as const) {
    const screen = screens[name];
    if (screen) screens[name] = { ...screen, title: text(screen.title), message: text(screen.message) };
  }
  const closing = def.settings.closing;
  return {
    ...def,
    fields: def.fields.map((field) => ({
      ...field,
      label: text(field.label) ?? field.label,
      hint: text(field.hint),
      placeholder: text(field.placeholder),
      options: options(field.options),
      rows: options(field.rows),
      columns: options(field.columns),
    })),
    pages: def.pages.map((page) => ({ ...page, title: text(page.title) })),
    screens,
    settings: closing?.closedMessage === undefined
      ? def.settings
      : { ...def.settings, closing: { ...closing, closedMessage: text(closing.closedMessage) } },
  };
}

function renameConditionSource(group: ConditionGroup, from: string, to: string): ConditionGroup {
  const rename = (member: Condition | ConditionGroup): Condition | ConditionGroup => (
    isConditionGroup(member)
      ? renameConditionSource(member, from, to)
      : member.source === from ? { ...member, source: to } : member
  );
  return "all" in group ? { all: group.all.map(rename) } : { any: group.any.map(rename) };
}

/** Renames a hidden field, and every rule condition and piped text that names it. */
export function renameHiddenField(from: string, to: string): Command {
  return command("Rename hidden field", (def) => {
    if (from === to || !def.hiddenFields.includes(from)) return def;
    return {
      ...renamePipes(def, "hidden", from, to),
      hiddenFields: def.hiddenFields.map((item) => (item === from ? to : item)),
      logic: def.logic.map((rule) => ({ ...rule, when: renameConditionSource(rule.when, `hidden:${from}`, `hidden:${to}`) })),
    };
  });
}

/** Renames a variable, and every rule and piped text that names it. */
export function renameVariable(from: string, to: string): Command {
  return command("Rename variable", (def) => {
    if (from === to || !def.variables.some((variable) => variable.name === from)) return def;
    return {
      ...renamePipes(def, "var", from, to),
      variables: def.variables.map((variable) => (variable.name === from ? { ...variable, name: to } : variable)),
      logic: def.logic.map((rule) => ({
        ...rule,
        when: renameConditionSource(rule.when, `variable:${from}`, `variable:${to}`),
        then: rule.then.map((action) => {
          if (action.action !== "calculate") return action;
          const operand = "variable" in action.operand && action.operand.variable === from
            ? { variable: to }
            : action.operand;
          return { ...action, variable: action.variable === from ? to : action.variable, operand };
        }),
      })),
    };
  });
}

export function removeField(fieldId: string): Command {
  return command("Remove field", (def) => {
    const field = def.fields.find((item) => item.id === fieldId);
    if (!field) return def;
    return {
      ...def,
      fields: def.fields.filter((item) => item.id !== fieldId),
      logic: pruneLogic(def.logic, `field:${fieldId}`, (action) =>
        actionReferencesField(action, fieldId),
      ),
      screens: remapRedirectParams(def.screens, field.key, null),
    };
  });
}

/**
 * Drops a choice option and, as removing a field does for the field, every
 * condition that compares with it: a list of options loses the id (and the
 * condition goes once the list is empty), a single value goes with it.
 */
export function removeOption(fieldId: string, optionId: string): Command {
  return command("Remove option", (def) => {
    const field = def.fields.find((item) => item.id === fieldId);
    if (!field?.options?.some((option) => option.id === optionId)) return def;
    const source = `field:${fieldId}`;
    const edit = (condition: Condition): Condition | null => {
      if (condition.source !== source) return condition;
      if (Array.isArray(condition.value)) {
        if (!condition.value.includes(optionId)) return condition;
        const value = condition.value.filter((item) => item !== optionId);
        return value.length ? { ...condition, value } : null;
      }
      return condition.value === optionId ? null : condition;
    };
    const logic = def.logic.flatMap((rule) => {
      const when = pruneConditionGroup(rule.when, edit);
      if (!when) return [];
      return when === rule.when ? [rule] : [{ ...rule, when }];
    });
    return {
      ...def,
      fields: def.fields.map((item) => (
        item.id === fieldId
          ? { ...item, options: item.options?.filter((option) => option.id !== optionId) }
          : item
      )),
      logic,
    };
  });
}

export function removeHiddenField(key: string): Command {
  return command("Remove hidden field", (def) => {
    if (!def.hiddenFields.includes(key)) return def;
    return {
      ...def,
      hiddenFields: def.hiddenFields.filter((item) => item !== key),
      // No action can reference a hidden field; pipes stay and render fallbacks.
      logic: pruneLogic(def.logic, `hidden:${key}`, () => false),
    };
  });
}

export function removeVariable(name: string): Command {
  return command("Remove variable", (def) => {
    if (!def.variables.some((variable) => variable.name === name)) return def;
    return {
      ...def,
      variables: def.variables.filter((variable) => variable.name !== name),
      // Calculate actions targeting OR reading the variable drop with it;
      // pipes stay and render fallbacks.
      logic: pruneLogic(def.logic, `variable:${name}`, (action) =>
        action.action === "calculate" &&
        (action.variable === name ||
          ("variable" in action.operand && action.operand.variable === name)),
      ),
    };
  });
}

export function moveField(fieldId: string, toPageId: string, toIndex: number): Command {
  return command("Move field", (def) => {
    const field = def.fields.find((item) => item.id === fieldId);
    if (!field || !def.pages.some((page) => page.id === toPageId)) return def;
    const remaining = def.fields.filter((item) => item.id !== fieldId);
    const moved = { ...field, pageId: toPageId };
    return {
      ...def,
      fields: insertFields(remaining, [moved], toPageId, toIndex, def.pages),
    };
  });
}

export function updateField(
  fieldId: string,
  patch: Partial<Field>,
  opts?: { keysLocked?: boolean },
): Command {
  const build = (keysLocked: boolean): Command =>
    command("Update field", (def) => {
      const current = def.fields.find((field) => field.id === fieldId);
      if (!current) return def;

      const updated = { ...current, ...patch };
      if (
        !keysLocked &&
        patch.label !== undefined &&
        patch.key === undefined &&
        current.key === deriveKey(current.label)
      ) {
        const taken = new Set(
          def.fields.filter((field) => field.id !== fieldId).map((field) => field.key),
        );
        updated.key = dedupeKey(deriveKey(patch.label), taken);
      }

      const next = {
        ...def,
        fields: def.fields.map((field) => (field.id === fieldId ? updated : field)),
        screens: updated.key === current.key
          ? def.screens
          : remapRedirectParams(def.screens, current.key, updated.key),
      };
      return updated.key === current.key ? next : renamePipes(next, "field", current.key, updated.key);
    });

  const result = build(opts?.keysLocked === true);
  keysLockedFactories.set(result, build);
  return result;
}

export function commandWithKeysLocked(cmd: Command, keysLocked: boolean): Command {
  return keysLockedFactories.get(cmd)?.(keysLocked) ?? cmd;
}

export function duplicateField(fieldId: string, newId: string): Command {
  return command("Duplicate field", (def) => {
    const source = def.fields.find((field) => field.id === fieldId);
    if (!source) return def;

    const label = `${source.label} (copy)`;
    const copy: Field = {
      ...source,
      id: newId,
      label,
      key: dedupeKey(deriveKey(label), new Set(def.fields.map((field) => field.key))),
      options: freshCopiedOptions(source.options, (index) => `${newId}_o${index + 1}`),
      rows: freshCopiedOptions(source.rows, (index) => `${newId}_r${index + 1}`),
      columns: freshCopiedOptions(source.columns, (index) => `${newId}_c${index + 1}`),
    };
    const sourceIndex = def.fields.filter((field) => field.pageId === source.pageId).indexOf(source);
    return {
      ...def,
      fields: insertFields(def.fields, [copy], source.pageId, sourceIndex + 1, def.pages),
    };
  });
}

export function addPage(id: string): Command {
  return command("Add page", (def) => ({ ...def, pages: [...def.pages, { id }] }));
}

export function removePage(pageId: string): Command {
  return command("Remove page", (def) => {
    const pageIndex = def.pages.findIndex((page) => page.id === pageId);
    if (pageIndex === -1 || def.pages.length === 1) return def;

    const pages = def.pages.filter((page) => page.id !== pageId);
    const adoptionPage = pages[Math.max(0, pageIndex - 1)];
    return {
      ...def,
      pages,
      fields: def.fields.map((field) =>
        field.pageId === pageId ? { ...field, pageId: adoptionPage.id } : field,
      ),
      // a jump to the removed page goes, as an action on a removed field does (no condition reads a page)
      logic: pruneLogic(def.logic, `page:${pageId}`, (action) => action.action === "jump" && action.pageId === pageId),
    };
  });
}

export function movePage(pageId: string, toIndex: number): Command {
  return command("Move page", (def) => {
    const page = def.pages.find((item) => item.id === pageId);
    if (!page) return def;
    const pages = def.pages.filter((item) => item.id !== pageId);
    const index = Math.max(0, Math.min(toIndex, pages.length));
    pages.splice(index, 0, page);
    return { ...def, pages };
  });
}

export function updatePage(pageId: string, patch: Partial<Page>): Command {
  return command("Update page", (def) => {
    if (!def.pages.some((page) => page.id === pageId)) return def;
    return {
      ...def,
      pages: def.pages.map((page) => (page.id === pageId ? { ...page, ...patch } : page)),
    };
  });
}

export function updateScreen(
  screen: "welcome" | "thankYou",
  patch: Partial<Screen> | null,
): Command {
  return command("Update screen", (def) => {
    if (screen === "welcome" && patch === null) {
      if (!def.screens.welcome) return def;
      const { welcome: _welcome, ...screens } = def.screens;
      return { ...def, screens };
    }
    if (patch === null) return def;
    return {
      ...def,
      screens: {
        ...def.screens,
        [screen]: { ...def.screens[screen], ...patch },
      },
    };
  });
}

type FormMetaPatch = Pick<FormDefinition, "layout" | "hiddenFields" | "variables">;

export function updateFormMeta(patch: Partial<FormMetaPatch>): Command {
  return command("Update form", (def) => ({ ...def, ...patch }));
}

export function updateTheme(patch: Partial<Theme>): Command {
  return command("Update theme", (def) => {
    const theme: Partial<Theme> = { ...def.theme, ...patch };
    for (const key of Object.keys(patch) as Array<keyof Theme>) {
      if (patch[key] === undefined) delete theme[key];
    }
    return { ...def, theme: theme as Theme };
  });
}

/** Replaces, rather than merges, per-key values so a preset pick is one undo entry. */
export function selectThemePreset(presetId: string, preset: Partial<Theme>): Command {
  return command("Select theme preset", (def) => ({
    ...def,
    theme: {
      ...preset,
      presetId,
      density: preset.density ?? "regular",
      buttonStyle: preset.buttonStyle ?? "solid",
      progressStyle: preset.progressStyle ?? "bar",
      // Shipped presets carry none of these, so the author's work survives a pick;
      // a saved instance preset captured a full theme, so its own values apply.
      customCss: preset.customCss ?? def.theme.customCss,
      logo: preset.logo ?? def.theme.logo,
      backgroundImage: preset.backgroundImage ?? def.theme.backgroundImage,
      coverStyle: preset.coverStyle ?? def.theme.coverStyle,
    },
  }));
}

export function pasteFields(
  fields: Field[],
  pageId: string,
  index: number,
  idGen: () => string,
): Command {
  return command("Paste fields", (def) => {
    if (!def.pages.some((page) => page.id === pageId) || fields.length === 0) return def;

    const taken = new Set(def.fields.map((field) => field.key));
    const copies = fields.map((source) => {
      const id = idGen();
      const key = dedupeKey(source.key, taken);
      taken.add(key);
      return {
        ...source,
        id,
        key,
        pageId,
        options: source.options?.map((option) => ({ ...option, id: idGen() })),
        rows: source.rows?.map((row) => ({ ...row, id: idGen() })),
        columns: source.columns?.map((column) => ({ ...column, id: idGen() })),
      };
    });

    return {
      ...def,
      fields: insertFields(def.fields, copies, pageId, index, def.pages),
    };
  });
}

export function addRule(id: string): Command {
  return command("Add rule", (def) => {
    const first = def.fields[0];
    if (!first) return def;
    const rule: Rule = {
      id,
      when: { all: [{ source: `field:${first.id}`, operator: "is_not_empty" }] },
      then: [{ action: "show", fieldId: first.id }],
    };
    return { ...def, logic: [...def.logic, rule] };
  });
}

export function removeRule(ruleId: string): Command {
  return command("Remove rule", (def) => {
    if (!def.logic.some((rule) => rule.id === ruleId)) return def;
    return { ...def, logic: def.logic.filter((rule) => rule.id !== ruleId) };
  });
}

export function updateRule(
  ruleId: string,
  patch: Partial<Pick<Rule, "when" | "then">>,
): Command {
  return command("Update rule", (def) => {
    if (!def.logic.some((rule) => rule.id === ruleId)) return def;
    return {
      ...def,
      logic: def.logic.map((rule) => (rule.id === ruleId ? { ...rule, ...patch } : rule)),
    };
  });
}

export function moveRule(ruleId: string, toIndex: number): Command {
  return command("Move rule", (def) => {
    const rule = def.logic.find((item) => item.id === ruleId);
    if (!rule) return def;
    const logic = def.logic.filter((item) => item.id !== ruleId);
    const index = Math.max(0, Math.min(toIndex, logic.length));
    logic.splice(index, 0, rule);
    return { ...def, logic };
  });
}

export function updateSettings(patch: Partial<PortableSettings>): Command {
  return command("Edit settings", (def) => ({
    ...def,
    settings: { ...def.settings, ...patch },
  }));
}

/**
 * Apply an AI-generated definition to an existing draft. The generator returns
 * only the content (pages, fields, logic, thank-you screen); its theme,
 * settings, layout, variables, hidden fields and welcome screen are stripped to
 * defaults, so replacing the whole definition would wipe the draft's own. Keep
 * everything the generator does not own.
 */
export function applyGenerated(generated: FormDefinition): Command {
  return command("Generate form", (def) => ({
    ...def,
    pages: generated.pages,
    fields: generated.fields,
    logic: generated.logic,
    screens: { ...def.screens, thankYou: generated.screens.thankYou },
  }));
}
