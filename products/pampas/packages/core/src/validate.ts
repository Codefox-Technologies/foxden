import { FormDefinitionSchema, type FormDefinition, type Condition, type ConditionGroup, CHOICE_TYPES } from "./schema";
import { NO_VALUE_OPERATORS, OPERATORS_BY_FAMILY, sourceFamily } from "./logic-meta";
import { normaliseText } from "./engine";
import { LIMITS, regexIsSafe } from "./limits";
import { checkImageUrl, checkUrl } from "./url-policy";

export interface Issue { path: string; code: string; message: string }
export type ValidateResult = { ok: true; definition: FormDefinition; stripped: string[] } | { ok: false; issues: Issue[] };

const TOP_LEVEL_KEYS = new Set(["schemaVersion", "pages", "fields", "logic", "variables", "hiddenFields", "screens", "layout", "theme", "settings"]);

export function validateDefinition(input: unknown, opts: { dev?: boolean } = {}): ValidateResult {
  const dev = opts.dev ?? false;
  // Measure the ORIGINAL input before stripping unknown keys, so a bogus top-level
  // key can't be used to smuggle an oversized blob past the size limit.
  const serialised = JSON.stringify(input ?? null);
  if (serialised.length > LIMITS.serialisedBytes) return { ok: false, issues: [{ path: "", code: "definition_too_large", message: `definition exceeds ${LIMITS.serialisedBytes} bytes` }] };

  const stripped: string[] = [];
  if (input && typeof input === "object" && !Array.isArray(input)) {
    const o = input as Record<string, unknown>;
    for (const k of Object.keys(o).sort()) if (!TOP_LEVEL_KEYS.has(k)) { stripped.push(k); }
    input = Object.fromEntries(Object.entries(o).filter(([k]) => TOP_LEVEL_KEYS.has(k)));
  }

  const parsed = FormDefinitionSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), code: i.message === "too_many_fields" || i.message === "too_many_rules" ? i.message : i.code, message: i.message })) };
  }
  const d = parsed.data;
  const issues: Issue[] = [];
  const pageIds = new Set(d.pages.map((p) => p.id));
  const fieldById = new Map(d.fields.map((f) => [f.id, f]));
  const keys = new Set<string>();
  const varNames = new Set(d.variables.map((v) => v.name));
  const ids = new Set<string>();

  d.fields.forEach((f, i) => {
    if (ids.has(f.id)) issues.push({ path: `fields.${i}.id`, code: "duplicate_id", message: `field id ${f.id} reused` });
    ids.add(f.id);
    if (keys.has(f.key)) issues.push({ path: `fields.${i}.key`, code: "duplicate_key", message: `field key ${f.key} reused` });
    keys.add(f.key);
    if (!pageIds.has(f.pageId)) issues.push({ path: `fields.${i}.pageId`, code: "unknown_page", message: `page ${f.pageId} not found` });
    if (CHOICE_TYPES.includes(f.type) && !(f.options && f.options.length)) issues.push({ path: `fields.${i}.options`, code: "options_required", message: `${f.type} needs options` });
    if (f.type === "matrix" && !(f.rows?.length && f.columns?.length)) issues.push({ path: `fields.${i}.rows`, code: "matrix_shape", message: "matrix needs rows and columns" });
    if (f.validation.regex !== undefined && !regexIsSafe(f.validation.regex)) issues.push({ path: `fields.${i}.validation.regex`, code: "unsafe_regex", message: "regex failed the linear-time safety check" });
    if (f.scale && (f.type === "rating" || f.type === "opinion_scale")) {
      const floor = f.type === "rating" ? 1 : 0;
      const name = f.type === "rating" ? "rating scale" : "opinion scale";
      for (const property of ["min", "max"] as const) {
        if (f.scale[property] < floor || f.scale[property] > 10) {
          issues.push({
            path: `fields.${i}.scale.${property}`,
            code: "scale_range",
            message: `${name} ${property} must be between ${floor} and 10`,
          });
        }
      }
      if (f.scale.min > f.scale.max) {
        issues.push({
          path: `fields.${i}.scale.max`,
          code: "scale_order",
          message: `${name} maximum must not be less than its minimum`,
        });
      }
    }
    for (const [k, u] of [["layout.splitImageUrl", f.layout.splitImageUrl], ...(f.options ?? []).map((o, j) => [`options.${j}.imageUrl`, o.imageUrl] as const)] as const) {
      if (u !== undefined) { const c = checkImageUrl(u, dev); if (c) issues.push({ path: `fields.${i}.${k}`, code: c, message: `bad url at ${k}` }); }
    }
  });
  d.pages.forEach((p, i) => { if (p.coverImage) { const c = checkImageUrl(p.coverImage, dev); if (c) issues.push({ path: `pages.${i}.coverImage`, code: c, message: "bad cover image url" }); } });
  for (const [k, u] of [["logo", d.theme.logo], ["backgroundImage", d.theme.backgroundImage]] as const) {
    if (u !== undefined) { const c = checkImageUrl(u, dev); if (c) issues.push({ path: `theme.${k}`, code: c, message: `bad ${k} url` }); }
  }
  for (const [name, s] of [["welcome", d.screens.welcome], ["thankYou", d.screens.thankYou]] as const) {
    if (s?.coverImage !== undefined) {
      const c = checkImageUrl(s.coverImage, dev); if (c) issues.push({ path: `screens.${name}.coverImage`, code: c, message: "bad cover image url" });
    }
    if (s?.redirectUrl !== undefined) {
      const c = checkUrl(s.redirectUrl, dev); if (c) issues.push({ path: `screens.${name}.redirectUrl`, code: c, message: "redirectUrl failed the url policy" });
      if (/@\{/.test(s.redirectUrl)) issues.push({ path: `screens.${name}.redirectUrl`, code: "redirect_piped", message: "redirectUrl is never piped; use redirectParams" });
    }
    for (const [param, fk] of Object.entries(s?.redirectParams ?? {})) if (!keys.has(fk)) issues.push({ path: `screens.${name}.redirectParams.${param}`, code: "unknown_key", message: `field key ${fk} not found` });
  }
  if (d.settings.privacy.url !== undefined) {
    const c = checkUrl(d.settings.privacy.url, dev); if (c) issues.push({ path: "settings.privacy.url", code: c, message: "privacy url failed the url policy" });
  }

  const walk = (g: ConditionGroup | Condition, path: string, depth: number) => {
    if (depth > LIMITS.conditionDepth) { issues.push({ path, code: "condition_too_deep", message: `nesting exceeds ${LIMITS.conditionDepth}` }); return; }
    if ("operator" in g) {
      const [kind, ref] = g.source.split(":") as ["field" | "variable" | "hidden", string];
      if (kind === "field" && !fieldById.has(ref)) { issues.push({ path: `${path}.source`, code: "unknown_field", message: `field ${ref} not found` }); return; }
      if (kind === "variable" && !varNames.has(ref)) { issues.push({ path: `${path}.source`, code: "unknown_variable", message: `variable ${ref} not found` }); return; }
      if (kind === "hidden" && !d.hiddenFields.includes(ref)) { issues.push({ path: `${path}.source`, code: "unknown_hidden", message: `hidden field ${ref} not declared` }); return; }
      const fam = sourceFamily(d, g.source);
      if (fam && !OPERATORS_BY_FAMILY[fam].includes(g.operator)) {
        const what = kind === "field" ? fieldById.get(ref)!.type : `${fam} ${kind}`;
        issues.push({ path: `${path}.operator`, code: "operator_type_mismatch", message: `${g.operator} is not valid for ${what}` });
        return;
      }
      // A choice condition compares option ids; one the field no longer offers can never match.
      if (kind === "field" && (fam === "single" || fam === "multi") && g.value !== undefined && !NO_VALUE_OPERATORS.has(g.operator)) {
        // is / is_not compare as normalised text in the engine; the includes family compares exactly.
        const loose = g.operator === "is" || g.operator === "is_not";
        const ids = new Set((fieldById.get(ref)!.options ?? []).map((o) => (loose ? normaliseText(o.id) : o.id)));
        const values = Array.isArray(g.value) ? g.value : [g.value];
        const missing = values.find((v) => typeof v !== "string" || !ids.has(loose ? normaliseText(v) : v));
        if (missing !== undefined) issues.push({ path: `${path}.value`, code: "unknown_option", message: `${JSON.stringify(missing)} is not an option of field ${ref}` });
      }
      return;
    }
    const list = "all" in g ? g.all : g.any;
    list.forEach((c, i) => walk(c, `${path}.${"all" in g ? "all" : "any"}.${i}`, depth + 1));
  };
  d.logic.forEach((r, i) => {
    walk(r.when, `logic.${i}.when`, 1);
    r.then.forEach((a, j) => {
      const p = `logic.${i}.then.${j}`;
      if ("fieldId" in a && !fieldById.has(a.fieldId)) issues.push({ path: `${p}.fieldId`, code: "unknown_field", message: `field ${a.fieldId} not found` });
      // statement and section take no answer, so requiring one makes the form impossible to send.
      if (a.action === "require" && ["statement", "section"].includes(fieldById.get(a.fieldId)?.type ?? "")) issues.push({ path: `${p}.fieldId`, code: "require_not_answerable", message: `field ${a.fieldId} takes no answer and cannot be required` });
      if (a.action === "jump" && !pageIds.has(a.pageId)) issues.push({ path: `${p}.pageId`, code: "unknown_page", message: `page ${a.pageId} not found` });
      if (a.action === "calculate") {
        if (!varNames.has(a.variable)) issues.push({ path: `${p}.variable`, code: "unknown_variable", message: `variable ${a.variable} not found` });
        if ("field" in a.operand && !fieldById.has(a.operand.field)) issues.push({ path: `${p}.operand.field`, code: "unknown_field", message: `field ${a.operand.field} not found` });
        if ("variable" in a.operand && !varNames.has(a.operand.variable)) issues.push({ path: `${p}.operand.variable`, code: "unknown_variable", message: `variable ${a.operand.variable} not found` });
      }
    });
  });
  if (issues.length) return { ok: false, issues };
  return { ok: true, definition: d, stripped };
}
