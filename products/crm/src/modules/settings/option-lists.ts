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

export { OPTION_ROLES, OPTION_ROLE_VALUES, type OptionRole } from "./option-roles";

/**
 * Ordered option lists (Anselm: "an admin-editable ordered list for
 * stages, call outcomes and reasons"). Each list is rows of key, label,
 * position and active (migration 0136, which wrote the values the code used to
 * hold). The key is what records store and never changes; the label is what
 * people read. An inactive option is off every picker and stays on the records
 * that hold it.
 *
 * Edited where it is picked, through "Edit list…" beside the picker (admins),
 * and over MCP with `list_picklists` / `set_picklist_option`.
 *
 * The client record's document kinds and decision topics joined
 * (migration 0142, which wrote what a fresh instance offers). They go with the
 * documents module.
 *
 * The lead stages are a list here too (migration 0143), kept apart from the
 * picklists: each carries a role the rules read, and they are edited from the
 * Leads stage strip and over `list_lead_stages` / `set_lead_stage`.
 *
 * A partnership lead's status and a partner's kind joined (the
 * configuration plan's Day 4 PR 3, migration 0175), when they and the call
 * outcomes left their enums: each is edited beside its picker or strip, and
 * over the same two tools.
 *
 * The regions joined (PLAT-18, migration 0204): what the region
 * picker on every record's form offers. A region's key is its words as typed
 * ("South Africa"), never a slug, because records have always stored the words
 * and none is rewritten. A value not on the list stays on its record and shows
 * as stored. An empty list (a fresh install) leaves the field free text.
 *
 * A contact's language joined the same day (PLAT-15, migration 0205): it left
 * its enum for text held to this list by a foreign key, ar, fr and en kept as
 * keys so no sender breaks, edited beside the language field on a person's
 * page.
 */
export const OPTION_LISTS = [
  "call_outcome",
  "disqualify_reason",
  "lost_reason",
  "document_kind",
  "decision_topic",
  "partner_lead_status",
  "partner_kind",
  "acquisition_disposition",
  "outreach_channel",
  "region",
  "language",
] as const;
export type OptionListName = (typeof OPTION_LISTS)[number];

/** Why a prospect is dismissed (PART-18, migration 0192), left out while the acquisition module is off. */
export const ACQUISITION_OPTION_LISTS: readonly OptionListName[] = ["acquisition_disposition"];

/** The client record's two lists, which a tool or a page leaves out while the documents module is off. */
export const DOCUMENT_OPTION_LISTS: readonly OptionListName[] = ["document_kind", "decision_topic"];

/** The partners module's two lists, left out the same way while it is off. */
export const PARTNER_OPTION_LISTS: readonly OptionListName[] = ["partner_lead_status", "partner_kind"];

export const isOptionListName = (value: string): value is OptionListName =>
  (OPTION_LISTS as readonly string[]).includes(value);

/**
 * Every list this module edits: the picklists, the lead stages and each
 * pipeline's milestone steps (`milestone_step:<pipelineId>`, PROC-08; edited
 * from an opportunity's Milestones box and `set_milestone_step`).
 */
export type EditableList = OptionListName | "lead_stage" | `milestone_step:${string}` | `paper_kind:${string}`;
/** A list's kind: its name, or `milestone_step` / `paper_kind` for any pipeline's. */
export type ListKind = OptionListName | "lead_stage" | "milestone_step" | "paper_kind";

/** A pipeline's milestone steps' list. */
export const milestoneStepList = (pipelineId: string) => `milestone_step:${pipelineId}` as const;
/** A pipeline's paper kinds' list (DEAL-01): the documents its deals send. */
export const paperKindList = (pipelineId: string) => `paper_kind:${pipelineId}` as const;
const PIPELINE_LISTS = ["milestone_step", "paper_kind"] as const;
const kindOf = (list: EditableList): ListKind => PIPELINE_LISTS.find((k) => list.startsWith(`${k}:`)) ?? (list as ListKind);

const NOUN: Record<ListKind, string> = {
  call_outcome: "call outcome",
  disqualify_reason: "disqualify reason",
  lost_reason: "lost reason",
  document_kind: "document kind",
  decision_topic: "decision topic",
  acquisition_disposition: "dismissal reason",
  outreach_channel: "channel",
  lead_stage: "lead stage",
  partner_lead_status: "partnership-lead status",
  partner_kind: "partner kind",
  milestone_step: "milestone step",
  paper_kind: "agreement kind",
  region: "region",
  language: "language",
};

