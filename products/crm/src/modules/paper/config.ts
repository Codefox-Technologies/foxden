import type { CorsacPaperKind } from "@/db/schema";

/**
 * Which Corsac template a deal's paper is drawn from, and which box on it each
 * Fennec fact goes into — configuration, not constants. A template id in code
 * ties a Fennec release to a Corsac record somebody will re-upload; here, a
 * re-upload is a settings edit.
 *
 * Both are flat `string[]` settings of `key=value` pairs rather than a map,
 * for the reason `leads/stage-labels.ts` gives: `app_settings` stores one text
 * column, `list_settings` reports the shape an agent must send, and a map made
 * those two disagree once already.
 *
 *   paper_templates   nda=doc_1a2b            every brand
 *                     acme/nda=doc_9z8y       one brand (its slug), which wins
 *
 *   paper_fields      doc_1a2b.counterparty_name=fld_33
 *                     doc_1a2b.role.counterparty=Receiving Party
 *                     doc_1a2b.role.us=Codefox
 *
 * The field map is keyed by TEMPLATE id, not by kind: field ids belong to a
 * template, so two brands' NDAs never share one.
 */

/**
 * The facts Fennec can put on paper. Everything but the subject line is
 * something Fennec is authoritative about, and is locked; the subject line
 * (`purpose` or `scope`, whichever the template maps: `subjectFactOf`) is the one box a human may need to
 * change on the call, and never is.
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
 * Who each of the template's placeholder roles is. Every role must be one of
 * these — a template with a third party is refused rather than guessed at.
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

/** `"nda=doc_1, acme/sow=doc_2"` → validated, de-duplicated (last wins), in order. */
export function parsePaperTemplates(raw: unknown, refuse: (message: string) => never): string[] {
  const out = new Map<string, string>();
  for (const entry of entries(raw)) {
    const [key, templateId] = pair(entry, refuse, "nda=doc_1a2b");
    const slash = key.indexOf("/");
    const brand = slash < 0 ? null : key.slice(0, slash).trim();
    const kind = (slash < 0 ? key : key.slice(slash + 1)).trim();
    // A pipeline's paper kinds are data (DEAL-01), so any kind's key: list_paper_kinds names them.
    if (!SLUG.test(kind)) refuse(`“${kind}” is not an agreement kind's key, such as nda.`);
    if (brand !== null && !SLUG.test(brand)) refuse(`“${brand}” is not a brand slug.`);
    if (!ID.test(templateId)) refuse(`“${templateId}” is not a Corsac template id (doc_…).`);
    const normalized = brand ? `${brand}/${kind}` : kind;
    out.delete(normalized);
    out.set(normalized, templateId);
  }
  return [...out].map(([k, v]) => `${k}=${v}`);
}

/** The template for a brand's kind: the brand's own row, else the every-brand row, else none. */
export function templateFor(configured: readonly string[], brandSlug: string | null, kind: CorsacPaperKind): string | null {
  const map = new Map(configured.map((e) => e.split("=") as [string, string]));
  return (brandSlug ? map.get(`${brandSlug}/${kind}`) : undefined) ?? map.get(kind) ?? null;
}

/** Every template configured for a kind, whichever brand it is for — what an incoming document is recognised by. */
export function templatesOfKind(configured: readonly string[], kind: CorsacPaperKind): string[] {
  return configured
    .map((e) => e.split("=") as [string, string])
    .filter(([key]) => key === kind || key.endsWith(`/${kind}`))
    .map(([, id]) => id);
}

/** `"doc_1.counterparty_name=fld_3, doc_1.role.us=Codefox"` → validated, last wins. */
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

/** One template's slice of `paper_fields`. */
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
 * `paper_templates` after Settings' pickers: each kind picked for every brand
 * set to its template, or dropped when picked blank. A brand's own rows
 * (`acme/nda=…`) are kept: the pickers do not show them.
 */
export function withTemplatePicks(configured: readonly string[], picks: Readonly<Record<string, string>>): string[] {
  const kept = configured.filter((entry) => !(entry.slice(0, entry.indexOf("=")) in picks));
  return [...kept, ...Object.entries(picks).filter(([, id]) => id).map(([kind, id]) => `${kind}=${id}`)];
}

/** `paper_fields` with one template's slice replaced by `map`; every other template's entries stay. */
export function withTemplateMap(configured: readonly string[], templateId: string, map: TemplateMap): string[] {
  const prefix = `${templateId}.`;
  return [
    ...configured.filter((entry) => !entry.startsWith(prefix)),
    ...Object.entries(map.roles).filter(([, name]) => name).map(([role, name]) => `${prefix}role.${role}=${name}`),
    ...Object.entries(map.facts).filter(([, id]) => id).map(([fact, id]) => `${prefix}${fact}=${id}`),
  ];
}
