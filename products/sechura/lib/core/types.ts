import type { Condition } from "./query/ast";
import type { FormulaNode } from "./computed/formula";
import type { Role, Visibility } from "@codefox/shared/access/index.ts";
import type { AiColumnOptions } from "@/lib/ai/contract";
import type { TypeSettings } from "./roles";

/** From `@codefox/shared/access`, never re-declared here. */
export type { Role, Visibility };

export type Id = string; // UUIDv7 text

/** A public link reader exists only for a request. The other kinds have a principal row. */
export type PrincipalKind = "member" | "guest" | "client" | "agent" | "automation" | "public";
/**
 * `automation`: a published automation's service principal acting on a run. The System principal stays
 * `internal`. `scim`: the directory's token, acting as System with `directory.sync` and nothing else.
 * `portal`: a client's own write, after authorizeClientAction.
 */
export type Channel = "ui" | "api_key" | "oauth" | "suite" | "agent" | "internal" | "automation" | "public" | "scim" | "portal";
export type EditPreset = "edit_all" | "edit_content" | "edit_assigned" | "view_comment";
export type StageCategory = "open" | "waiting" | "done" | "cancelled";
export type EventCause = "command" | "automation" | "import" | "conversion" | "template" | "derived";

export type FieldTypeKey =
  | "text" | "long_text" | "email" | "phone" | "url"
  | "number" | "currency" | "percent" | "duration" | "rating"
  | "status" | "select" | "multi_select" | "tags" | "checkbox"
  | "date" | "datetime" | "date_range"
  | "person" | "people" | "team"
  | "link" | "dependency"
  | "file" | "signature" | "location"
  | "button" | "time_tracking"
  | "formula" | "lookup" | "rollup"
  // An AI column (computed).
  | "ai"
  // A time zone field is shown as its local time; "changed by" is written by the server, never set.
  | "time" | "country" | "colour" | "vote" | "world_clock" | "changed_by";

/** Integer minor units in `options.currency`. */
/** "label" (a choice id of `options.choices`) and "person" (a principal id): AI columns only. */
export type ComputedResult = "number" | "currency" | "text" | "date" | "datetime" | "checkbox" | "label" | "person";
/** "progress": the share, 0 to 100, of the sources whose status (`sourceField`) is in a done stage. */
export type RollupAgg = "count" | "sum" | "avg" | "min" | "max" | "progress";
/** A number's unit, drawn before or after it (never part of the value). */
export interface NumberUnit { text: string; at: "prefix" | "suffix" }

export interface Choice { id: Id; label: string; colour: string; archived?: boolean }

export interface FieldOptions {
  choices?: Choice[];             // select, multi_select, tags
  /**
   * ISO 4217: currency, and a computed field with resultType "currency". With resultType "number" it is a
   * display choice: the value stays a plain number in major units.
   */
  currency?: string;
  decimals?: number;              // number, percent
  /** Drawn with the value, never stored in it. */
  unit?: NumberUnit;
  /** Absent: "24h". */
  clock?: "12h" | "24h";
  /** Changed_by: the field ids (and "title") whose changes it records. */
  watch?: Array<Id | "title">;
  max?: number;                   // rating
  targetObjectTypeId?: Id;        // link, dependency
  /** A forward link can instead restrict its targets to selected boards of one or more types. */
  targetBoardIds?: Id[];
  /** A lookup or rollup through selected boards always specifies the source record type. */
  sourceType?: Id;
  many?: boolean;                 // link (default true)
  inverseOf?: Id;                 // link: backlink of that field (no rows of its own)
  sameAccount?: boolean;          // link: both ends share a client account (the link command enforces it)
  participant?: boolean;          // person, people: holders are participants
  /**
   * person, people: naming someone tells them. Absent: as `participant` (lib/core/roles.ts
   * notifiesOnAssign).
   */
  notifyOnAssign?: boolean;
  // Computed fields. Resolved to ids when the field is added; immutable after.
  formula?: string;               // formula: the source text, fields as {key}
  expr?: FormulaNode;             // formula: the parsed expression, fields by id
  resultType?: ComputedResult;    // formula, lookup, rollup, ai: derived at add time
  via?: Id | "children" | "self"; // lookup/rollup: a link field of this type (forward or backlink), sub-records, or itself
  childType?: Id;                 // rollup via children: the sub-record type
  sourceField?: Id | "title" | "$time" | null; // lookup/rollup: the field read on each source (null: count)
  agg?: RollupAgg;                // Rollup
  /** An AI column's definition (lib/ai/contract.ts). */
  ai?: AiColumnOptions;
  /** Source types this field's STORED values may still hold from an earlier definition (computed/graph.ts). */
  priorSourceTypes?: Id[];
}
export interface FieldValidation { min?: number; max?: number; pattern?: string; maxLength?: number }

