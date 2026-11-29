import type { CorsacDocument, CreateFromTemplateBody } from "@/modules/integrations/corsac/client";
import { PAPER_ROLES, type PaperFact, type PaperRole, type TemplateMap } from "./config";
import { dateLocale } from "@/common/date-format";

/**
 * Turning what Fennec knows into the body of a Corsac draft — pure, so every
 * rule the play states about a prefilled NDA is a unit test.
 *
 * The rules:
 *   - Every value is EXACTLY the record it came from. Nothing is guessed,
 *     padded or defaulted: a blank fact is left off, so the box stays empty
 *     and the signer fills it. No dash, no "unknown", no placeholder.
 *   - Facts Fennec is authoritative about are locked. The subject line
 *     (purpose / scope) never is — it is the one box a rep may need to change
 *     on the call.
 *   - Corsac refuses a field that is both required and read-only, so a
 *     required box gets the value unlocked rather than failing the create.
 *   - Every placeholder role must be a party Fennec can name. A role nobody
 *     mapped is a configuration error, not a guess about who signs.
 *   - Registered name, number and address are NOT facts: Fennec holds none of
 *     them, and a trading name in a party block is a defect in the instrument.
 *     They stay signer fields on the template, for the counterparty to fill.
 */

/** Facts a human may still change on the call. */
const EDITABLE: ReadonlySet<PaperFact> = new Set<PaperFact>(["purpose", "scope"]);

/** Longest value put in a box — the length Corsac lets a signer type. */
const MAX_VALUE = 500;

/**
 * How many characters a Corsac text box can PRINT.
 *
 * Corsac's sealed PDF draws a text value on one line: it shrinks the text to
 * fit, down to an 8pt floor, and then cuts off whatever still does not fit
 * (`products/corsac/lib/seal/stamp.ts`). For most boxes that is a render
 * guard. For the purpose line it would be a signed NDA whose purpose clause
 * stops mid-sentence, with the full sentence only in the audit log — so the
 * line is written to fit the box, never cut by it.
 *
 * Estimated rather than measured, because Fennec has no font metrics: Inter at
 * 8pt, 0.55em per character (English prose measures 0.46–0.49em; capitals
 * 0.62), across an A4 page (the narrower of A4 and Letter), less Corsac's 2pt
 * padding each side.
 */
export function boxCapacity(field: { w: number }): number {
  return Math.max(0, Math.floor((field.w * 595.28 - 2 * 2) / (8 * 0.55)));
}

/** A purpose box that cannot hold a useful sentence is a template to fix, not a line to squeeze. */
const MIN_SUBJECT_CAPACITY = 40;

export interface Party {
  name: string;
  email: string;
}

export interface DraftInput {
  template: CorsacDocument;
  map: TemplateMap;
  facts: Partial<Record<PaperFact, string | null | undefined>>;
  /** Null when Fennec cannot name that party — the plan says why, if the template needs them. */
  parties: Record<PaperRole, Party | null>;
  /** What each missing party means, in a sentence a rep can act on. */
  missingParty: Record<PaperRole, string>;
}

interface DraftPlan {
  body: CreateFromTemplateBody;
  /** fact → the value sent, for the record ("matches Fennec at the moment of creation"). */
  sent: Partial<Record<PaperFact, string>>;
  /** fact → the TEMPLATE field id it went into. */
  templateFields: Partial<Record<PaperFact, string>>;
}

type PlanResult = { ok: true; plan: DraftPlan } | { ok: false; error: string };

