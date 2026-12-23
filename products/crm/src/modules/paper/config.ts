import type { CorsacPaperKind } from "@/db/schema";

/**
 * Settings as flat `key=value` lists. `paper_templates`: `nda=doc_1a2b` for every brand, or
 * `acme/nda=doc_9z8y` for one brand (its slug), which wins. `paper_fields`:
 * `doc_1a2b.counterparty_name=fld_33`, `doc_1a2b.role.us=Codefox`, keyed by template id, not by kind,
 * because field ids belong to a template.
 */

/**
 * Fennec is authoritative about each of these, so they are locked, except the subject line (`purpose` or
 * `scope`, whichever the template maps), which a rep may need to change on the call and is never locked.
 */
export const PAPER_FACTS = [
  "counterparty_name",
  "signatory_name",
  "signatory_title",
  "signatory_email",
  "effective_date",
  "our_company_name",
  "our_signatory_name",
  "our_signatory_title",
  "purpose",
  "scope",
] as const;
export type PaperFact = (typeof PAPER_FACTS)[number];

/**
 * Every placeholder role must be one of these: a template with a third party is refused rather than
 * guessed at.
 */
export const PAPER_ROLES = ["counterparty", "us"] as const;
export type PaperRole = (typeof PAPER_ROLES)[number];

const ID = /^[A-Za-z0-9_-]{1,100}$/;
const SLUG = /^[a-z0-9][a-z0-9_-]{0,63}$/;

function entries(raw: unknown): string[] {
  const parts = Array.isArray(raw) ? raw.map((v) => String(v)) : String(raw ?? "").split(",");
  return parts.map((p) => p.trim()).filter(Boolean);
}

function pair(entry: string, refuse: (message: string) => never, example: string): [string, string] {
  const eq = entry.indexOf("=");
  if (eq < 0) refuse(`“${entry}” is not a pair; write it as ${example}.`);
  return [entry.slice(0, eq).trim(), entry.slice(eq + 1).trim()];
}

/** Duplicates: the last wins. */
export function parsePaperTemplates(raw: unknown, refuse: (message: string) => never): string[] {
  const out = new Map<string, string>();
  for (const entry of entries(raw)) {
    const [key, templateId] = pair(entry, refuse, "nda=doc_1a2b");
    const slash = key.indexOf("/");
    const brand = slash < 0 ? null : key.slice(0, slash).trim();
    const kind = (slash < 0 ? key : key.slice(slash + 1)).trim();
    // A pipeline's paper kinds are data, so any kind's key is accepted.
    if (!SLUG.test(kind)) refuse(`“${kind}” is not an agreement kind's key, such as nda.`);
    if (brand !== null && !SLUG.test(brand)) refuse(`“${brand}” is not a brand slug.`);
    if (!ID.test(templateId)) refuse(`“${templateId}” is not a Corsac template id (doc_…).`);
    const normalized = brand ? `${brand}/${kind}` : kind;
    out.delete(normalized);
    out.set(normalized, templateId);
  }
  return [...out].map(([k, v]) => `${k}=${v}`);
}

/** The brand's own row, else the every-brand row, else none. */
export function templateFor(configured: readonly string[], brandSlug: string | null, kind: CorsacPaperKind): string | null {
  const map = new Map(configured.map((e) => e.split("=") as [string, string]));
  return (brandSlug ? map.get(`${brandSlug}/${kind}`) : undefined) ?? map.get(kind) ?? null;
}

/** Whichever brand it is for: an incoming document is recognised by these. */
export function templatesOfKind(configured: readonly string[], kind: CorsacPaperKind): string[] {
  return configured
    .map((e) => e.split("=") as [string, string])
    .filter(([key]) => key === kind || key.endsWith(`/${kind}`))
    .map(([, id]) => id);
}

/** Duplicates: the last wins. */
export function parsePaperFields(raw: unknown, refuse: (message: string) => never): string[] {
  const out = new Map<string, string>();
  for (const entry of entries(raw)) {
    const [key, value] = pair(entry, refuse, "doc_1a2b.counterparty_name=fld_33");
    const dot = key.indexOf(".");
    if (dot < 0) refuse(`“${key}” needs the template id first, e.g. doc_1a2b.counterparty_name.`);
    const templateId = key.slice(0, dot);
    const target = key.slice(dot + 1);
    if (!ID.test(templateId)) refuse(`“${templateId}” is not a Corsac template id (doc_…).`);
    if (target.startsWith("role.")) {
      const role = target.slice("role.".length);
      if (!(PAPER_ROLES as readonly string[]).includes(role)) {
        refuse(`“${role}” is not a party Fennec can bind; use role.${PAPER_ROLES.join(" or role.")}.`);
      }
      if (!value || value.length > 80) refuse(`Give ${key} the template's role name, up to 80 characters.`);
    } else {
      if (!(PAPER_FACTS as readonly string[]).includes(target)) {
        refuse(`“${target}” is not a fact Fennec fills. Facts: ${PAPER_FACTS.join(", ")}.`);
      }
      if (!ID.test(value)) refuse(`“${value}” is not a Corsac field id (fld_…).`);
    }
    out.delete(key);
    out.set(key, value);
  }
  return [...out].map(([k, v]) => `${k}=${v}`);
}

export interface TemplateMap {
  facts: Partial<Record<PaperFact, string>>;
  roles: Partial<Record<PaperRole, string>>;
}

export function fieldMapFor(configured: readonly string[], templateId: string): TemplateMap {
  const map: TemplateMap = { facts: {}, roles: {} };
  const prefix = `${templateId}.`;
  for (const entry of configured) {
    if (!entry.startsWith(prefix)) continue;
    const eq = entry.indexOf("=");
    const target = entry.slice(prefix.length, eq);
    const value = entry.slice(eq + 1);
    if (target.startsWith("role.")) map.roles[target.slice(5) as PaperRole] = value;
    else map.facts[target as PaperFact] = value;
  }
  return map;
}

/**
 * A kind picked blank is dropped. A brand's own rows (`acme/nda=…`) are kept, because the pickers do not
 * show them.
 */
export function withTemplatePicks(configured: readonly string[], picks: Readonly<Record<string, string>>): string[] {
  const kept = configured.filter((entry) => !(entry.slice(0, entry.indexOf("=")) in picks));
  return [...kept, ...Object.entries(picks).filter(([, id]) => id).map(([kind, id]) => `${kind}=${id}`)];
}

/** Every other template's entries stay. */
export function withTemplateMap(configured: readonly string[], templateId: string, map: TemplateMap): string[] {
  const prefix = `${templateId}.`;
  return [
    ...configured.filter((entry) => !entry.startsWith(prefix)),
    ...Object.entries(map.roles).filter(([, name]) => name).map(([role, name]) => `${prefix}role.${role}=${name}`),
    ...Object.entries(map.facts).filter(([, id]) => id).map(([fact, id]) => `${prefix}${fact}=${id}`),
  ];
}