/**
 * Options a rule names by key, each with why: renamed and moved, never
 * archived. The company profile's kind is the one: one living
 * profile per company, drawn first on its page.
 */
const KEPT: Partial<Record<ListKind, Readonly<Record<string, string>>>> = {
  document_kind: { [PROFILE_KIND]: "the company profile's kind, which every company page draws first" },
};

export interface OptionItem {
  key: string;
  label: string;
  /** 1-based place among the active options; null once archived. */
  position: number | null;
  active: boolean;
  /** On a list with roles only (`OPTION_ROLES`): the option's role, or null for none. */
  role?: OptionRole | null;
  /** A rule names it by key (`KEPT`), so it is never archived. */
  system?: true;
  /** A call outcome's (migration 0195): where it is offered, before_meeting or discovery, null for always. */
  offeredAt?: OutcomePhase | null;
  /** A call outcome's words in a dialer's disposition. */
  dialerWords?: string[];
  /** A no_contact call outcome's words in a voicemail greeting. */
  voicemailWords?: string[];
}

/** A partnership lead's start and its two ends: Convert and Disqualify write them, so they stay on the list. */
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

/** One list: its active options in order, then the archived ones by label. */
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

/**
 * The lead stages in the strip's order, the archived ones after, each with its
 * role and its two flags: what the strip, the filter, the stage bar and
 * `list_lead_stages` show.
 */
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

/** The lead stages with how many leads stand at each (Corwin): what a stage's Archive asks to move. */
export async function leadStagesHeld(db: DbOrTx): Promise<LeadStage[]> {
  const [stages, counts] = await Promise.all([
    leadStages(db),
    db.select({ status: leads.status, n: count() }).from(leads).groupBy(leads.status),
  ]);
  const held = new Map(counts.map((c) => [c.status, c.n]));
  return stages.map((s) => ({ ...s, held: held.get(s.key) ?? 0 }));
}

/**
 * "Pipeline starts here" on a lead stage (PROC-04, the configuration plan of):
 * that stage, every stage after it on the ladder and the converted
 * stage are on the pipeline side of the outreach line; the stages before it
 * and the parked and disqualified ones are not. A touch counts on the side its
 * person's lead stood on then (`touchSide`), so moving the line moves history
 * too: that is the point. Admins only, at every call site.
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
 * "Can convert from here" on a lead stage (PROC-02, the configuration plan of):
 * whether a lead at this stage converts to an opportunity. Only a
 * working stage on the ladder converts, and one always does, or no lead could
 * ever become an opportunity. Admins only, at every call site.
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
 * "Worked on the Opportunities board" on a lead stage (PROC-14, DEAL-06): its
 * leads are the board's first columns and leave the Leads bucket. Only a
 * working stage on the ladder is worked anywhere. Admins only, at every call site.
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

/** Every list at once, for a page that shows several pickers. */
export async function optionLists(db: DbOrTx): Promise<Record<OptionListName, OptionItem[]>> {
  const lists = await Promise.all(OPTION_LISTS.map((list) => optionList(db, list)));
  return Object.fromEntries(OPTION_LISTS.map((list, i) => [list, lists[i]!])) as Record<OptionListName, OptionItem[]>;
}

/** The keys a new write may store, in order: the active options. */
export async function offeredKeys(db: DbOrTx, list: OptionListName): Promise<string[]> {
  return (await optionList(db, list)).filter((i) => i.active).map((i) => i.key);
}

/** What a picker offers: the active options, in order, and `keep`, the record's own, even once archived. */
export const offeredOptions = (items: readonly OptionItem[], keep?: string | null) =>
  items.filter((i) => i.active || i.key === keep).map((i) => ({ value: i.key, label: i.label }));

/** An option's label, else its key: a value nobody listed reads as stored. */
export const optionLabel = (items: readonly OptionItem[], key: string) => items.find((i) => i.key === key)?.label ?? key;

