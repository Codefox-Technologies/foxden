import { z } from "zod/v3";
import { MAX_JSON_NESTING, nestingWithin } from "@/lib/core/nesting";
import { isStorableText } from "@/lib/core/storable";
import { DomainError } from "@/lib/core/errors";
import { FIELD_TYPES } from "@/lib/core/fields/registry";
import type { FieldTypeKey } from "@/lib/core/types";
import { VIEW_KINDS, type ViewKind } from "@/lib/core/views/types";
import { CLIENT_ACTIONS } from "@/lib/portal/client-actions";
import { PORTAL_SECTIONS, PORTAL_WORD_KEYS, type PortalWordKey } from "@/lib/portal/layout";
import { ENTITY_KEY_RE } from "@/lib/config/keys";
import { AI_COLUMN_TASKS, AI_EXTRACT_TYPES, AI_TIERS } from "@/lib/ai/contract";
import { BOARD_COLOURS, BOARD_ICONS } from "@/lib/ui/board-look";
import { WEEKDAYS } from "@/lib/core/workspace/clock";
import { CARD_HEADER_MAX, CARD_SECTION_NAME_MAX, CARD_SECTIONS_MAX, CARD_TABS, isCardBlock } from "@/lib/core/card/layout";

/**
 * Everything is named by KEY (never id), so an op can refer to a type created earlier in the same change
 * set. Every schema is `.strict()`: a proposer can't smuggle in a property, least of all a risk class,
 * which the server computes.
 */

export const KEY_RE = /^[a-z][a-z0-9_]{0,62}$/;
/** A position is a Postgres `integer`: 2^53 passes `.int()` and fails the statement. */
const pgInt = z.number().int().min(-2_147_483_648).max(2_147_483_647);
export const MAX_OPERATIONS = 200;

const key = z.string().regex(KEY_RE, "invalid_key");
/**
 * A workspace-level key (type, board, automation, policy, calendar, rule):
 * plain, or `tpl.<namespace>.<key>` for an entity a template install owns. Keys inside a parent
 * (fields, stages, views) stay plain.
 */
const entityKey = z.string().regex(ENTITY_KEY_RE, "invalid_key");
const name = z.string().trim().min(1).max(200);
const colour = z.string().min(1).max(32);
const visibility = z.enum(["org", "admins", "private"]);
const preset = z.enum(["edit_all", "edit_content", "edit_assigned", "view_comment"]);
const category = z.enum(["open", "waiting", "done", "cancelled"]);
const fieldTypeKey = z.string().refine((t) => (FIELD_TYPES as string[]).includes(t), "unknown field type") as unknown as z.ZodType<FieldTypeKey>;
/** A person by email, an agent by its key. */
const principalRef = z.string().min(1).max(320);
const json = z.unknown();

const choice = z.object({ id: z.string().uuid().optional(), label: z.string().trim().min(1).max(200), colour: colour.optional(), archived: z.boolean().optional() }).strict();
const unit = z.object({ text: z.string(), at: z.enum(["prefix", "suffix"]) }).strict();
const clock = z.enum(["12h", "24h"]);
const watch = z.array(z.string().min(1).max(64)).min(1).max(50);
const fieldOptions = z.object({
  choices: z.array(choice).max(500).optional(),
  currency: z.string().optional(), unit: unit.optional(), clock: clock.optional(), watch: watch.optional(),
  decimals: z.number().int().optional(),
  max: z.number().int().optional(),
  /** link / dependency: the target object type's KEY */
  target: entityKey.optional(),
  targetBoards: z.array(entityKey).min(1).optional(),
  sourceType: entityKey.optional(),
  many: z.boolean().optional(),
  /** a backlink: the forward link field's key on the target type */
  inverseOf: key.optional(),
  /** link: both ends must share a client account (the link command enforces it) */
  sameAccount: z.boolean().optional(),
  participant: z.boolean().optional(),
  /** Naming someone tells them. Left out on a new field: on. */
  notifyOnAssign: z.boolean().optional(),
  /** formula: the expression, fields as {key} */
  formula: z.string().min(1).max(2000).optional(),
  /** lookup / rollup: a link field's KEY on this type, or "children" / "self" (rollups) */
  via: z.string().min(1).max(64).optional(),
  /** lookup / rollup: the field KEY read on each source record, "title", or "$time" (hours logged) */
  sourceField: z.string().min(1).max(64).nullable().optional(),
  /** rollup */
  agg: z.enum(["count", "sum", "avg", "min", "max", "progress"]).optional(),
  /** rollup via children: the sub-record type's KEY */
  childType: entityKey.optional(),
  /**
   * Input fields by KEY ("title" too). A classify column's labels are its `choices`.
   * lib/ai/columns/define.ts validates it against the type.
   */
  ai: z.object({
    task: z.enum(AI_COLUMN_TASKS),
    inputs: z.array(z.string().min(1).max(64)).min(1).max(20),
    instruction: z.string().trim().min(1).max(2000),
    extract: z.enum(AI_EXTRACT_TYPES).optional(),
    tier: z.enum(AI_TIERS).optional(),
  }).strict().optional(),
}).strict();
const validation = z.object({ min: z.number().optional(), max: z.number().optional(), pattern: z.string().max(500).optional(), maxLength: z.number().int().positive().optional() }).strict();

