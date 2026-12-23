import {
  type CorsacDocument,
  type CorsacFailReason,
  type CorsacKeyHolder,
  getTemplate,
  listTemplates,
  whoAmI,
} from "@/modules/integrations/corsac/client";
import { fieldMapFor } from "./config";
import { planDraft } from "./plan";

/**
 * The prefill is keyed by the template's field ids, which Corsac shows nowhere a person would look, so
 * Settings lists them from this.
 */

interface TemplateRole {
  roleName: string;
  role: "signer" | "cc";
  fields: number;
}

interface TemplateField {
  id: string;
  type: string;
  label: string | null;
  required: boolean;
  readOnly: boolean;
  page: number;
  roleName: string | null;
}

interface TemplateDescription {
  id: string;
  title: string;
  roles: TemplateRole[];
  fields: TemplateField[];
}

type DescribeResult =
  | { ok: true; template: TemplateDescription }
  | { ok: false; error: string; reason: CorsacFailReason };

const REASON_TEXT: Record<CorsacFailReason, string> = {
  not_configured:
    "Corsac is not connected to Fennec yet. Ask whoever runs this server to connect it: they create a key in Corsac on Settings → People and add it to Fennec's setup.",
  auth: "Corsac refused the API key; it is wrong, revoked, expired or read-only.",
  not_found:
    "Corsac has no such document or template for this key: it was deleted in Corsac, or the key cannot see it. A template must be shared with the organisation, and the key must be the organisation service identity's key.",
  conflict: "Corsac refused the request in the template's current state.",
  invalid: "Corsac refused the request.",
  retry: "Corsac did not answer. Try again in a minute.",
};

/**
 * Corsac answers a deleted template and one the key cannot see with the same 404, so a `not_found` names
 * the template and both causes, deleted first. A person's key sees only that person's templates; the
 * organisation service identity's sees every template shared with the organisation.
 */
export function reasonText(reason: CorsacFailReason, detail?: string, templateId?: string): string {
  if (reason === "not_found" && templateId) return templateNotFoundText(templateId);
  return detail && reason === "invalid" ? `${REASON_TEXT.invalid} ${detail}` : REASON_TEXT[reason];
}

const noTemplateFor = (templateId: string) => `Corsac has no template ${templateId} for this instance's key: it was deleted in Corsac, or`;

/**
 * Must stay under the 500 characters a failed paper's card keeps of its error, for an id as long as Corsac
 * allows (100).
 */
function templateNotFoundText(templateId: string): string {
  return `${noTemplateFor(templateId)} the key cannot see it. If it was deleted, set another template and its field map in Settings → Integrations → Documents. If not, share the template with the organisation in Corsac and ask whoever runs this server for the organisation service identity's key.`;
}

interface KeyHolderCheck {
  /** As Corsac names them; null when Corsac did not say. */
  holder: CorsacKeyHolder | null;
  /** Set when the key is a person's, or Corsac could not say. */
  warning: string | null;
}

/**
 * A person's key works only for that person's templates and stops when they are switched off, so it is
 * warned about: the organisation service identity's is the one to hold. A Corsac too old to answer gets a
 * warning, not an error.
 */
export async function checkKeyHolder(who: typeof whoAmI = whoAmI): Promise<KeyHolderCheck> {
  const res = await who();
  if (!res.ok) {
    return res.reason === "auth"
      ? { holder: null, warning: reasonText("auth") }
      : { holder: null, warning: "Corsac did not say whose key this is: it may be older than its /api/v1/me." };
  }
  if (res.value.kind === "agent") return { holder: res.value, warning: null };
  return {
    holder: res.value,
    warning: `This is ${res.value.name}'s personal key: it sees only the templates they made, and stops working if they are switched off. Use the organisation service identity's key instead.`,
  };
}

interface TemplateCheck {
  templateId: string;
  usedFor: string[];
  title: string | null;
  error: string | null;
  reason: CorsacFailReason | null;
}

/** One row per template, from both places a template is set: a pipeline's paper kind and `paper_templates`. */
export async function checkPaperTemplates(
  configured: readonly string[],
  kinds: readonly { key: string; label: string; templateId: string | null }[],
  get: typeof getTemplate = getTemplate,
): Promise<TemplateCheck[]> {
  const usedFor = new Map<string, string[]>();
  const add = (id: string, use: string) => usedFor.set(id, [...new Set([...(usedFor.get(id) ?? []), use])]);
  for (const k of kinds) if (k.templateId) add(k.templateId, k.label);
  for (const entry of configured) {
    const [key, id] = entry.split("=") as [string, string];
    const [brand, kind] = key.includes("/") ? key.split("/") as [string, string] : [null, key];
    const label = kinds.find((k) => k.key === kind)?.label ?? kind;
    add(id, brand ? `${label} (${brand})` : label);
  }
  return Promise.all(
    [...usedFor].map(async ([templateId, uses]) => {
      const res = await get(templateId);
      if (!res.ok) return { templateId, usedFor: uses, title: null, error: reasonText(res.reason, res.detail, templateId), reason: res.reason };
      if (res.value.kind !== "template") return { templateId, usedFor: uses, title: res.value.title, error: "That id is a document, not a template.", reason: null };
      return { templateId, usedFor: uses, title: res.value.title, error: null, reason: null };
    }),
  );
}