/** Whether `key` is an active option of `list`: what a new write may store. */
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
  /** Put a new option on the list; the key is made from what was sent ("Too expensive" → too_expensive). */
  add?: boolean;
  label?: string;
  /** Move it to just after this key; null moves it first. Also where an add or a restore lands (default: the end). */
  after?: string | null;
  /** true archives it (off the pickers, kept on records); false restores it. */
  archived?: boolean;
  /** One of the list's `OPTION_ROLES`, or null for none; only a list with roles takes it. */
  role?: string | null;
  /** A lead stage archived while leads hold it: the active working stage they move to first. */
  moveTo?: string;
  /** A call outcome's stages (PROC-07, N4): before_meeting, discovery, or null for always. */
  offeredAt?: string | null;
  /** A call outcome's dialer words, replacing what it had: a disposition holding one maps to it. */
  dialerWords?: readonly string[];
  /** A no_contact call outcome's voicemail words, replacing what it had. */
  voicemailWords?: readonly string[];
}

/** Words as a list stores them: trimmed, lower case, once each, in the order given. */
function cleanWords(words: readonly string[], what: string): string[] {
  const clean = [...new Set(words.map((w) => w.replace(/\s+/g, " ").trim().toLowerCase()).filter(Boolean))];
  if (clean.length > 50 || clean.some((w) => w.length > 60)) throw new SettingsError(`${what} are at most 50, each 1 to 60 characters.`);
  return clean;
}

const quoted = (value: string) => `“${value}”`;

/**
 * One option's change, in the caller's transaction: add, restore, move,
 * archive and rename, refused in a sentence when it cannot be made. Admins
 * only, at every call site. Returns the list as `optionList` reads it.
 */