/** A column's or board's description (null clears it). */
const fieldDescription = z.string().trim().max(500).nullable();
const boardDescription = z.string().trim().max(2000).nullable();

/** A board's face (lib/ui/board-look.ts). */
const boardLook = z.object({ colour: z.enum(BOARD_COLOURS).nullable().optional(), icon: z.enum(BOARD_ICONS).nullable().optional() }).strict();
/** lib/core/schedule/settings.ts. */
const boardSchedule = z.object({
  auto: z.boolean().optional(), start: key.optional(), end: key.nullable().optional(), dependency: key.optional(),
  calendar: entityKey.optional(), pin: key.optional(),
}).strict();
const nounLabel = z.string().trim().min(1).max(200);
const settingsPatch = {
  /** The plural noun ("Properties"); null: the name and "s". */
  plural: nounLabel.nullable().optional(),
  /** The Title and ID columns' names; null: "Title", "ID". */
  labels: z.object({ title: nounLabel.nullable().optional(), number: z.string().trim().min(1).max(60).nullable().optional() }).strict().optional(),
  roles: z.object({
    /** The main status field. */
    status: key.nullable().optional(),
    /** The deadline: a date field, and the status whose done or cancelled stages meet it. */
    deadline: z.object({ field: key.nullable().optional(), status: key.nullable().optional() }).strict().optional(),
    myWorkPeople: z.array(key).max(50).nullable().optional(),
  }).strict().optional(),
};
/** The stored form: no nulls, every property optional. */
export const TypeSettingsSchema = z.object({
  plural: nounLabel.optional(),
  labels: z.object({ title: nounLabel.optional(), number: z.string().trim().min(1).max(60).optional() }).strict().optional(),
  roles: z.object({
    status: key.optional(),
    deadline: z.object({ field: key.optional(), status: key.optional() }).strict().optional(),
    myWorkPeople: z.array(key).max(50).optional(),
  }).strict().optional(),
}).strict();

/**
 * Shape only: whether each key names a field of the board, and nothing twice, is checked when the op runs.
 * An absent part keeps the card's default.
 */
const cardItem = z.string().max(64).refine((k) => KEY_RE.test(k) || isCardBlock(k), "invalid_key");
const cardLayout = z.object({
  header: z.array(cardItem).max(CARD_HEADER_MAX).optional(),
  sections: z.array(z.object({ name: z.string().trim().min(1).max(CARD_SECTION_NAME_MAX).nullable(), items: z.array(cardItem).max(500) }).strict())
    .min(1).max(CARD_SECTIONS_MAX).optional(),
  hidden: z.array(cardItem).max(500).optional(),
  tabs: z.array(z.enum(CARD_TABS)).min(1).max(CARD_TABS.length).refine((t) => new Set(t).size === t.length, "A tab is listed twice.").optional(),
}).strict();

const nonEmpty = <T extends z.ZodRawShape>(shape: T) =>
  z.object(shape).strict().refine((o) => Object.values(o).some((v) => v !== undefined), "set changes nothing");

/** One line of words a client reads (a name, a label): trimmed, no control characters. */
// eslint-disable-next-line no-control-regex
const clientLine = (max: number) => z.string().trim().min(1).max(max).refine((s) => !/[\u0000-\u001f\u007f]/.test(s), "one line, no control characters");
/**
 * Named by key; ids are stored (lib/portal/config.ts). Every part present replaces that part whole, null
 * resets it, and a part left out stays. Fields named must be shown to clients.
 */