export interface FieldDef {
  id: Id; objectTypeId: Id; key: string; name: string; type: FieldTypeKey;
  options: FieldOptions; required: boolean; isUnique: boolean;
  defaultValue: unknown; validation: FieldValidation | null; locked: boolean;
  position: number;
  /** The real column on the type's table (single-valued stored types only). */
  columnName: string | null;
  conversionId: Id | null; archivedAt: Date | null;
  /** What the column is for, shown as its header's tooltip. */
  description?: string | null;
  /** Presentation only: set by `visibleDefs` when a field rule makes the field read-only for the reader. */
  readOnly?: boolean;
}

export interface StageDef {
  id: Id; fieldId: Id; key: string; label: string; colour: string;
  position: number; category: StageCategory; entryRule: Condition | null; archivedAt: Date | null;
}

export interface ObjectTypeDef {
  id: Id; workspaceId: Id; key: string; name: string; numberPrefix: string;
  allowedParentTypeIds: Id[];
  /** The type's own record table, `rec_<hex>`. */
  tableName: string;
  schemaGeneration: number; archivedAt: Date | null;
  /** Live fields (dropped ones excluded), active + archived, by position. */
  fields: FieldDef[];
  /** Stages per status field id, by position. */
  stages: Map<Id, StageDef[]>;
  /** Absent or `{}`: the defaults. */
  settings?: TypeSettings;
}

export interface BoardRow {
  id: Id; workspaceId: Id; objectTypeId: Id; key: string; name: string; ownerId: Id;
  visibility: Visibility; editPreset: EditPreset; isReference: boolean; archivedAt: Date | null;
  /** Its chosen colour and icon (null: derived, lib/ui/board-look.ts), its rail folder and place. */
  look?: { colour?: string; icon?: string } | null;
  folderId?: Id | null;
  railPosition?: number | null;
  /** The one client account the board is for; null or absent: none. */
  clientAccountId?: Id | null;
}

export interface PrincipalRow {
  id: Id; workspaceId: Id; kind: PrincipalKind; role: Role | null;
  email: string | null; name: string; capabilities: string[]; deactivatedAt: Date | null;
  /** A member's capabilities as their role bundles narrow them; null or absent: not narrowed. */
  bundleCapabilities?: string[] | null;
}

/** A record as commands and reads see it. `values` is keyed by field KEY, in API form. */
export interface RecordRow {
  id: Id; workspaceId: Id; boardId: Id; objectTypeId: Id; parentId: Id | null; depth: number;
  number: number; displayId: string; title: string; clientAccountId: Id | null;
  values: Record<string, unknown>; version: number; archivedAt: Date | null;
  /** Kept from its client until someone shows it. Absent on a row built by hand. */
  clientHidden?: boolean;
  createdBy: Id; createdAt: Date; updatedBy: Id; updatedAt: Date;
  /** Its place in its board's manual order; absent on a row built by hand. */
  rank?: string;
  /** By field KEY, only where the reader may see the value itself. Absent: none. */
  ai?: Record<string, AiCellState>;
}

/**
 * No plain value right now (still computing, or an error with its reason), or a good value made with an
 * older set-up than the column's now.
 */
export type AiCellState = { state: "pending" } | { state: "error"; code: string; message: string } | { state: "stale" };