/**
 * Both causes of Corsac's 404 are named, deleted first. With the key's holder, a person's key is named for
 * what it is.
 */
export function templateGoneText(templateId: string, holder: CorsacKeyHolder | null): string {
  const lead = noTemplateFor(templateId);
  return holder?.kind === "person"
    ? `${lead} ${holder.name} did not make it. The key is ${holder.name}'s, and a person's key sees only the templates that person made.`
    : `${lead} it is not shared with the organisation ("Share with members" on the template in Corsac).`;
}

/**
 * Only a template Corsac does not give this key, or a field map a draft would be refused for, refuses the
 * save. Corsac not connected, down or refusing the key leaves the save alone, and an entry already saved
 * is not asked again, so one gone template never blocks fixing another.
 */
export async function paperSettingRefusal(
  key: "paper_templates" | "paper_fields",
  next: readonly string[],
  before: readonly string[],
  get: typeof getTemplate = getTemplate,
  who: typeof whoAmI = whoAmI,
): Promise<string | null> {
  const idOf = (entry: string) => (key === "paper_templates" ? entry.slice(entry.indexOf("=") + 1) : entry.slice(0, entry.indexOf(".")));
  // A removed entry changes its template's map too (a dropped `role.us` is a draft refused), so its template
  // is asked as well, unless nothing of it is left to judge.
  const kept = new Set(next.map(idOf));
  const changed = [...next.filter((entry) => !before.includes(entry)), ...before.filter((entry) => !next.includes(entry))];
  const ids = [...new Set(changed.map(idOf))].filter((id) => kept.has(id));
  const answers = await Promise.all(ids.map(async (id) => ({ id, res: await get(id) })));
  const gone = await goneRefusal(answers, who);
  if (gone) return gone;
  if (key === "paper_fields") {
    for (const { id, res } of answers) {
      const plan = res.ok ? planDraft({ template: res.value, map: fieldMapFor(next, id), facts: {}, parties: SOME_PARTIES, missingParty: NO_WORDS }) : null;
      if (plan && !plan.ok) return plan.error;
    }
  }
  return null;
}

/** A map is judged as a draft with both sides named, on two addresses, would be. */
const SOME_PARTIES = { counterparty: { name: "Counterparty", email: "counterparty@check.invalid" }, us: { name: "Us", email: "us@check.invalid" } };
const NO_WORDS = { counterparty: "", us: "" };

/** For the one template a pipeline's paper kind names as its own (`setPaperKind`). */
export async function templateRefusal(
  templateId: string,
  get: typeof getTemplate = getTemplate,
  who: typeof whoAmI = whoAmI,
): Promise<string | null> {
  return goneRefusal([{ id: templateId, res: await get(templateId) }], who);
}

async function goneRefusal(
  answers: ReadonlyArray<{ id: string; res: Awaited<ReturnType<typeof getTemplate>> }>,
  who: typeof whoAmI,
): Promise<string | null> {
  const gone = answers.find(({ res }) => !res.ok && res.reason === "not_found");
  return gone ? templateGoneText(gone.id, (await checkKeyHolder(who)).holder) : null;
}

function describeTemplate(doc: CorsacDocument): TemplateDescription {
  const byRecipient = new Map(doc.recipients.map((r) => [r.id, r]));
  return {
    id: doc.id,
    title: doc.title,
    roles: doc.recipients
      .filter((r) => r.roleName)
      .map((r) => ({
        roleName: r.roleName!,
        role: r.role,
        fields: doc.fields.filter((f) => f.recipientId === r.id).length,
      })),
    fields: doc.fields.map((f) => ({
      id: f.id,
      type: f.type,
      label: f.label,
      required: f.required,
      readOnly: f.readOnly,
      page: f.page,
      roleName: byRecipient.get(f.recipientId)?.roleName ?? null,
    })),
  };
}

export async function describePaperTemplate(templateId: string): Promise<DescribeResult> {
  const res = await getTemplate(templateId.trim());
  if (!res.ok) return { ok: false, reason: res.reason, error: reasonText(res.reason, res.detail, templateId.trim()) };
  if (res.value.kind !== "template") {
    return { ok: false, reason: "not_found", error: "That id is a document, not a template." };
  }
  return { ok: true, template: describeTemplate(res.value) };
}

/** By title; or why Corsac would not say. */
export async function usableTemplates(): Promise<{ ok: true; templates: Array<{ id: string; title: string }> } | { ok: false; error: string }> {
  const res = await listTemplates();
  return res.ok ? { ok: true, templates: res.value } : { ok: false, error: reasonText(res.reason, res.detail) };
}