export const portalLayoutPatch = z.object({
  /** The board's name in the portal; null: the board's own. */
  name: clientLine(120).nullable().optional(),
  /** Fields' names in the portal, by field key (every label: a field left out shows its own name); null: none. */
  labels: z.record(key, clientLine(80)).nullable().optional(),
  /** The list's columns, in order; null: the default (the status first, then up to five). */
  list: z.array(key).max(50).nullable().optional(),
  /** The fields a card shows (phone list and board view), in order; null: the default. */
  cards: z.array(key).max(20).nullable().optional(),
  /** The fields a record of this board shows where it appears as a link; null: the first three with a value. */
  linked: z.array(key).max(20).nullable().optional(),
  /** The record page's fields that come first, in order (the rest follow in board order); null: board order. */
  details: z.array(key).max(200).nullable().optional(),
  /** The main status field (the record's chip, the stage filter, the stage mix); null: the first one shown. */
  status: key.nullable().optional(),
  /** The status the board view lays out by, or "off" for no board view; null: the main status. */
  kanban: z.union([key, z.literal("off")]).nullable().optional(),
  /** The record page's sections, in order (each once); null: details, links, conversation. */
  sections: z.array(z.enum(PORTAL_SECTIONS)).length(PORTAL_SECTIONS.length).refine((s) => new Set(s).size === s.length, "each section once").nullable().optional(),
  /** A word left out is the default; null: the defaults. */
  words: z.object(Object.fromEntries(PORTAL_WORD_KEYS.map((k) => [k, clientLine(40).optional()])) as Record<PortalWordKey, z.ZodOptional<ReturnType<typeof clientLine>>>).strict().nullable().optional(),
}).strict();

/** Kanban lays out by a status field. */
const viewDefinition = z.object({
  filter: json.nullable().optional(),
  sort: z.array(json).max(10).optional(),
  groupBy: json.nullable().optional(),
  columns: z.array(key).max(200).optional(),
  // Validated against the type in lib/core/views/commands.ts.
  kanban: z.object({ statusField: key, coverField: key.optional(), fit: z.enum(["crop", "fit"]).optional(), hidden: z.array(key).max(200).optional() }).strict().optional(),
  gallery: z.object({ coverField: key.nullable().optional(), size: z.enum(["s", "m", "l"]).optional(), fit: z.enum(["crop", "fit"]).optional() }).strict().optional(),
  workload: z.object({ personField: key, dateField: key, effortField: key }).strict().optional(),
  dispatch: z.object({ rowField: key, startField: key, durationField: key.optional() }).strict().optional(),
  // Shapes only; lib/core/views/commands.ts validates them against the type.
  calendar: z.object({ startField: key, endField: key.nullable().optional(), mode: z.enum(["month", "week", "list"]).optional() }).strict().optional(),
  timeline: z.object({
    startField: key, endField: key.nullable().optional(), dependencyField: key.nullable().optional(),
    groupBy: key.nullable().optional(), zoom: z.enum(["day", "week", "month"]).optional(),
    /** Which bars are milestones (diamonds): a tick box's key, or "@same_day" for a record that starts and ends on one day. */
    milestone: z.union([key, z.literal("@same_day")]).optional(),
  }).strict().optional(),
  chart: z.object({ type: z.enum(["bar", "line", "pie"]), measure: z.object({ agg: z.enum(["count", "sum", "avg", "min", "max"]), field: key.optional() }).strict().optional() }).strict().optional(),
  widths: z.record(key, z.number().int().min(60).max(800)).optional(),
  summaries: z.record(key, z.enum(["none", "sum", "avg", "min", "max", "count", "distribution", "span"])).optional(),
  colouring: z.array(z.object({ when: json, colour, name: z.string().max(60).optional(), target: z.union([key, z.literal("title")]).optional() }).strict()).max(10).optional(),
  form: z.object({
    fields: z.array(key).max(40), heading: z.string().max(200).optional(), intro: z.string().max(2000).optional(),
    titleLabel: z.string().max(200).optional(), submitLabel: z.string().max(60).optional(), thanks: z.string().max(500).optional(),
    // Each question's own wording and help, by field key.
    labels: z.record(key, z.string().max(200)).optional(), help: z.record(z.union([key, z.literal("title")]), z.string().max(500)).optional(),
    conditions: z.record(key, z.union([
      z.object({ field: key, op: z.enum(["is", "is_not"]), values: z.array(z.string().min(1).max(64)).min(1).max(50) }).strict(),
      z.object({ field: key, op: z.enum(["answered", "unanswered"]) }).strict(),
    ])).optional(),
    required: z.array(key).max(40).optional(), prefill: z.boolean().optional(), hidden: z.array(key).max(40).optional(),
    redirect: z.string().max(2000).optional(), closesAt: z.string().max(40).optional(),
    maxResponses: z.number().int().min(1).max(1_000_000).optional(), closedMessage: z.string().max(500).optional(),
  }).strict().optional(),
  colourBy: key.nullable().optional(),
  subColumns: z.array(key).max(30).optional(),
}).strict();
const viewKind = z.enum(VIEW_KINDS as unknown as [ViewKind, ...ViewKind[]]);

