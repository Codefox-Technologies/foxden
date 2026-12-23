import { and, asc, count, eq, sql, type AnyColumn, type SQL } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { leads, optionListItems, pipelines } from "@/db/schema";
import { LIFECYCLE_STEPS } from "@/modules/milestones/steps";
import { QUOTE_KIND } from "@/db/schema/paper";
import { toSlug } from "@/common/slug";
import { writeAudit, recordActivity } from "@/modules/activities/service";
import { PROFILE_KIND } from "@/modules/client-record/vocabulary";
import { FIXED_ROLE_LISTS, OPTION_ROLES, OUTREACH_COUNTED_KEYS, type CallOutcomeRole, type OptionRole } from "./option-roles";
import { isLeadStageRole, ladderOf, type LeadStage, stageLockReason } from "@/modules/leads/stage-roles";
import { SettingsError, getSettings } from "./registry";
import { renameLead } from "@/modules/leads/noun";
import { OUTCOME_PHASES, type OutcomePhase, type OutcomeWords } from "@/modules/leads/call-outcomes";

/**
 * The key is what records store and never changes; the label is what people read. An inactive option is
 * off every picker and stays on the records that hold it. A region's key is its words as typed ("South
 * Africa"), never a slug, because that is what records hold; an empty region list leaves the field free
 * text. A contact's language is held to its list by a foreign key.
 */
export const OPTION_LISTS = [
  "call_outcome",
  "disqualify_reason",
  "lost_reason",
  "document_kind",
  "decision_topic",
  "partner_lead_status",
  "partner_kind",
  "outreach_channel",
  "region",
  "language",
] as const;
export type OptionListName = (typeof OPTION_LISTS)[number];


/** Left out while the documents module is off. */
export const DOCUMENT_OPTION_LISTS: readonly OptionListName[] = ["document_kind", "decision_topic"];

/** Left out while the partners module is off. */
export const PARTNER_OPTION_LISTS: readonly OptionListName[] = ["partner_lead_status", "partner_kind"];

export const isOptionListName = (value: string): value is OptionListName =>
  (OPTION_LISTS as readonly string[]).includes(value);

export type EditableList = OptionListName | "lead_stage" | `milestone_step:${string}` | `paper_kind:${string}`;
export type ListKind = OptionListName | "lead_stage" | "milestone_step" | "paper_kind";

export const milestoneStepList = (pipelineId: string) => `milestone_step:${pipelineId}` as const;
export const paperKindList = (pipelineId: string) => `paper_kind:${pipelineId}` as const;
const PIPELINE_LISTS = ["milestone_step", "paper_kind"] as const;
const kindOf = (list: EditableList): ListKind => PIPELINE_LISTS.find((k) => list.startsWith(`${k}:`)) ?? (list as ListKind);

const NOUN: Record<ListKind, string> = {
  call_outcome: "call outcome",
  disqualify_reason: "disqualify reason",
  lost_reason: "lost reason",
  document_kind: "document kind",
  decision_topic: "decision topic",
  outreach_channel: "channel",
  lead_stage: "lead stage",
  partner_lead_status: "partnership-lead status",
  partner_kind: "partner kind",
  milestone_step: "milestone step",
  paper_kind: "agreement kind",
  region: "region",
  language: "language",
};

/** Options a rule names by key, each with why: renamed and moved, never archived. */
const KEPT: Partial<Record<ListKind, Readonly<Record<string, string>>>> = {
  document_kind: { [PROFILE_KIND]: "the company profile's kind, which every company page draws first" },
};

export interface OptionItem {
  key: string;
  label: string;
  /** 1-based among the active options; null once archived. */
  position: number | null;
  active: boolean;
  /** Only on a list with roles (`OPTION_ROLES`); null for none. */
  role?: OptionRole | null;
  /** A rule names it by key (`KEPT`), so it is never archived. */
  system?: true;
  /** For a call outcome: before_meeting or discovery, null for always. */
  offeredAt?: OutcomePhase | null;
  /** For a call outcome: its words in a dialer's disposition. */
  dialerWords?: string[];
  /** For a no_contact call outcome: its words in a voicemail greeting. */
  voicemailWords?: string[];
}

/** Convert and Disqualify write a partnership lead's start and two ends, so they stay on the list. */
const lockedByRole = (list: EditableList, role: string | null) => list === "partner_lead_status" && !!role;

