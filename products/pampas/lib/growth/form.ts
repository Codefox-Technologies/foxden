import { randomBytes } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import { validateDefinition, type Field, type FormDefinition } from "@codefoxai/pampas-core";
import type { GrowthPampasForm, GrowthPampasFormAnswer } from "@codefox/shared/contracts/pampas-growth.ts";
import { writeAudit } from "@/lib/audit/write";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { type DestinationConfig, destinations, forms, formVersions, growthForms } from "@/lib/db/schema";
import { publishWithin } from "@/lib/forms/publish";
import { newId } from "@/lib/ids";

/**
 * The agreement's label is the words it keeps as evidence, so it is `consent_wording` to the letter. The claim on the
 * Growth key is a unique key in the same commit, so two identical asks at once make one form.
 */
const SYSTEM = { type: "system" as const };
/** Sign-up answers are personal data the Growth record already holds: kept a year, as the partner referral form is. */
const RETENTION = { responseDays: 365, fileDays: 365 };
const MUST_BE_YES = "Choose Yes to sign up.";

export class FormInvalid extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}
class AlreadyMade extends Error {}

type Config = Extract<DestinationConfig, { type: "growth" }>;
const NAME_FIELDS = { first_name: { label: "First name", autocomplete: "given-name" }, last_name: { label: "Last name", autocomplete: "family-name" }, company: { label: "Company", autocomplete: "organization" } } as const;

/** The form's definition, and the Growth destination's mapping that goes with it. */
export function signupDefinition(input: GrowthPampasForm): { definition: FormDefinition; config: Config } {
  const seen = new Set<string>();
  const mapping: Record<string, string> = {};
  const fields: Field[] = [];
  const field = (f: Partial<Field> & Pick<Field, "id" | "type" | "label">): Field => ({
    key: f.id, pageId: "p1", required: false, prefillable: false, hiddenByDefault: false, allowOther: false, randomize: false, multiple: false, validation: {}, layout: {}, ...f,
  });

  fields.push(field({ id: "intro", type: "statement", label: input.title, ...(input.intro.trim() ? { hint: input.intro } : {}) }));
  fields.push(field({ id: "email", type: "email", label: "Email address", required: true, autocomplete: "email" }));
  for (const f of input.fields) {
    if (seen.has(f.field)) throw new FormInvalid("field_twice");
    seen.add(f.field);
    const named = f.field in NAME_FIELDS ? NAME_FIELDS[f.field as keyof typeof NAME_FIELDS] : null;
    // `attr:<key>` becomes `attr_<key>`: a field id and key take no colon, and the prefix keeps it off `email`.
    const id = named ? f.field : f.field.replace(":", "_");
    // 200 is what the contract takes of an answer, so a longer one is refused in the form and never cut in delivery.
    fields.push(field({ id, type: "short_text", label: f.label, required: f.required, validation: { maxLength: 200 }, ...(named ? { autocomplete: named.autocomplete } : {}) }));
    mapping[f.field] = id;
  }

  let topics: Config["topics"];
  if (input.topics.length > 0) {
    const used = new Set<string>();
    const map: Record<string, string> = {};
    const options = input.topics.map((t, i) => {
      // A topic id is an option id when its shape allows; otherwise the option has its own, and the map says which topic it is.
      let optionId = /^[A-Za-z0-9_-]{1,64}$/.test(t.id) ? t.id : `topic_${i + 1}`;
      while (used.has(optionId)) optionId = `${optionId}_`;
      used.add(optionId);
      map[optionId] = t.id;
      return { id: optionId, label: t.name };
    });
    // Required: with none ticked there is nothing to sign up to, and the thank you would not be true.
    fields.push(field({ id: "topics", type: "multi_select", label: "What would you like to hear about?", required: true, options }));
    topics = { fieldId: "topics", map };
  }
  // Required, and only a Yes passes (`validation.mustBeYes`): a No must not reach a thank you that says they joined.
  fields.push(field({ id: "agree", type: "yes_no", label: input.consent_wording, required: true, validation: { mustBeYes: true, message: MUST_BE_YES } }));

  const validated = validateDefinition({
    schemaVersion: 1,
    pages: [{ id: "p1" }],
    fields,
    screens: { thankYou: { title: "Thank you", ...(input.after_message.trim() ? { message: input.after_message } : {}), ...(input.after_url ? { redirectUrl: input.after_url } : {}) } },
    settings: { captureUtm: true },
  }, { dev: env().NODE_ENV === "development" });
  if (!validated.ok) throw new FormInvalid(validated.issues[0]?.code ?? "definition_invalid");
  return {
    definition: validated.definition,
    config: { type: "growth", growthFormKey: input.growth_form_key, emailFieldId: "email", consentFieldId: "agree", ...(Object.keys(mapping).length ? { mapping } : {}), ...(topics ? { topics } : {}) },
  };
}