const docBody = z.string().min(1).max(204_800);
const docCss = z.string().max(65_536);
const docPage = z.record(z.string(), json);
const emailSubject = z.string().min(1).max(500);
const emailBody = z.string().min(1).max(20_000);
const widget = z.object({
  kind: z.enum(["number", "chart", "progress", "table", "timeline", "workload"]), title: name,
  /** As the dashboard editor saves it, with `source.boards` (keys) for `source.boardIds`. */
  definition: z.record(z.string(), json),
}).strict();
/**
 * `admins` and `members` are the two staff roles (a member who isn't an admin), `bundle:<key>` a role
 * bundle's members. `appliesTo` omitted or "everyone": every member, guest and agent.
 */
// A bundle a template owns is `bundle:tpl.<namespace>.<key>`.
const subjectRef = z.string().regex(/^(admins|members|guests|agents|bundle:(tpl\.[a-z][a-z0-9_]{0,30}\.)?[a-z][a-z0-9_]{0,62})$/, "subject");
const appliesTo = z.union([z.literal("everyone"), z.array(subjectRef).min(1).max(50)]);
const exceptFor = z.array(subjectRef).max(50);
/** `write` is shorthand for every write action. */
const ruleAction = z.enum(["read", "write", "create", "update", "stage", "link", "comment", "archive", "restore", "move_board"]);
const fieldAccess = z.enum(["hidden", "read_only"]);
/**
 * Member-level only. Listing capabilities NARROWS the member role to them; leaving the list out (or null)
 * narrows nothing.
 */
const bundleCapability = z.enum(["records.read", "records.write", "records.archive", "config.propose", "boards.create", "export"]);
const ruleDescription = z.string().trim().max(500);

