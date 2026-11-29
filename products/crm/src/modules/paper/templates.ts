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
 * What a Corsac template asks for, in the terms an admin needs to wire it to
 * Fennec: its roles, and each field's id, type and whether it is required.
 *
 * Exists because the prefill is keyed by the TEMPLATE's field ids, and those
 * are not shown anywhere a person would look — without this, configuring the
 * field map means reading Corsac's API by hand.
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
  /** The placeholder this field belongs to — the person who fills it at signing. */
  roleName: string | null;
}

export interface TemplateDescription {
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
 * What a refusal means, in words. With the template's id, a `not_found` says
 * which template and both things Corsac's 404 can mean, since it answers a
 * deleted template and one the key cannot see alike: deleted first, because
 * that is what happened (and), and sixteen days of NDAs
 * failed telling people to fix a key that was never wrong. A person's key sees
 * only that person's templates; the organisation service identity's sees every
 * template shared with the organisation.
 */
export function reasonText(reason: CorsacFailReason, detail?: string, templateId?: string): string {
  if (reason === "not_found" && templateId) return templateNotFoundText(templateId);
  return detail && reason === "invalid" ? `${REASON_TEXT.invalid} ${detail}` : REASON_TEXT[reason];
}

/** How every "no template" text opens: deleted first, then the key, since Corsac's 404 says either alike. */
const noTemplateFor = (templateId: string) => `Corsac has no template ${templateId} for this instance's key: it was deleted in Corsac, or`;

/** Kept under the 500 characters a failed paper's card keeps of its error, for an id as long as Corsac allows (100). */
function templateNotFoundText(templateId: string): string {
  return `${noTemplateFor(templateId)} the key cannot see it. If it was deleted, set another template and its field map in Settings → Options → Agreements drawn at the stage. If not, share the template with the organisation in Corsac and ask whoever runs this server for the organisation service identity's key.`;
}

interface KeyHolderCheck {
  /** Who the key belongs to, as Corsac names them; null when Corsac did not say. */
  holder: CorsacKeyHolder | null;
  /** Set when the key is a person's, or Corsac could not say: what to do about it. */
  warning: string | null;
}

/**
 * Whose Corsac key this instance holds. A person's key works only for the
 * templates that person made and stops when they are switched off, so it is
 * named and warned about; the organisation service identity's (an agent's) is
 * the one to hold. A Corsac too old to answer gets a warning, not an error.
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
  /** The paper kinds (and brand-specific entries) drawn from it, as configured. */
  usedFor: string[];
  title: string | null;
  error: string | null;
  /** Why Corsac would not give it, when it would not. */
  reason: CorsacFailReason | null;
}

/**
 * Can this instance's key see every template it is configured to draw from?
 * One row per template, from both places a template is set: a pipeline's paper
 * kind and the `paper_templates` setting. Settings shows it, so a key minted by
 * the wrong account is found before a deal fails on it.
 */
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
 * What a template Corsac will not give this instance's key means, said once for
 * a save it refuses and for the daily check's notice. Corsac answers a deleted
 * template and one the key cannot see with the same 404, so both are named,
 * deleted first. With the key's holder, a person's key is named
 * for what it is: it sees only the templates that person made.
 */
export function templateGoneText(templateId: string, holder: CorsacKeyHolder | null): string {
  const lead = noTemplateFor(templateId);
  return holder?.kind === "person"
    ? `${lead} ${holder.name} did not make it. The key is ${holder.name}'s, and a person's key sees only the templates that person made.`
    : `${lead} it is not shared with the organisation ("Share with members" on the template in Corsac).`;
}

/**
 * Why a save of `paper_templates` or `paper_fields` is refused, or null. Each
 * template the save names anew (an entry it adds or changes) is asked of
 * Corsac with this instance's key: one Corsac does not give the key is refused,
 * and so is a field map a draft of that template would be refused for
 * (`planDraft`, asked with two parties and no facts, so it says only what is
 * wrong with the map and the template, and no more). Only those refuse. Corsac not connected, down or refusing the key leaves
 * the save alone, since an outage must not stop an admin editing settings, and
 * an entry already saved is not asked again, so one gone template never blocks
 * fixing another (the daily check and Settings report those).
 */
export async function paperSettingRefusal(
  key: "paper_templates" | "paper_fields",
  next: readonly string[],
  before: readonly string[],
  get: typeof getTemplate = getTemplate,
  who: typeof whoAmI = whoAmI,
): Promise<string | null> {
  const idOf = (entry: string) => (key === "paper_templates" ? entry.slice(entry.indexOf("=") + 1) : entry.slice(0, entry.indexOf(".")));
  // A removed entry changes its template's map too (a dropped `role.us` is a draft refused), so its template is
  // asked as well, unless nothing of it is left to judge.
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

/** Two parties on two addresses: a map is judged as a draft with both sides named would be. */
const SOME_PARTIES = { counterparty: { name: "Counterparty", email: "counterparty@check.invalid" }, us: { name: "Us", email: "us@check.invalid" } };
const NO_WORDS = { counterparty: "", us: "" };

/** The same question for the one template a pipeline's paper kind names as its own (`setPaperKind`). */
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

/** The templates this instance's key can draw from, by title, for Settings' pickers; or why Corsac would not say. */
export async function usableTemplates(): Promise<{ ok: true; templates: Array<{ id: string; title: string }> } | { ok: false; error: string }> {
  const res = await listTemplates();
  return res.ok ? { ok: true, templates: res.value } : { ok: false, error: reasonText(res.reason, res.detail) };
}
