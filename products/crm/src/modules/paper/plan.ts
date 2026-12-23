import type { CorsacDocument, CreateFromTemplateBody } from "@/modules/integrations/corsac/client";
import { PAPER_ROLES, type PaperFact, type PaperRole, type TemplateMap } from "./config";
import { dateLocale } from "@/common/date-format";

/**
 * Pure. Every value is exactly the record it came from: a blank fact is left off so the signer fills the
 * box, never guessed or padded. Facts are locked, except the subject line, and except a required box,
 * since Corsac refuses a field both required and read-only. Every placeholder role must be a party Fennec
 * can name; an unmapped one is a configuration error. Registered name, number and address are not facts:
 * Fennec holds none, and a trading name in a party block is a defect in the instrument.
 */

const EDITABLE: ReadonlySet<PaperFact> = new Set<PaperFact>(["purpose", "scope"]);

/** The length Corsac lets a signer type. */
const MAX_VALUE = 500;

/**
 * Corsac's sealed PDF draws a value on one line, shrinks it to an 8pt floor and cuts off the rest
 * (`products/corsac/lib/seal/stamp.ts`). A purpose line must fit, or a signed NDA stops mid-sentence.
 * Estimated, since Fennec has no font metrics: Inter at 8pt, 0.55em per character, across an A4 page, less
 * 2pt padding each side.
 */
export function boxCapacity(field: { w: number }): number {
  return Math.max(0, Math.floor((field.w * 595.28 - 2 * 2) / (8 * 0.55)));
}

/** A box that cannot hold a useful sentence is a template to fix, not a line to squeeze. */
const MIN_SUBJECT_CAPACITY = 40;

interface Party {
  name: string;
  email: string;
}

export interface DraftInput {
  template: CorsacDocument;
  map: TemplateMap;
  facts: Partial<Record<PaperFact, string | null | undefined>>;
  /** Null when Fennec cannot name that party; the plan says why, if the template needs them. */
  parties: Record<PaperRole, Party | null>;
  missingParty: Record<PaperRole, string>;
}

interface DraftPlan {
  body: CreateFromTemplateBody;
  /** fact → the value sent, kept for the record. */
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
  // Corsac clears a recipient's role name on instantiate, so each is found again by its address. Two parties
  // on one address would be ambiguous, and would send the counterparty's invitation to our own signatory.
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
    // Corsac keeps a template box's read-only flag whatever the prefill asks for, so a purpose line put there
    // would be locked for everyone.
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
    // Left off, so the template's own wording stands, rather than signed half-finished.
    if (EDITABLE.has(fact) && value.length > boxCapacity(field)) continue;
    prefill[fieldId] = { value, readOnly: !EDITABLE.has(fact) && !field.required };
    sent[fact] = value;
  }

  const counterpartyLabel = input.facts.counterparty_name?.trim() || input.parties.counterparty?.name;
  return {
    ok: true,
    plan: {
      body: {
        // The signer reads it in the invitation's subject and on the signing page.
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
 * Corsac clears the role name on each recipient it creates, so the placeholder is found again by the
 * address it was bound to (unique per draft; `planDraft` refuses otherwise) and its signer/cc role.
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
 * Corsac mints fresh field ids when it copies a template and returns only the new ones. A field is the
 * same if it sits in the same place, is the same type, and belongs to the recipient its placeholder
 * became.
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