export const ConfigOpSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("create_object_type"), key: entityKey, name, numberPrefix: z.string().regex(/^[A-Z][A-Z0-9]{0,7}$/), allowedParents: z.array(entityKey).max(20).optional() }).strict(),
  z.object({ op: z.literal("update_object_type"), key: entityKey, set: nonEmpty({ name: name.optional(), allowedParents: z.array(entityKey).max(20).optional(), ...settingsPatch }) }).strict(),
  z.object({ op: z.literal("archive_object_type"), key: entityKey }).strict(),
  z.object({ op: z.literal("restore_object_type"), key: entityKey }).strict(),
  z.object({
    op: z.literal("create_field"), objectType: entityKey, key, name, type: fieldTypeKey,
    options: fieldOptions.optional(), required: z.boolean().optional(), unique: z.boolean().optional(),
    default: json.optional(), validation: validation.optional(), locked: z.boolean().optional(), position: pgInt.optional(),
    description: fieldDescription.optional(),
  }).strict(),
  z.object({
    op: z.literal("update_field"), objectType: entityKey, key,
    set: nonEmpty({
      name: name.optional(), description: fieldDescription.optional(), required: z.boolean().optional(), locked: z.boolean().optional(),
      validation: validation.nullable().optional(), default: json.optional(), position: pgInt.optional(),
      currency: z.string().nullable().optional(), unit: unit.nullable().optional(), clock: clock.optional(), watch: watch.optional(),
      /** The FULL choice list: matched by id, else by label; a choice left out is archived. */
      choices: z.array(choice).max(500).optional(),
      participant: z.boolean().optional(),
      /** Whether naming someone tells them. */
      notifyOnAssign: z.boolean().optional(),
      /** A formula field's new expression (same result type). */
      formula: z.string().min(1).max(2000).optional(),
      /** An AI column's instruction, inputs (keys, "title" too) or tier. Its task and value type stay. */
      ai: z.object({
        instruction: z.string().trim().min(1).max(2000).optional(),
        inputs: z.array(z.string().min(1).max(64)).min(1).max(20).optional(),
        tier: z.enum(AI_TIERS).optional(),
      }).strict().optional(),
    }),
  }).strict(),
  z.object({ op: z.literal("archive_field"), objectType: entityKey, key }).strict(),
  z.object({ op: z.literal("restore_field"), objectType: entityKey, key }).strict(),
  z.object({
    op: z.literal("convert_field"), objectType: entityKey, key, toType: fieldTypeKey, options: fieldOptions.optional(),
    /** Rollback only: restore values from the conversion being undone, where no one has edited them since. */
    restoreValues: z.boolean().optional(),
    /**
     * Widgets that can't survive the conversion refuse it (`dependent_widget`) unless this is true: they are
     * then marked stale until their owners re-save them.
     */
    acknowledgeWidgets: z.boolean().optional(),
  }).strict(),
  z.object({ op: z.literal("create_stage"), objectType: entityKey, field: key, key, label: name, colour: colour.optional(), category, position: pgInt.optional(), entryRule: json.optional() }).strict(),
  z.object({
    op: z.literal("update_stage"), objectType: entityKey, field: key, key,
    set: nonEmpty({ label: name.optional(), colour: colour.optional(), category: category.optional(), position: pgInt.optional(), entryRule: json.optional() }),
  }).strict(),
  z.object({ op: z.literal("archive_stage"), objectType: entityKey, field: key, key }).strict(),
  z.object({ op: z.literal("restore_stage"), objectType: entityKey, field: key, key }).strict(),
  z.object({ op: z.literal("create_board"), key: entityKey, name, objectType: entityKey, visibility, editPreset: preset, owner: principalRef.optional() }).strict(),
  z.object({
    op: z.literal("update_board"), key: entityKey,
    set: nonEmpty({
      name: name.optional(), description: boardDescription.optional(), visibility: visibility.optional(), editPreset: preset.optional(),
      /** The whole look; a part left out (or null) is derived. */
      look: boardLook.nullable().optional(),
      /** The rail folder it stands in, by key; null takes it out of any folder. */
      folder: key.nullable().optional(),
      /** Its place in the rail (in its folder, or among the boards outside any); null puts it back in alphabetical order. */
      position: pgInt.nullable().optional(),
      /** The item card's layout, whole (null puts the card back to its default). */
      card: cardLayout.nullable().optional(),
      /** The board's scheduling settings, whole (null: as by default, nothing moves on its own). */
      schedule: boardSchedule.nullable().optional(),
    }),
  }).strict(),
  z.object({ op: z.literal("archive_board"), key: entityKey }).strict(),
  z.object({ op: z.literal("restore_board"), key: entityKey }).strict(),
  z.object({ op: z.literal("set_board_member"), board: entityKey, principal: principalRef, preset }).strict(),
  z.object({ op: z.literal("remove_board_member"), board: entityKey, principal: principalRef }).strict(),
  z.object({ op: z.literal("create_view"), board: entityKey, key, name, kind: viewKind, definition: viewDefinition, position: pgInt.optional() }).strict(),
  z.object({ op: z.literal("update_view"), board: entityKey, key, set: nonEmpty({ name: name.optional(), kind: viewKind.optional(), definition: viewDefinition.optional(), position: pgInt.optional() }) }).strict(),
  z.object({ op: z.literal("archive_view"), board: entityKey, key }).strict(),
  z.object({ op: z.literal("restore_view"), board: entityKey, key }).strict(),
  // Working hours are the default calendar's (update_calendar with isDefault), not a property here.
  z.object({
    op: z.literal("update_workspace"),
    set: nonEmpty({
      name: name.optional(),
      /** An IANA timezone ("Europe/London"): what "today", due dates and every schedule are read in. */
      timezone: z.string().min(1).max(64).optional(),
      /** The day a week starts on, everywhere. */
      weekStart: z.enum(WEEKDAYS).optional(),
      /** An ISO 4217 code: what a new money column, or a template's, is counted in. Existing columns keep theirs. */
      currency: z.string().regex(/^[A-Z]{3}$/, "currency").optional(),
      /** How many days a new public link works unless its maker picks a date. */
      linkExpiryDays: z.number().int().min(1).max(366).optional(),
    }),
  }).strict(),
  // A board joins one with update_board set.folder.
  z.object({ op: z.literal("create_folder"), key, name, position: pgInt.optional() }).strict(),
  z.object({ op: z.literal("update_folder"), key, set: nonEmpty({ name: name.optional(), position: pgInt.optional() }) }).strict(),
  /** Its boards stand outside any folder while it is archived, and go back in when it is restored. */
  z.object({ op: z.literal("archive_folder"), key }).strict(),
  z.object({ op: z.literal("restore_folder"), key }).strict(),
  z.object({
    op: z.literal("create_automation"), key: entityKey, name, objectType: entityKey,
    /** Boards it acts on (each of objectType); omitted: every non-private board of the type. */
    boards: z.array(entityKey).min(1).max(50).optional(),
    /** What its service principal may do on those boards (default edit_content). */
    preset: preset.optional(),
    definition: json,
  }).strict(),
  z.object({
    op: z.literal("update_automation"), key: entityKey,
    set: nonEmpty({ name: name.optional(), definition: json.optional(), boards: z.array(entityKey).min(1).max(50).optional(), preset: preset.optional() }),
  }).strict(),
  z.object({ op: z.literal("archive_automation"), key: entityKey }).strict(),
  z.object({ op: z.literal("restore_automation"), key: entityKey }).strict(),
  /** Cancels an automation's running and waiting runs (all, or those on `versions`), e.g. so a field they use can be archived. */
  z.object({ op: z.literal("cancel_automation_runs"), automation: entityKey, versions: z.array(z.number().int().min(1)).max(100).optional() }).strict(),
  z.object({ op: z.literal("create_approval_policy"), key: entityKey, name, objectType: entityKey, definition: json }).strict(),
  z.object({ op: z.literal("update_approval_policy"), key: entityKey, set: nonEmpty({ name: name.optional(), definition: json.optional() }) }).strict(),
  z.object({ op: z.literal("archive_approval_policy"), key: entityKey }).strict(),
  z.object({ op: z.literal("restore_approval_policy"), key: entityKey }).strict(),
  z.object({ op: z.literal("create_calendar"), key: entityKey, name, isDefault: z.boolean().optional(), definition: json }).strict(),
  z.object({ op: z.literal("update_calendar"), key: entityKey, set: nonEmpty({ name: name.optional(), isDefault: z.boolean().optional(), definition: json.optional() }) }).strict(),
  z.object({ op: z.literal("archive_calendar"), key: entityKey }).strict(),
  z.object({ op: z.literal("restore_calendar"), key: entityKey }).strict(),
  z.object({ op: z.literal("create_sla_policy"), key: entityKey, name, objectType: entityKey, rank: z.number().int().min(0).max(10_000).optional(), definition: json }).strict(),
  z.object({ op: z.literal("update_sla_policy"), key: entityKey, set: nonEmpty({ name: name.optional(), rank: z.number().int().min(0).max(10_000).optional(), definition: json.optional() }) }).strict(),
  z.object({ op: z.literal("archive_sla_policy"), key: entityKey }).strict(),
  z.object({ op: z.literal("restore_sla_policy"), key: entityKey }).strict(),
  z.object({ op: z.literal("create_recurrence_rule"), key: entityKey, definition: json }).strict(),
  /** Stops the rule firing (nothing it already generated changes). */
  z.object({ op: z.literal("archive_recurrence_rule"), key: entityKey }).strict(),
  /** Starts it again from now: occurrences that fell due while archived are skipped. */
  z.object({ op: z.literal("restore_recurrence_rule"), key: entityKey }).strict(),
  // No machine channel may propose or apply these (classify.ts, MACHINE_FORBIDDEN_OPS).
  z.object({
    op: z.literal("set_board_portal"), board: entityKey,
    set: nonEmpty({
      enabled: z.boolean().optional(),
      /** The record exposure predicate: an access Condition on account-invariant inputs; null exposes no record. */
      exposure: json.optional(),
      /** The exposed fields, by key: the full list. */
      fields: z.array(key).max(200).optional(),
      /** The client actions the board allows: the full list. */
      actions: z.array(z.enum(CLIENT_ACTIONS)).max(CLIENT_ACTIONS.length).optional(),
      /** The form view (by key, on this board) clients raise requests through; null unbinds it. */
      requestForm: key.nullable().optional(),
      /** Each part given replaces that part; null resets it, and `layout: null` all of it. */
      layout: portalLayoutPatch.nullable().optional(),
    }),
  }).strict(),
  /** A reference board: its records have no account, and a client reaches one only through a link. */
  z.object({ op: z.literal("set_board_reference"), board: entityKey, reference: z.boolean() }).strict(),
  /**
   * The one client a board is for, by the account's key; null: none. `openToAll` is needed to take the
   * client off a board that takes client requests: every client then sees it. `giveUnassigned` gives the
   * client to the board's records that have none, hidden from it. `keepShown` puts an earlier state back (a
   * rollback): what its clients saw then, they see again.
   */
  z.object({ op: z.literal("set_board_client"), board: entityKey, client: key.nullable(), openToAll: z.boolean().optional(), giveUnassigned: z.boolean().optional(), keepShown: z.boolean().optional() }).strict(),
  z.object({ op: z.literal("create_client_account"), key, name }).strict(),
  z.object({ op: z.literal("update_client_account"), key, set: nonEmpty({ name: name.optional() }) }).strict(),
  z.object({ op: z.literal("archive_client_account"), key }).strict(),
  z.object({ op: z.literal("restore_client_account"), key }).strict(),
  // A template's body, stylesheet and page settings are checked when the op runs.
  z.object({ op: z.literal("create_document_template"), key: entityKey, name, objectType: entityKey, body: docBody, css: docCss.optional(), page: docPage.optional() }).strict(),
  z.object({ op: z.literal("update_document_template"), key: entityKey, set: nonEmpty({ name: name.optional(), body: docBody.optional(), css: docCss.optional(), page: docPage.optional() }) }).strict(),
  z.object({ op: z.literal("archive_document_template"), key: entityKey }).strict(),
  z.object({ op: z.literal("restore_document_template"), key: entityKey }).strict(),
  z.object({ op: z.literal("create_email_template"), key: entityKey, name, subject: emailSubject, body: emailBody }).strict(),
  z.object({ op: z.literal("update_email_template"), key: entityKey, set: nonEmpty({ name: name.optional(), subject: emailSubject.optional(), body: emailBody.optional() }) }).strict(),
  z.object({ op: z.literal("archive_email_template"), key: entityKey }).strict(),
  z.object({ op: z.literal("restore_email_template"), key: entityKey }).strict(),
  /** `owner` (a member) edits it, default the approving person. Widgets name boards by key. */
  z.object({ op: z.literal("create_dashboard"), key: entityKey, name, owner: principalRef.optional(), widgets: z.array(widget).max(30) }).strict(),
  /** `widgets` is the full list, in order. */
  z.object({ op: z.literal("update_dashboard"), key: entityKey, set: nonEmpty({ name: name.optional(), widgets: z.array(widget).max(30).optional() }) }).strict(),
  z.object({ op: z.literal("archive_dashboard"), key: entityKey }).strict(),
  z.object({ op: z.literal("restore_dashboard"), key: entityKey }).strict(),
  // A bundle's members and capabilities are role grants, which no machine channel may propose or apply.
  z.object({
    op: z.literal("create_record_rule"), key: entityKey, objectType: entityKey,
    /** One board of the type; omitted: every board of it. */
    board: entityKey.optional(),
    actions: z.array(ruleAction).min(1).max(10),
    /** An access predicate: the record's own non-computed fields, its board, `me`, `my_teams`, `today`, `now`. */
    condition: json,
    appliesTo: appliesTo.optional(), except: exceptFor.optional(), description: ruleDescription.optional(),
  }).strict(),
  z.object({
    op: z.literal("create_field_rule"), key: entityKey, objectType: entityKey, field: key, access: fieldAccess,
    appliesTo: appliesTo.optional(), except: exceptFor.optional(), description: ruleDescription.optional(),
  }).strict(),
  z.object({
    op: z.literal("update_access_rule"), key: entityKey,
    set: nonEmpty({
      board: entityKey.nullable().optional(), actions: z.array(ruleAction).min(1).max(10).optional(), condition: json.optional(),
      access: fieldAccess.optional(), appliesTo: appliesTo.optional(), except: exceptFor.optional(), description: ruleDescription.nullable().optional(),
    }),
  }).strict(),
  z.object({ op: z.literal("archive_access_rule"), key: entityKey }).strict(),
  z.object({ op: z.literal("restore_access_rule"), key: entityKey }).strict(),
  z.object({
    op: z.literal("create_role_bundle"), key: entityKey, name,
    capabilities: z.array(bundleCapability).max(6).nullable().optional(),
    /** Members of the organisation, by email (the full list). */
    members: z.array(principalRef).max(2000).optional(),
  }).strict(),
  z.object({
    op: z.literal("update_role_bundle"), key: entityKey,
    set: nonEmpty({ name: name.optional(), capabilities: z.array(bundleCapability).max(6).nullable().optional(), members: z.array(principalRef).max(2000).optional() }),
  }).strict(),
  z.object({ op: z.literal("archive_role_bundle"), key: entityKey }).strict(),
  z.object({ op: z.literal("restore_role_bundle"), key: entityKey }).strict(),
]);

