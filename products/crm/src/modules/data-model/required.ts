import { asc, eq, sql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { deals, leads, pipelineStages } from "@/db/schema";
import { getSettings } from "@/modules/settings/registry";
import { activeCustomFields } from "@/modules/custom-fields/service";
import type { CustomField, CustomOption } from "@/modules/custom-fields/values";
import { renameRecords } from "@/modules/leads/noun";
import { stageLabel } from "@/modules/leads/stage-labels";
import { OBJECTS } from "./catalog";
import { LEAD_LADDER, ruleHolds, rulesFor, type RequiredRule } from "./required-fields";

type RequiredObject = "lead" | "contact" | "company" | "deal";

/** A field a write left blank, with what a form needs to ask for it. */
export interface MissingField {
  key: string;
  label: string;
  /** The catalogue's type for a built-in field, the field's own type for one of yours. */
  type: string;
  custom: boolean;
  /** A dropdown of yours: what it offers. */
  options?: CustomOption[];
  /** A relation of yours: the record type it links to. */
  target?: CustomField["target"];
  /** A money field of yours: the currencies it is held in. */
  currencies?: string[];
}

/** A write refused for blank required fields: the sentence for people and agents, and the fields for a fill-in popup. */
export class RequiredFieldsError extends Error {
  constructor(
    message: string,
    readonly missing: MissingField[],
  ) {
    super(message);
  }
}

// What a form or a patch calls a field, where it is not the catalogue's key.
const ALIASES: Readonly<Record<string, string>> = { value: "valueCentimes", companyName: "companyId" };

const blank = (value: unknown) =>
  value === null || value === undefined || (typeof value === "string" && !value.trim()) || (Array.isArray(value) && value.length === 0);

const SAY = { lead: "lead", contact: "contact", company: "company", deal: "opportunity" } as const;

/**
 * The one check behind every required field (Corwin). Called at the end
 * of a person's or an agent's write, in its transaction, once the record holds
 * what the write gave it, so a refusal undoes the whole write.
 *
 * `touched` is what the write set: an edit names its fields, or passes its
 * patch, whose keys with a value (null and "" included) are the ones it set (a field it did
 * not touch is not its business, so an old record missing one can still be
 * edited elsewhere); a create, a stage move and a conversion pass "all", and
 * every rule that holds at the record's stage is asked. A move to a lost
 * stage, nurture or disqualified asks nothing: a record being dropped is never
 * held up for data. The system's own writes (a calendar sync, an enrichment,
 * the website form) do not call this.
 */
export async function enforceRequired(
  tx: DbOrTx,
  object: RequiredObject,
  id: string,
  touched: readonly string[] | Readonly<Record<string, unknown>> | "all" = "all",
): Promise<void> {
  const settings = await getSettings(tx);
  const rules = rulesFor(settings.requiredFields, object);
  if (rules.size === 0) return;

  let stage: string | null = null;
  let ladder: readonly string[] = [];
  let stageName = (from: string) => from;
  if (object === "lead") {
    const [lead] = await tx.select({ status: leads.status }).from(leads).where(eq(leads.id, id)).limit(1);
    stage = lead?.status ?? null;
    ladder = LEAD_LADDER;
    stageName = (from) => stageLabel(settings.leadStageLabels, from);
  } else if (object === "deal") {
    const [deal] = await tx.select({ stageId: deals.stageId, pipelineId: deals.pipelineId }).from(deals).where(eq(deals.id, id)).limit(1);
    const stages = deal
      ? await tx
          .select({ id: pipelineStages.id, name: pipelineStages.name, isLost: pipelineStages.isLost })
          .from(pipelineStages)
          .where(eq(pipelineStages.pipelineId, deal.pipelineId))
          .orderBy(asc(pipelineStages.position))
      : [];
    stage = deal?.stageId ?? null;
    ladder = stages.filter((s) => !s.isLost).map((s) => s.id);
    stageName = (from) => stages.find((s) => s.id === from)?.name ?? from;
  }
  const offRamp = (object === "lead" || object === "deal") && !(stage && ladder.includes(stage));
  if (touched === "all" && offRamp) return;

  const keys = touched === "all" ? null : Array.isArray(touched) ? touched : Object.keys(touched).filter((k) => (touched as Record<string, unknown>)[k] !== undefined);
  const wanted = keys ? new Set(keys.map((key) => ALIASES[key] ?? key)) : null;
  const own = new Map((await activeCustomFields(tx, object)).map((f) => [f.key, f]));
  const def = OBJECTS[object];
  const asked: Array<MissingField & { rule: RequiredRule; column?: (typeof def.fields)[number]["column"] }> = [];
  for (const rule of rules.values()) {
    if (!ruleHolds(rule, stage, ladder) || (wanted && !wanted.has(rule.key))) continue;
    const builtin = def.fields.find((f) => f.key === rule.key);
    const field = own.get(rule.key);
    // An archived field asks nothing until it is restored.
    if (builtin) asked.push({ rule, key: rule.key, label: renameRecords(builtin.label, settings), type: builtin.type, custom: false, column: builtin.column });
    else if (field)
      asked.push({ rule, key: rule.key, label: field.label, type: field.type, custom: true, options: field.options, target: field.target, currencies: field.currencies });
  }
  if (asked.length === 0) return;

  const [row] = await tx
    .select({
      ...Object.fromEntries(asked.filter((a) => a.column).map((a) => [a.rule.key, a.column!])),
      _custom: sql<Record<string, unknown>>`${sql.identifier("custom_fields")}`,
    })
    .from(def.table)
    .where(sql`${sql.identifier("id")} = ${id}`)
    .limit(1);
  if (!row) return;
  const values = row as Record<string, unknown> & { _custom: Record<string, unknown> | null };
  const missing = asked.filter((a) => blank(a.custom ? values._custom?.[a.rule.key] : values[a.rule.key]));
  if (missing.length === 0) return;

  // One sentence per starting point: "Fill in Value and Expected close: they are required from Proposal on."
  const list = new Intl.ListFormat("en-GB", { type: "conjunction" });
  const groups = new Map<string | null, string[]>();
  for (const m of missing) groups.set(m.rule.from, [...(groups.get(m.rule.from) ?? []), m.label]);
  const sentence = [...groups]
    .map(([from, labels]) => {
      const where = from ? `from ${stageName(from)} on` : renameRecords(`on every ${SAY[object]}`, settings);
      return `Fill in ${list.format(labels)}: ${labels.length > 1 ? "they are" : "it is"} required ${where}.`;
    })
    .join(" ");
  throw new RequiredFieldsError(
    sentence,
    missing.map(({ key, label, type, custom, options, target, currencies }) => ({
      key,
      label,
      type,
      custom,
      ...(options ? { options } : {}),
      ...(target ? { target } : {}),
      ...(currencies ? { currencies } : {}),
    })),
  );
}
