import { randomBytes } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import { LIMITS, validateDefinition, type Field, type FormDefinition } from "@codefoxai/pampas-core";
import {
  PAMPAS_SECHURA_MAX_FORMS,
  type PampasBoardField,
  type SechuraFormsResponse,
  type SechuraMakeFormRequest,
  type SechuraMakeFormResponse,
} from "@codefox/shared/contracts/pampas-sechura.ts";
import { writeAudit } from "@/lib/audit/write";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { type DestinationConfig, destinations, forms, users } from "@/lib/db/schema";
import { slugifyFormKey } from "@/lib/forms/keys";
import { newId } from "@/lib/ids";

/** The person of this Pampas with this address (never an agent), or null. */
async function personOf(email: string): Promise<{ id: string } | null> {
  const [row] = await db.select({ id: users.id, kind: users.kind }).from(users).where(eq(users.email, email.trim().toLowerCase())).limit(1);
  return row && row.kind === "person" ? { id: row.id } : null;
}

type SechuraConfig = Extract<DestinationConfig, { type: "sechura" }>;

/** The forms whose responses become records on a board: those with a Sechura destination that names it. */
export async function formsOfBoard(input: { viewerEmail: string; boardId: string }): Promise<SechuraFormsResponse> {
  if (!(await personOf(input.viewerEmail))) return { state: "no_access" };
  const rows = await db
    .select({ id: forms.id, name: forms.name, published: forms.publishedVersionId, enabled: destinations.enabled, disabledReason: destinations.disabledReason, config: destinations.config })
    .from(destinations)
    .innerJoin(forms, eq(forms.id, destinations.formId))
    .where(eq(destinations.type, "sechura"))
    .orderBy(asc(forms.name), asc(forms.id));
  const byForm = new Map<string, { id: string; name: string; live: boolean; url: string }>();
  for (const r of rows) {
    if ((r.config as SechuraConfig).boardId !== input.boardId) continue;
    const live = r.published !== null && r.enabled && !r.disabledReason;
    const before = byForm.get(r.id);
    if (before) before.live ||= live;
    else if (byForm.size < PAMPAS_SECHURA_MAX_FORMS) byForm.set(r.id, { id: r.id, name: r.name.slice(0, 200) || "Untitled form", live, url: `${env().BASE_URL}/forms/${r.id}/destinations` });
  }
  return { state: "found", forms: [...byForm.values()] };
}

export class BoardFormInvalid extends Error {}

const blank = (f: Pick<Field, "id" | "type" | "label"> & Partial<Field>): Field => ({
  key: f.id, pageId: "p1", required: false, prefillable: false, hiddenByDefault: false, allowOther: false, randomize: false, multiple: false, validation: {}, layout: {}, ...f,
});

/** The question that asks for one board field. */
function questionFor(f: PampasBoardField): Field {
  const base = { id: f.key, label: f.name.slice(0, LIMITS.copyChars), required: f.required };
  const options = (f.choices ?? []).slice(0, LIMITS.optionsPerField).map((label, i) => ({ id: `o${i + 1}`, label }));
  switch (f.type) {
    case "long_text": return blank({ ...base, type: "long_text" });
    case "email": return blank({ ...base, type: "email", autocomplete: "email" });
    case "phone": return blank({ ...base, type: "phone" });
    case "url": return blank({ ...base, type: "url" });
    case "number": return blank({ ...base, type: "number" });
    case "rating": return blank({ ...base, type: "rating" });
    case "checkbox": return blank({ ...base, type: "yes_no", required: false });
    case "date": return blank({ ...base, type: "date" });
    case "file": return blank({ ...base, type: "file_upload" });
    case "status": case "select": return options.length ? blank({ ...base, type: "select", options }) : blank({ ...base, type: "short_text" });
    case "multi_select": case "tags": return options.length ? blank({ ...base, type: "multi_select", options }) : blank({ ...base, type: "short_text" });
    default: return blank({ ...base, type: "short_text" });
  }
}

/** A draft form for a board: a question that names the record, then one per field, each matched to its field. */
export function boardFormDefinition(input: Pick<SechuraMakeFormRequest, "board" | "fields">): { definition: FormDefinition; matches: Pick<SechuraConfig, "mapping" | "titleFieldKey"> } {
  const fields = input.fields.slice(0, LIMITS.fields - 1);
  let titleKey = "record_title";
  while (fields.some((f) => f.key === titleKey)) titleKey += "_";
  const mapping: Record<string, string> = {};
  for (const f of fields) mapping[f.key] = f.key;
  const raw = {
    schemaVersion: 1,
    pages: [{ id: "p1" }],
    fields: [blank({ id: titleKey, type: "short_text", label: "Title", required: true, validation: { maxLength: 500 } }), ...fields.map(questionFor)],
    screens: { thankYou: { title: "Thanks" } },
  };
  const checked = validateDefinition(raw);
  if (!checked.ok) throw new BoardFormInvalid(checked.issues.map((i) => `${i.path}: ${i.code}`).join("; "));
  return { definition: checked.definition, matches: { mapping, titleFieldKey: titleKey } };
}

export async function makeBoardForm(input: SechuraMakeFormRequest): Promise<SechuraMakeFormResponse> {
  const person = await personOf(input.viewerEmail);
  if (!person) return { state: "no_access" };
  const { definition, matches } = boardFormDefinition(input);
  const name = `${input.board.name} form`.slice(0, 200);
  const formId = newId("frm");
  const key = `${(slugifyFormKey(input.board.name) || "board").slice(0, 40)}_${randomBytes(3).toString("hex")}`;
  const actor = { type: "user" as const, id: person.id };
  const config: SechuraConfig = { type: "sechura", boardId: input.board.id, boardName: input.board.name, connectedBy: input.viewerEmail.trim().toLowerCase(), ...matches };
  await db.transaction(async (tx) => {
    await tx.insert(forms).values({ id: formId, key, name, workingDefinition: definition, createdBy: person.id });
    const dstId = newId("dst");
    await tx.insert(destinations).values({ id: dstId, formId, type: "sechura", config });
    await writeAudit(tx, { actor, action: "form.create", targetType: "form", targetId: formId, meta: { fields: definition.fields.length, pages: 1, sechura: true } });
    await writeAudit(tx, { actor, action: "destination.create", targetType: "destination", targetId: dstId, meta: { formId, type: "sechura" } });
  });
  return { state: "made", formId, url: `${env().BASE_URL}/forms/${formId}/build` };
}

/** Whether Sechura may fetch this file: an upload of a live response to a form that has a Sechura destination. */
export async function sechuraFormHas(formId: string): Promise<boolean> {
  const [row] = await db.select({ id: destinations.id }).from(destinations).where(and(eq(destinations.formId, formId), eq(destinations.type, "sechura"))).limit(1);
  return row !== undefined;
}