export type ConfigOp = z.infer<typeof ConfigOpSchema>;
/** lib/config/sections/core.ts describes these the same way. */
export { cardLayout as CardLayoutSchema, fieldOptions as FieldOptionsSchema, validation as FieldValidationSchema, viewDefinition as ViewDefinitionSchema, viewKind as ViewKindSchema, preset as PresetSchema, visibility as VisibilitySchema };
export type OpName = ConfigOp["op"];
export type OpOf<N extends OpName> = Extract<ConfigOp, { op: N }>;
export type FieldOptionsInput = z.infer<typeof fieldOptions>;

export const PORTAL_SETTING_OPS = ["set_board_portal", "set_board_reference", "set_board_client"] as const satisfies readonly OpName[];
export const CLIENT_ACCOUNT_OPS = ["create_client_account", "update_client_account", "archive_client_account", "restore_client_account"] as const satisfies readonly OpName[];
export const ACCESS_RULE_OPS = ["create_record_rule", "create_field_rule", "update_access_rule", "archive_access_rule", "restore_access_rule"] as const satisfies readonly OpName[];
export const ROLE_BUNDLE_OPS = ["create_role_bundle", "update_role_bundle", "archive_role_bundle", "restore_role_bundle"] as const satisfies readonly OpName[];

export interface Issue {
  path: Array<string | number>; code: string; message: string;
  /** Operations that would resolve the issue. */
  fix?: unknown[];
}