const itemOf = (list: EditableList, r: typeof optionListItems.$inferSelect, position: number | null): OptionItem => ({
  key: r.key,
  label: r.label,
  position,
  active: r.active,
  ...(OPTION_ROLES[kindOf(list)] ? { role: (r.role as OptionRole | null) ?? null } : {}),
  ...(KEPT[kindOf(list)]?.[r.key] || lockedByRole(list, r.role) ? { system: true as const } : {}),
  ...(list === "call_outcome" ? { offeredAt: (r.offeredAt as OutcomePhase | null) ?? null, dialerWords: r.dialerWords, voicemailWords: r.voicemailWords } : {}),
});

/** Active in order, then the archived ones by label. */
export async function optionList(db: DbOrTx, list: EditableList): Promise<OptionItem[]> {
  const rows = await db
    .select()
    .from(optionListItems)
    .where(eq(optionListItems.list, list))
    .orderBy(asc(optionListItems.position), asc(optionListItems.label));
  return orderedItems(list, rows);
}

function orderedItems(list: EditableList, rows: ReadonlyArray<typeof optionListItems.$inferSelect>): OptionItem[] {
  const active = rows.filter((r) => r.active);
  return [
    ...active.map((r, i) => itemOf(list, r, i + 1)),
    ...rows
      .filter((r) => !r.active)
      .sort((a, b) => a.label.localeCompare(b.label))
      .map((r) => itemOf(list, r, null)),
  ];
}

/** In the strip's order, the archived ones after, each with its role and its two flags. */
export async function leadStages(db: DbOrTx): Promise<LeadStage[]> {
  const rows = await db
    .select()
    .from(optionListItems)
    .where(eq(optionListItems.list, "lead_stage"))
    .orderBy(asc(optionListItems.position), asc(optionListItems.label));
  const items = new Map(rows.map((r) => [r.key, r]));
  return orderedItems("lead_stage", rows).map((item) => {
    const row = items.get(item.key)!;
    return { ...item, role: isLeadStageRole(row.role) ? row.role : null, pipeline: row.pipeline, converts: row.converts, onBoard: row.onBoard };
  });
}

/** With how many leads stand at each: what a stage's Archive asks to move. */
export async function leadStagesHeld(db: DbOrTx): Promise<LeadStage[]> {
  const [stages, counts] = await Promise.all([
    leadStages(db),
    db.select({ status: leads.status, n: count() }).from(leads).groupBy(leads.status),
  ]);
  const held = new Map(counts.map((c) => [c.status, c.n]));
  return stages.map((s) => ({ ...s, held: held.get(s.key) ?? 0 }));
}

/**
 * This stage, every one after it on the ladder and the converted stage are on the pipeline side of the
 * outreach line. A touch counts on the side its person's lead stood on then (`touchSide`), so moving the
 * line moves history too, on purpose. Admins only, at every call site.
 */
export async function startPipelineAt(tx: DbOrTx, actorUserId: string, key: string): Promise<LeadStage[]> {
  const stages = await leadStages(tx);
  const stage = stages.find((s) => s.key === key);
  if (!stage) throw new SettingsError(`“${key}” is not a lead stage; list_lead_stages names them.`);
  const ladder = ladderOf(stages);
  const at = ladder.indexOf(key);
  if (at < 0 && stage.role !== "converted") {
    throw new SettingsError(`The pipeline starts at a working stage or at the converted one, and “${stage.label}” is neither.`);
  }
  const pipeline = new Set([...(at < 0 ? [] : ladder.slice(at)), ...stages.filter((s) => s.role === "converted").map((s) => s.key)]);
  const before = stages.filter((s) => s.pipeline).map((s) => s.key);
  for (const s of stages) {
    if (s.pipeline === pipeline.has(s.key)) continue;
    await tx
      .update(optionListItems)
      .set({ pipeline: pipeline.has(s.key), updatedAt: new Date() })
      .where(and(eq(optionListItems.list, "lead_stage"), eq(optionListItems.key, s.key)));
  }
  await writeAudit(tx, {
    actorUserId,
    action: "option_list.pipeline_moved",
    entityType: "option_list_item",
    entityId: `lead_stage:${key}`,
    before: { pipeline: before },
    after: { pipeline: [...pipeline] },
  });
  return leadStages(tx);
}

/**
 * Only a working stage on the ladder converts, and one always must, or no lead could become an
 * opportunity. Admins only, at every call site.
 */