export async function changeOptionListItem(tx: DbOrTx, actorUserId: string, input: OptionChange): Promise<OptionItem[]> {
  const { list } = input;
  // A server action's bound list arrives from the browser, so it is checked here, once for every caller.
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
  // A region is keyed by its words, as records hold them (PLAT-18): the label an editor sends, else the value.
  // ponytail: a renamed region relabels the picker only; records keep the words they were saved with.
  const key = input.add ? (list === "region" ? (input.label ?? input.key).trim() : toSlug(input.key)) : input.key.trim();
  if (!key) throw new SettingsError(`Name the ${noun}.`);
  const items = await optionList(tx, list);
  const row = items.find((i) => i.key === key);
  const label = input.label?.trim() ?? (input.add ? input.key.trim() : undefined);
  // A stage's word sits in a strip tab and a board column head, as the stage label setting kept it.
  const longest = stage ? 40 : 60;
  if (label !== undefined && (!label || label.length > longest)) throw new SettingsError(`A ${noun}'s label is 1 to ${longest} characters.`);

  if (input.add) {
    if (row) throw new SettingsError(`${quoted(key)} is already a ${noun}${row.active ? "" : " (archived): restore it instead"}.`);
    // A pipeline's own step beside the ones every pipeline has: a second "won" would count twice.
    if (kind === "milestone_step" && (LIFECYCLE_STEPS as readonly string[]).includes(key)) {
      throw new SettingsError(`${quoted(key)} is a step every pipeline has already: name this one differently.`);
    }
    // The quote shell is Fennec's own paper, held under that kind on every deal.
    if (kind === "paper_kind" && key === QUOTE_KIND) throw new SettingsError(`${quoted(key)} is the quote Fennec opens itself: name this kind differently.`);
  } else if (!row) {
    throw new SettingsError(`${quoted(key)} is not a ${noun} on this list. Send add: true to add it.`);
  }
  if (input.archived === false && row?.active) throw new SettingsError(`${quoted(key)} is not archived.`);
  // A stage a feature depends on stays on the strip (Corwin): it can be
  // renamed and moved. The rest go, their leads moved first.
  let moved = 0;
  if (stage && input.archived === true && row?.active) moved = await moveLeadsOff(tx, actorUserId, key, input.moveTo);
  if (input.archived === true && !row?.active) throw new SettingsError(`${quoted(key)} is already archived.`);
  const kept = KEPT[kind]?.[key] ?? (row && lockedByRole(list, row.role ?? null) ? "where a partnership lead starts or ends, which Convert and Disqualify write" : undefined);
  if (input.archived === true && kept) throw new SettingsError(`${quoted(key)} is ${kept}, so it stays on the list: rename it with a label instead.`);
  if (input.role !== undefined) {
    // A lead stage's role is what the rules ask of it (`STAGE_KEY`), so it never moves; nor a partnership lead's.
    if (FIXED_ROLE_LISTS.has(kind)) throw new SettingsError(`A ${noun}'s role never changes: rename or move it instead.`);
    const roles: readonly string[] = OPTION_ROLES[kind] ?? [];
    if (!roles.length) throw new SettingsError(`A ${noun} takes no role.`);
    if (input.role !== null && !roles.includes(input.role)) throw new SettingsError(`A ${noun}'s role is ${roles.join(" or ")}, or null for none.`);
    // PROC-13: the outreach numbers count calls, sent emails and LinkedIn messages, and need one of them.
    if (kind === "outreach_channel" && input.role !== null && !(key in OUTREACH_COUNTED_KEYS)) {
      throw new SettingsError(`Only ${Object.keys(OUTREACH_COUNTED_KEYS).join(", ")} can be counted as outreach: the Overview has their records. ${quoted(row?.label ?? key)} is logged on the timeline.`);
    }
    if (kind === "outreach_channel" && input.role === null && row?.role && !items.some((i) => i.key !== key && i.role)) {
      throw new SettingsError(`${quoted(row.label)} is the only channel counted as outreach: count another first.`);
    }
  }
  // A call outcome's stages and words (PROC-07, N4); no other list has them.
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

  // The active order after the change; an archived option keeps no place.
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
    // A stage an admin adds (Decision 3) takes no role, so nothing automatic
    // moves a lead into it; it sits on the side of the outreach line the stage
    // before it is on, and converts only once an admin says so.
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
 * Before a lead stage is archived (Corwin): refused for a stage a
 * feature depends on (`stageLockReason`) and for the only stage a lead
 * converts from; otherwise the leads at it move to `moveTo`, an active working
 * stage, in the caller's transaction. As the pipeline stages' archive does,
 * each move is a stage change in the lead's history and audit trail, with the
 * reason, and nothing else reacts to it: no milestone (it proves no step) and
 * no automatic move. The stage history stays true: the lead was at the
 * archived stage, then moved because it was archived. Returns how many moved.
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
  // Into a working stage a person can drop a card on: never a meeting stage, which only a meeting writes.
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

/**
 * Each call outcome on the list, archived ones too, with its role (Decision 5,
 * migration 0175): what `isConnectedCall`, `isConnectedOutcome` and the
 * outreach moves ask of an outcome instead of its key.
 */
export async function callOutcomeRoles(db: DbOrTx): Promise<Map<string, CallOutcomeRole | null>> {
  const rows = await db
    .select({ key: optionListItems.key, role: optionListItems.role })
    .from(optionListItems)
    .where(eq(optionListItems.list, "call_outcome"));
  return new Map(rows.map((r) => [r.key, (r.role as CallOutcomeRole | null) ?? null]));
}

/**
 * The active call outcomes in the list's order, each with its role and its
 * dialer and voicemail words (migration 0195): what `mapDisposition` and the
 * voicemail check read when a call comes in or its transcript lands.
 */
export async function callOutcomeWords(db: DbOrTx): Promise<OutcomeWords[]> {
  return (await optionList(db, "call_outcome"))
    .filter((o) => o.active)
    .map((o) => ({ key: o.key, role: (o.role as CallOutcomeRole | null) ?? null, dialerWords: o.dialerWords ?? [], voicemailWords: o.voicemailWords ?? [] }));
}

/** The partner kinds whose role is `earns` (migration 0175): the ones attribution, payouts and the portal invite take. */
async function earningKinds(db: DbOrTx): Promise<Set<string>> {
  const rows = await db
    .select({ key: optionListItems.key })
    .from(optionListItems)
    .where(and(eq(optionListItems.list, "partner_kind"), eq(optionListItems.role, "earns")));
  return new Set(rows.map((r) => r.key));
}

/** `kind` (a column or expression) is a kind whose role is `earns`, in SQL: the filter beside a query's other conditions. */
export const kindEarnsSql = (kind: SQL | AnyColumn) =>
  sql`${kind} IN (SELECT key FROM option_list_items WHERE list = 'partner_kind' AND role = 'earns')`;

/** Whether a partner of `kind` earns a referral commission. */
export async function kindEarns(db: DbOrTx, kind: string): Promise<boolean> {
  return (await earningKinds(db)).has(kind);
}