export const ChangeSetSchema = z.object({
  baseRevision: z.number().int().min(0).optional(),
  summary: z.string().max(2000).optional(),
  operations: z.array(z.unknown()).min(1),
}).strict();

export interface ChangeSet { baseRevision?: number; summary?: string; operations: ConfigOp[] }

/** The path to the first key or string in `v` that Postgres can't store, or null. */
function unstorablePath(v: unknown, path: Array<string | number> = []): Array<string | number> | null {
  if (typeof v === "string") return isStorableText(v) ? null : path;
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) { const p = unstorablePath(v[i], [...path, i]); if (p) return p; }
    return null;
  }
  if (v && typeof v === "object") {
    for (const [k, x] of Object.entries(v)) {
      if (!isStorableText(k)) return [...path, k];
      const p = unstorablePath(x, [...path, k]);
      if (p) return p;
    }
  }
  return null;
}

/** Parses a change set; refusals are `validation` with machine-readable issues. */
export function parseChangeSet(input: unknown): ChangeSet {
  const outer = ChangeSetSchema.safeParse(input);
  if (!outer.success) throw validationError(outer.error.issues.map((i) => ({ path: i.path, code: "schema", message: i.message })));
  if (outer.data.operations.length > MAX_OPERATIONS) {
    throw new DomainError("validation", `A change set holds at most ${MAX_OPERATIONS} operations.`, { issues: [{ path: ["operations"], code: "caps_exceeded", message: `At most ${MAX_OPERATIONS} operations.` }] });
  }
  const issues: Issue[] = [];
  const operations: ConfigOp[] = [];
  outer.data.operations.forEach((raw, i) => {
    // A name or value Postgres can't store (NUL, a lone surrogate) is a refusal here, for every op at once,
    // not a 500 in the preview.
    if (!nestingWithin(raw, MAX_JSON_NESTING)) { issues.push({ path: ["operations", i], code: "schema", message: "This operation is nested too deeply." }); return; }
    const unstorable = unstorablePath(raw);
    if (unstorable) { issues.push({ path: ["operations", i, ...unstorable], code: "schema", message: "This contains a character that can't be stored." }); return; }
    const r = ConfigOpSchema.safeParse(raw);
    if (r.success) operations.push(r.data);
    else for (const x of r.error.issues) {
      issues.push({ path: ["operations", i, ...x.path], code: x.message === "invalid_key" ? "invalid_key" : "schema", message: x.message === "invalid_key" ? "A key starts with a letter and uses a–z, 0–9 and _." : x.message });
    }
  });
  if (issues.length) throw validationError(issues);
  return { baseRevision: outer.data.baseRevision, summary: outer.data.summary, operations };
}

export function validationError(issues: Issue[], message?: string): DomainError {
  return new DomainError("validation", message ?? issues[0]?.message ?? "That change set isn't valid.", { issues });
}