export async function setStageConverts(tx: DbOrTx, actorUserId: string, key: string, converts: boolean): Promise<LeadStage[]> {
  const stages = await leadStages(tx);
  const stage = stages.find((s) => s.key === key);
  if (!stage) throw new SettingsError(`“${key}” is not a lead stage; list_lead_stages names them.`);
  if (stage.converts === converts) return stages;
  if (converts && !ladderOf(stages).includes(key)) {
    throw new SettingsError(`A lead converts from a working stage, and “${stage.label}” is not one.`);
  }
  if (!converts && !stages.some((s) => s.converts && s.key !== key)) {
    throw new SettingsError(`“${stage.label}” is the only stage a lead converts from: let another stage convert first.`);
  }
  await tx
    .update(optionListItems)
    .set({ converts, updatedAt: new Date() })
    .where(and(eq(optionListItems.list, "lead_stage"), eq(optionListItems.key, key)));
  await writeAudit(tx, {
    actorUserId,
    action: "option_list.converts_changed",
    entityType: "option_list_item",
    entityId: `lead_stage:${key}`,
    before: { converts: stage.converts },
    after: { converts },
  });
  return leadStages(tx);
}

/**
 * Its leads are the Opportunities board's first columns and leave the Leads bucket. Only a working stage
 * on the ladder. Admins only, at every call site.
 */
export async function setStageOnBoard(tx: DbOrTx, actorUserId: string, key: string, onBoard: boolean): Promise<LeadStage[]> {
  const stages = await leadStages(tx);
  const stage = stages.find((s) => s.key === key);
  if (!stage) throw new SettingsError(`“${key}” is not a lead stage; list_lead_stages names them.`);
  if (stage.onBoard === onBoard) return stages;
  if (onBoard && !ladderOf(stages).includes(key)) {
    throw new SettingsError(`Only a working stage is worked on the board, and “${stage.label}” is not one.`);
  }
  await tx
    .update(optionListItems)
    .set({ onBoard, updatedAt: new Date() })
    .where(and(eq(optionListItems.list, "lead_stage"), eq(optionListItems.key, key)));
  await writeAudit(tx, {
    actorUserId,
    action: "option_list.on_board_changed",
    entityType: "option_list_item",
    entityId: `lead_stage:${key}`,
    before: { onBoard: stage.onBoard },
    after: { onBoard },
  });
  return leadStages(tx);
}

export async function optionLists(db: DbOrTx): Promise<Record<OptionListName, OptionItem[]>> {
  const lists = await Promise.all(OPTION_LISTS.map((list) => optionList(db, list)));
  return Object.fromEntries(OPTION_LISTS.map((list, i) => [list, lists[i]!])) as Record<OptionListName, OptionItem[]>;
}

/** What a new write may store, in order. */
export async function offeredKeys(db: DbOrTx, list: OptionListName): Promise<string[]> {
  return (await optionList(db, list)).filter((i) => i.active).map((i) => i.key);
}

/** The active options in order, and `keep`, the record's own, even once archived. */
export const offeredOptions = (items: readonly OptionItem[], keep?: string | null) =>
  items.filter((i) => i.active || i.key === keep).map((i) => ({ value: i.key, label: i.label }));

/** Its key for a value nobody listed. */
export const optionLabel = (items: readonly OptionItem[], key: string) => items.find((i) => i.key === key)?.label ?? key;

/** What a new write may store. */
export async function isOfferedOption(db: DbOrTx, list: EditableList, key: string): Promise<boolean> {
  const [row] = await db
    .select({ active: optionListItems.active })
    .from(optionListItems)
    .where(and(eq(optionListItems.list, list), eq(optionListItems.key, key)))
    .limit(1);
  return !!row?.active;
}

export interface OptionChange {
  list: EditableList;
  key: string;
  /** The key is made from what was sent ("Too expensive" becomes too_expensive). */
  add?: boolean;
  label?: string;
  /** null moves it first. Also where an add or a restore lands (default: the end). */
  after?: string | null;
  /** true archives it (off the pickers, kept on records); false restores it. */
  archived?: boolean;
  /** One of the list's `OPTION_ROLES`, or null for none. */
  role?: string | null;
  /** A lead stage archived while leads hold it: the active working stage they move to first. */
  moveTo?: string;
  /** For a call outcome: before_meeting, discovery, or null for always. */
  offeredAt?: string | null;
  /** Replaces what the outcome had: a disposition holding one maps to it. */
  dialerWords?: readonly string[];
  /** Replaces what a no_contact outcome had. */
  voicemailWords?: readonly string[];
}