async function existingAnswer(growthFormKey: string): Promise<GrowthPampasFormAnswer | null> {
  const [row] = await db
    .select({ id: forms.id, key: forms.key, name: forms.name })
    .from(growthForms)
    .innerJoin(forms, eq(forms.id, growthForms.formId))
    .where(eq(growthForms.growthFormKey, growthFormKey))
    .limit(1);
  if (!row) return null;
  const [live] = await db.select({ number: formVersions.number }).from(formVersions).where(eq(formVersions.formId, row.id)).orderBy(desc(formVersions.number)).limit(1);
  return answerOf(row, live?.number ?? 1, false);
}

export function formAddresses(form: { id: string; key: string }): { address: string; edit_address: string } {
  return { address: `${env().FORMS_ORIGIN}/f/${form.key}`, edit_address: `${env().BASE_URL}/forms/${form.id}/build` };
}

function answerOf(form: { id: string; key: string; name: string }, version: number, made: boolean): GrowthPampasFormAnswer {
  return { pampas_form: { key: form.key, title: form.name.slice(0, 200), version }, ...formAddresses(form), made };
}

/** Make the form, or answer the one made already for this Growth key, unchanged. */
export async function makeGrowthForm(input: GrowthPampasForm): Promise<GrowthPampasFormAnswer> {
  const earlier = await existingAnswer(input.growth_form_key);
  if (earlier) return earlier;
  const { definition, config } = signupDefinition(input);
  try {
    return await db.transaction(async (tx) => {
      const formId = newId("frm");
      const key = `gf_${randomBytes(9).toString("hex")}`;
      await tx.insert(forms).values({
        id: formId,
        key,
        name: input.name,
        workingDefinition: definition,
        settings: { retention: RETENTION, submitLabel: input.button_label },
      });
      // The claim: the unique key decides, and a second identical ask waits here for the first to commit, then loses.
      const claimed = await tx.insert(growthForms).values({ growthFormKey: input.growth_form_key, formId }).onConflictDoNothing().returning({ key: growthForms.growthFormKey });
      if (claimed.length === 0) throw new AlreadyMade();
      const dstId = newId("dst");
      await tx.insert(destinations).values({ id: dstId, formId, type: "growth", config });
      await writeAudit(tx, { actor: SYSTEM, action: "form.create", targetType: "form", targetId: formId, meta: { fields: definition.fields.length, pages: 1, growth: true } });
      await writeAudit(tx, { actor: SYSTEM, action: "destination.create", targetType: "destination", targetId: dstId, meta: { formId, type: "growth" } });
      const published = await publishWithin(tx, formId, SYSTEM);
      return answerOf({ id: formId, key, name: input.name }, published.number, true);
    });
  } catch (e) {
    if (!(e instanceof AlreadyMade)) throw e;
    const raced = await existingAnswer(input.growth_form_key);
    if (!raced) throw e;
    return raced;
  }
}

