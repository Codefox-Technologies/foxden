import { validationError, type Issue } from "@/lib/changesets/ops";
import { definedKeys, mapEntityRefs } from "@/lib/config/entity-refs";
import { isTemplateKey, namespacedKey } from "@/lib/config/keys";
import type { CoreFile, TemplateMetaT } from "@/lib/config/sections/core";
import { parseWorkspaceFile } from "@/lib/config/workspace-file";
import { currencyDecimals } from "@/lib/io/cells";

/**
 * A template must be self-contained: everything it names by key is something it defines, so namespacing it
 * can't point outside the install. Webhook and mailbox endpoints are the exception: they hold secrets, so
 * the workspace makes its own.
 */

export interface TemplateFile { meta: TemplateMetaT; file: CoreFile }

export function parseTemplateFile(input: unknown): TemplateFile {
  const parsed = parseWorkspaceFile(input) as CoreFile & { $schema?: string };
  const { template: meta, $schema: _schema, ...file } = parsed;
  if (!meta) throw validationError([{ path: ["template"], code: "not_a_template", message: "A template file has a `template` section: its key, name and version." }]);
  // A template never changes the clock, currency or folders of the workspace it lands in.
  if ((file as Record<string, unknown>).workspace !== undefined) throw validationError([{ path: ["workspace"], code: "not_a_template", message: "A template doesn't carry the workspace's own settings." }]);
  const issues: Issue[] = [];
  const defined = definedKeys(file);
  mapEntityRefs(file, (kind, key, where) => {
    if (isTemplateKey(key)) issues.push({ path: where.split("."), code: "reserved_namespace", message: `${where}: a template names its own keys without "tpl." (the install adds it).` });
    else if (!defined[kind].has(key)) issues.push({ path: where.split("."), code: "not_self_contained", message: `${where} names ${kind} "${key}", which the template doesn't define.` });
    return key;
  });
  if (issues.length) throw validationError(issues, "That template isn't valid.");
  return { meta, file };
}

/**
 * Unless `template.keepCurrency`. Where the two currencies have different minor units, the numbers the
 * template holds for its money move with them: £5,000 (500000) becomes ¥5,000 (5000), never ¥500,000. A
 * key one type uses for money and another for something else, or for two currencies, is left as it is.
 */
export function localiseMoney(file: CoreFile, meta: { keepCurrency?: boolean }, currency: string): CoreFile {
  if (meta.keepCurrency || !file.types) return file;
  const factor = new Map<string, number | null>();
  for (const t of file.types) for (const f of t.fields ?? []) {
    const by = f.type === "currency" ? 10 ** (currencyDecimals(currency) - currencyDecimals(f.options?.currency as string | undefined)) : null;
    factor.set(f.key, factor.has(f.key) && factor.get(f.key) !== by ? null : by);
  }
  const localised: CoreFile = {
    ...file,
    types: file.types.map((t) => ({
      ...t,
      fields: t.fields?.map((f) => (f.type === "currency" ? { ...f, options: { ...(f.options ?? {}), currency } } : f)),
    })),
  };
  if ([...factor.values()].every((x) => x === null || x === 1)) return localised;
  const scale = (key: unknown, v: unknown): unknown => {
    const by = typeof key === "string" ? factor.get(key) : null;
    if (!by || by === 1) return v;
    if (typeof v === "number") return Math.round(by < 1 ? v / Math.round(1 / by) : v * by);
    return Array.isArray(v) ? v.map((x) => scale(key, x)) : v;
  };
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (!v || typeof v !== "object") return v;
    const o = Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, walk(x)]));
    if (typeof o.op === "string" && "right" in o) o.right = scale((o.left as { field?: unknown } | undefined)?.field, o.right);
    if ((o.event === "changed_to" || o.event === "changed_from") && "value" in o) o.value = scale(o.field, o.value);
    if (o.kind === "set_field" && "value" in o) o.value = scale(o.field, o.value);
    if (o.type === "currency" && typeof o.key === "string" && "default" in o) o.default = scale(o.key, o.default);
    return o;
  };
  return walk(localised) as CoreFile;
}

/** As `tpl.<namespace>.<key>`. */
export function namespaceFile(file: CoreFile, namespace: string): CoreFile {
  return mapEntityRefs(file, (_kind, key) => namespacedKey(namespace, key));
}