/** Trimmed, lower case, once each, in the order given. */
function cleanWords(words: readonly string[], what: string): string[] {
  const clean = [...new Set(words.map((w) => w.replace(/\s+/g, " ").trim().toLowerCase()).filter(Boolean))];
  if (clean.length > 50 || clean.some((w) => w.length > 60)) throw new SettingsError(`${what} are at most 50, each 1 to 60 characters.`);
  return clean;
}

const quoted = (value: string) => `“${value}”`;

/**
 * In the caller's transaction. Refused in a sentence when it cannot be made. Admins only, at every call
 * site.
 */
export async function changeOptionListItem(tx: DbOrTx, actorUserId: string, input: OptionChange): Promise<OptionItem[]> {
  const { list } = input;
  // A server action's bound list arrives from the browser, so it is checked here for every caller.
  const kind = kindOf(list);
  const ofPipeline = kind === "milestone_step" || kind === "paper_kind";
  if (!isOptionListName(list) && list !== "lead_stage" && !ofPipeline) throw new SettingsError(`The lists are ${OPTION_LISTS.join(", ")}.`);
  if (ofPipeline) {
    const pipelineId = list.slice(kind.length + 1);
    const [pipeline] = await tx.select({ id: pipelines.id }).from(pipelines).where(eq(pipelines.id, pipelineId)).limit(1);
    if (!pipeline) throw new SettingsError(`No pipeline has the id ${pipelineId}; list_pipelines names them.`);
  }
  const noun = NOUN[kind];
  const stage = list === "lead_stage";
  // A region is keyed by its words, as records hold them. Renaming one relabels the picker only: records
  // keep the words they were saved with.
  const key = input.add ? (list === "region" ? (input.label ?? input.key).trim() : toSlug(input.key)) : input.key.trim();
  if (!key) throw new SettingsError(`Name the ${noun}.`);
  const items = await optionList(tx, list);
  const row = items.find((i) => i.key === key);
  const label = input.label?.trim() ?? (input.add ? input.key.trim() : undefined);
  // A stage's word sits in a strip tab and a board column head.
  const longest = stage ? 40 : 60;
  if (label !== undefined && (!label || label.length > longest)) throw new SettingsError(`A ${noun}'s label is 1 to ${longest} characters.`);

  if (input.add) {
    if (row) throw new SettingsError(`${quoted(key)} is already a ${noun}${row.active ? "" : " (archived): restore it instead"}.`);
    // A second "won" beside the steps every pipeline has would count twice.
    if (kind === "milestone_step" && (LIFECYCLE_STEPS as readonly string[]).includes(key)) {
      throw new SettingsError(`${quoted(key)} is a step every pipeline has already: name this one differently.`);
    }
    // The quote shell is Fennec's own paper, held under that kind on every deal.
    if (kind === "paper_kind" && key === QUOTE_KIND) throw new SettingsError(`${quoted(key)} is the quote Fennec opens itself: name this kind differently.`);
  } else if (!row) {
    throw new SettingsError(`${quoted(key)} is not a ${noun} on this list. Send add: true to add it.`);
  }
  if (input.archived === false && row?.active) throw new SettingsError(`${quoted(key)} is not archived.`);
  // A stage a feature depends on can be renamed and moved, never archived. The rest go, their leads moved
  // first.
  let moved = 0;
  if (stage && input.archived === true && row?.active) moved = await moveLeadsOff(tx, actorUserId, key, input.moveTo);
  if (input.archived === true && !row?.active) throw new SettingsError(`${quoted(key)} is already archived.`);
  const kept = KEPT[kind]?.[key] ?? (row && lockedByRole(list, row.role ?? null) ? "where a partnership lead starts or ends, which Convert and Disqualify write" : undefined);
  if (input.archived === true && kept) throw new SettingsError(`${quoted(key)} is ${kept}, so it stays on the list: rename it with a label instead.`);
  if (input.role !== undefined) {
    // A lead stage's role is what the rules ask of it (`STAGE_KEY`), so it never moves; nor does a partnership
    // lead's.
    if (FIXED_ROLE_LISTS.has(kind)) throw new SettingsError(`A ${noun}'s role never changes: rename or move it instead.`);
    const roles: readonly string[] = OPTION_ROLES[kind] ?? [];
    if (!roles.length) throw new SettingsError(`A ${noun} takes no role.`);
    if (input.role !== null && !roles.includes(input.role)) throw new SettingsError(`A ${noun}'s role is ${roles.join(" or ")}, or null for none.`);
    // The outreach numbers count only calls, sent emails and LinkedIn messages, and need one of them.
    if (kind === "outreach_channel" && input.role !== null && !(key in OUTREACH_COUNTED_KEYS)) {
      throw new SettingsError(`Only ${Object.keys(OUTREACH_COUNTED_KEYS).join(", ")} can be counted as outreach: the Overview has their records. ${quoted(row?.label ?? key)} is logged on the timeline.`);
    }
    if (kind === "outreach_channel" && input.role === null && row?.role && !items.some((i) => i.key !== key && i.role)) {
      throw new SettingsError(`${quoted(row.label)} is the only channel counted as outreach: count another first.`);
    }
  }
  // No other list has these.
  const outcomeFields = input.offeredAt !== undefined || input.dialerWords !== undefined || input.voicemailWords !== undefined;
  if (outcomeFields && list !== "call_outcome") throw new SettingsError(`A ${noun} takes no stages or words: only a call outcome does.`);
  if (input.offeredAt != null && !(OUTCOME_PHASES as readonly string[]).includes(input.offeredAt)) {
    throw new SettingsError(`A call outcome is offered at ${OUTCOME_PHASES.join(" or ")}, or null for always.`);
  }
  const dialerWords = input.dialerWords && cleanWords(input.dialerWords, "Dialer words");
  const voicemailWords = input.voicemailWords && cleanWords(input.voicemailWords, "Voicemail words");
  const roleAfter = input.role !== undefined ? input.role : (row?.role ?? null);
  if (voicemailWords?.length && roleAfter !== "no_contact") {
    throw new SettingsError(`Only a no contact outcome (role no_contact) holds voicemail words: a voicemail is nobody picking up.`);
  }
  const outcomeSet = {
    ...(input.offeredAt !== undefined ? { offeredAt: input.offeredAt } : {}),
    ...(dialerWords ? { dialerWords } : {}),
    ...(voicemailWords ? { voicemailWords } : {}),
  };
  if (input.after !== undefined && row && !row.active && input.archived !== false) {
    throw new SettingsError(`${quoted(key)} is archived: restore it before moving it.`);
  }
  // Two options under one name cannot be told apart on a picker or a report.
  if (label !== undefined) {
    const same = (text: string) => text.replace(/\s+/g, " ").toLowerCase();
    const taken = items.find((i) => i.key !== key && same(i.label) === same(label));
    if (taken) throw new SettingsError(`${quoted(taken.label)} is already the name of the ${noun} ${quoted(taken.key)}: pick another name.`);
  }

  // An archived option keeps no place.
  let order = items.filter((i) => i.active && i.key !== key).map((i) => i.key);
  const active = input.archived === true ? false : input.add || input.archived === false ? true : !!row?.active;
  if (active) {
    const placed = input.after !== undefined || input.add || input.archived === false;
    const after = input.after;
    if (!placed) {
      order = items.filter((i) => i.active).map((i) => i.key);
    } else if (after === undefined) {
      order.push(key);
    } else if (after === null) {
      order.unshift(key);
    } else {
      const at = order.indexOf(after);
      if (at < 0) throw new SettingsError(`${quoted(after)} is not another active ${noun} to put ${quoted(key)} after.`);
      order.splice(at + 1, 0, key);
    }
  }

  const now = new Date();
  if (input.add) {
    // A stage an admin adds takes no role, so nothing automatic moves a lead into it. It sits on the outreach
    // side of the stage before it, and converts only once an admin says so.
    const before = stage ? order[order.indexOf(key) - 1] : undefined;
    const pipeline = stage && before ? !!(await leadStages(tx)).find((s) => s.key === before)?.pipeline : false;
    await tx.insert(optionListItems).values({ list, key, label: label!, position: 0, active: true, pipeline, role: input.role ?? null, ...outcomeSet });
  } else if (label !== undefined || input.archived !== undefined || input.role !== undefined || outcomeFields) {
    await tx
      .update(optionListItems)
      .set({ ...(label !== undefined ? { label } : {}), ...(input.role !== undefined ? { role: input.role } : {}), ...outcomeSet, active, updatedAt: now })
      .where(and(eq(optionListItems.list, list), eq(optionListItems.key, key)));
  }
  for (const [i, k] of order.entries()) {
    if (items.find((item) => item.key === k)?.position === i + 1 && k !== key) continue;
    await tx
      .update(optionListItems)
      .set({ position: i + 1, updatedAt: now })
      .where(and(eq(optionListItems.list, list), eq(optionListItems.key, k)));
  }

  await writeAudit(tx, {
    actorUserId,
    action: "option_list.item_changed",
    entityType: "option_list_item",
    entityId: `${list}:${key}`,
    before: row ? { label: row.label, position: row.position, active: row.active, ...(row.role !== undefined ? { role: row.role } : {}) } : null,
    after: { ...input, key, position: active ? order.indexOf(key) + 1 : null, ...(moved ? { moved } : {}) },
  });
  return optionList(tx, list);
}