export function planDraft(input: DraftInput): PlanResult {
  const { template, map } = input;
  const placeholders = template.recipients.filter((r) => r.roleName);

  const bindings: CreateFromTemplateBody["bindings"] = [];
  for (const placeholder of placeholders) {
    const party = PAPER_ROLES.find((p) => map.roles[p] === placeholder.roleName);
    if (!party) {
      return {
        ok: false,
        error: `The template's role "${placeholder.roleName}" is not mapped to a party; add ${template.id}.role.counterparty or ${template.id}.role.us to the agreement field map.`,
      };
    }
    const person = input.parties[party];
    if (!person) return { ok: false, error: input.missingParty[party] };
    bindings.push({ roleName: placeholder.roleName!, name: person.name, email: person.email });
  }
  // A draft's recipients carry no role name — Corsac clears it on instantiate —
  // so each one is found again by the address it was bound to. Two parties on
  // one address would make that ambiguous, and a counterparty whose invitation
  // goes to our own signatory is not an NDA anyway.
  const addresses = bindings.map((b) => b.email.toLowerCase());
  if (new Set(addresses).size !== addresses.length) {
    return { ok: false, error: "The counterparty and our signatory have the same email address; one of them is wrong." };
  }
  if (!placeholders.some((p) => p.roleName === map.roles.counterparty)) {
    return {
      ok: false,
      error: `Nobody on the template is the counterparty; set ${template.id}.role.counterparty to one of its roles: ${placeholders.map((p) => p.roleName).join(", ") || "it has none"}.`,
    };
  }

  const prefill: NonNullable<CreateFromTemplateBody["prefill"]> = {};
  const sent: DraftPlan["sent"] = {};
  const templateFields: DraftPlan["templateFields"] = {};
  for (const [fact, fieldId] of Object.entries(map.facts) as Array<[PaperFact, string]>) {
    const field = template.fields.find((f) => f.id === fieldId);
    if (!field) {
      return { ok: false, error: `The field map sends ${fact} to ${fieldId}, which is not on template ${template.id}.` };
    }
    if (field.type !== "text") {
      return { ok: false, error: `${fact} is mapped to ${fieldId}, a ${field.type} field: Fennec only fills text boxes.` };
    }
    // Corsac keeps a template box's read-only flag whatever the prefill asks
    // for, so a purpose line put there would be locked for everyone — the one
    // rule about that line that is not negotiable.
    if (EDITABLE.has(fact) && field.readOnly) {
      return {
        ok: false,
        error: `The ${fact} box (${fieldId}) is read-only on the template, so its line could never be corrected. Untick "Read-only" on that box in Corsac; print any general wording in the document itself.`,
      };
    }
    if (EDITABLE.has(fact) && boxCapacity(field) < MIN_SUBJECT_CAPACITY) {
      return {
        ok: false,
        error: `The ${fact} box (${fieldId}) can print only about ${boxCapacity(field)} characters. Widen it on the template in Corsac.`,
      };
    }
    templateFields[fact] = fieldId;
    const value = input.facts[fact]?.trim().slice(0, MAX_VALUE);
    if (!value) continue; // absent is blank: the signer fills it
    // A subject line the box cannot print whole is left off — the template's
    // own wording stands — rather than signed half-finished.
    if (EDITABLE.has(fact) && value.length > boxCapacity(field)) continue;
    prefill[fieldId] = { value, readOnly: !EDITABLE.has(fact) && !field.required };
    sent[fact] = value;
  }

  const counterpartyLabel = input.facts.counterparty_name?.trim() || input.parties.counterparty?.name;
  return {
    ok: true,
    plan: {
      body: {
        // The signer reads it in the invitation's subject and on the signing page: words, not a dash.
        title: counterpartyLabel ? `${template.title} for ${counterpartyLabel}`.slice(0, 200) : template.title,
        bindings,
        ...(Object.keys(prefill).length ? { prefill } : {}),
      },
      sent,
      templateFields,
    },
  };
}

/**
 * The draft recipient a template placeholder became.
 *
 * Corsac copies each placeholder into a fresh recipient carrying the bound
 * name and address, and clears its role name — so the placeholder is found
 * again by the address Fennec bound it to (unique per draft; `planDraft`
 * refuses otherwise) and its signer/cc role.
 */
export function draftRecipientFor(
  template: CorsacDocument,
  draft: CorsacDocument,
  bindings: DraftPlan["body"]["bindings"],
  roleName: string | undefined,
): string | null {
  const placeholder = template.recipients.find((r) => r.roleName && r.roleName === roleName);
  const binding = bindings.find((b) => b.roleName === roleName);
  if (!placeholder || !binding) return null;
  const email = binding.email.toLowerCase();
  return draft.recipients.find((r) => r.email.toLowerCase() === email && r.role === placeholder.role)?.id ?? null;
}

/**
 * Corsac mints fresh field ids when it copies a template, and the response
 * carries only the new ones. A field is the same field if it sits in the same
 * place, is the same type, and belongs to the recipient its placeholder became
 * — which is exactly what `instantiate` copies across.
 */
export function mapDraftFields(
  template: CorsacDocument,
  draft: CorsacDocument,
  templateFields: Partial<Record<PaperFact, string>>,
  bindings: DraftPlan["body"]["bindings"],
): Partial<Record<PaperFact, string>> {
  const out: Partial<Record<PaperFact, string>> = {};
  for (const [fact, templateFieldId] of Object.entries(templateFields) as Array<[PaperFact, string]>) {
    const tf = template.fields.find((f) => f.id === templateFieldId);
    if (!tf) continue;
    const roleName = template.recipients.find((r) => r.id === tf.recipientId)?.roleName ?? undefined;
    const recipientId = draftRecipientFor(template, draft, bindings, roleName);
    const match = draft.fields.find(
      (f) => f.recipientId === recipientId && f.type === tf.type && f.page === tf.page && f.x === tf.x && f.y === tf.y,
    );
    if (match) out[fact] = match.id;
  }
  return out;
}

/** "17 September 2026", on the business calendar. */
export function effectiveDate(now: Date, timeZone: string): string {
  return new Intl.DateTimeFormat(dateLocale(), { day: "numeric", month: "long", year: "numeric", timeZone }).format(now);
}