/**
 * Refused for a stage a feature depends on (`stageLockReason`) and for the only stage a lead converts
 * from. Otherwise its leads move to `moveTo` in the caller's transaction, each a stage change in the
 * history with the reason, but no milestone and no automatic move reacts. Returns how many moved.
 */
async function moveLeadsOff(tx: DbOrTx, actorUserId: string, key: string, moveTo: string | undefined): Promise<number> {
  const stages = await leadStages(tx);
  const stage = stages.find((s) => s.key === key)!;
  const locked = stageLockReason(stage.role);
  if (locked) throw new SettingsError(`${quoted(stage.label)} can't be archived: ${locked}.`);
  if (stage.converts && !stages.some((s) => s.active && s.converts && s.key !== key)) {
    throw new SettingsError(`${quoted(stage.label)} is the only stage a lead converts from: let another stage convert first.`);
  }
  const held = await tx
    .select({ id: leads.id, contactId: leads.contactId })
    .from(leads)
    .where(eq(leads.status, key))
    .for("update");
  if (held.length === 0) return 0;
  const { leadNoun } = await getSettings(tx);
  const count = renameLead(held.length === 1 ? "1 lead" : `${held.length} leads`, leadNoun);
  // Never a meeting stage, which only a meeting writes.
  const targets = stages.filter((s) => s.key !== key && ladderOf(stages).includes(s.key) && s.role !== "meeting_booked" && s.role !== "meeting_held");
  const target = targets.find((s) => s.key === moveTo);
  if (!target) {
    throw new SettingsError(
      `${quoted(stage.label)} holds ${count}: say which stage they move to (moveTo), one of ${targets.map((s) => s.key).join(", ")}.`,
    );
  }
  const now = new Date();
  await tx.update(leads).set({ status: target.key, updatedAt: now }).where(eq(leads.status, key));
  for (const lead of held) {
    await recordActivity(tx, {
      kind: "system",
      subjectType: "contact",
      subjectId: lead.contactId,
      contactId: lead.contactId,
      actorUserId,
      title: `${renameLead("Lead stage", leadNoun)}: ${stage.label} → ${target.label} (${stage.label} was archived)`,
      payload: { leadId: lead.id, source: "stage_archived" },
    });
    await writeAudit(tx, {
      actorUserId,
      action: "lead.stage_changed",
      entityType: "lead",
      entityId: lead.id,
      before: { status: key },
      after: { source: "stage_archived", status: target.key },
    });
  }
  return held.length;
}

/** Archived ones too. Calls ask an outcome's role, never its key. */
export async function callOutcomeRoles(db: DbOrTx): Promise<Map<string, CallOutcomeRole | null>> {
  const rows = await db
    .select({ key: optionListItems.key, role: optionListItems.role })
    .from(optionListItems)
    .where(eq(optionListItems.list, "call_outcome"));
  return new Map(rows.map((r) => [r.key, (r.role as CallOutcomeRole | null) ?? null]));
}

/** The active ones in the list's order: what `mapDisposition` and the voicemail check read. */
export async function callOutcomeWords(db: DbOrTx): Promise<OutcomeWords[]> {
  return (await optionList(db, "call_outcome"))
    .filter((o) => o.active)
    .map((o) => ({ key: o.key, role: (o.role as CallOutcomeRole | null) ?? null, dialerWords: o.dialerWords ?? [], voicemailWords: o.voicemailWords ?? [] }));
}

/** What attribution, payouts and the portal invite take. */
async function earningKinds(db: DbOrTx): Promise<Set<string>> {
  const rows = await db
    .select({ key: optionListItems.key })
    .from(optionListItems)
    .where(and(eq(optionListItems.list, "partner_kind"), eq(optionListItems.role, "earns")));
  return new Set(rows.map((r) => r.key));
}

/** `kind` is a column or an expression. */
export const kindEarnsSql = (kind: SQL | AnyColumn) =>
  sql`${kind} IN (SELECT key FROM option_list_items WHERE list = 'partner_kind' AND role = 'earns')`;

/** A referral commission. */
export async function kindEarns(db: DbOrTx, kind: string): Promise<boolean> {
  return (await earningKinds(db)).has(kind);
}
