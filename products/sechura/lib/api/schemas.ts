import { z } from "zod/v4";
import { MAX_JSON_NESTING, nestingWithin } from "@/lib/core/nesting";

/**
 * The MCP tools' inputSchema is generated from these, so REST and MCP cannot drift. Values cross by field
 * KEY; a status value is its stage key; a record is referenced by id or display id (`JOB-12`).
 */
const ATTRS = ["title", "number", "board", "created_at", "updated_at", "created_by", "updated_by", "parent", "archived", "client_account"] as const;

export const RecordRef = z.string().min(1).max(100).describe("The record: its id, or its display id such as JOB-12.");
/** A key; a board's or a type's may be a template install's `tpl.<namespace>.<key>`, up to 99 characters. */
const Key = z.string().min(1).max(100);
const Version = z.number().int().min(1).describe("Optional compare-and-set: fail with version_conflict if the record's version moved.");

const Operand = z.object({
  field: Key.optional().describe("A field key."),
  attr: z.enum(ATTRS).optional().describe("A record attribute."),
}).strict().refine((o) => (o.field === undefined) !== (o.attr === undefined), { message: "Give exactly one of `field` or `attr`." });

export const Where = z.record(z.string(), z.unknown()).describe(
  "A condition over field keys (PRD §6.8). Leaves: {op, left: {field|attr}, right}; op is eq, neq, gt, gte, lt, lte, " +
  "in, not_in, contains, not_contains, contains_any, contains_all, is_empty, is_not_empty. Combine with {all: [...]}, " +
  "{any: [...]}, {not: {...}}. Across a link field: {linked: {field, quantifier: 'any'|'all', where}} or " +
  "{linked: {field, count: {op, value}}}. Right-hand values may be {binding: 'me'|'my_teams'|'today'|'now'}. " +
  "Status values are stage keys; choice values are labels or ids.");

const SortItem = z.object({
  field: Key.optional(),
  attr: z.enum(ATTRS).optional(),
  dir: z.enum(["asc", "desc"]).optional(),
}).strict().refine((o) => (o.field === undefined) !== (o.attr === undefined), { message: "Give exactly one of `field` or `attr`." });

export const FindInput = z.object({
  board: Key.optional().describe("Board key. Give a board, an object_type, or both."),
  object_type: Key.optional().describe("Object type key: lists across every board of that type you can see."),
  search: z.string().max(200).optional().describe("Free-text search over the title and text fields."),
  where: Where.optional(),
  sort: z.array(SortItem).max(5).optional().describe("Sort keys, e.g. [{field: 'due', dir: 'asc'}]. Missing values sort last."),
  group_by: Operand.optional().describe("Also return record counts grouped by this single-valued field or attribute."),
  include_archived: z.boolean().optional().describe("Include archived records alongside current ones."),
  limit: z.number().int().min(1).max(100).optional().describe("Page size, 1–100 (default 25)."),
  // Room for five 600-code-point sort keys, JSON escapes, tie breaker and base64url signature.
  cursor: z.string().max(32768).optional().describe("The nextCursor of the previous page."),
}).strict();

export const GetInput = z.object({ record: RecordRef }).strict();

export const CreateInput = z.object({
  board: Key.describe("Board key to create the record on."),
  title: z.string().min(1).max(500).describe("Title of the new record."),
  parent: RecordRef.optional().describe("Make it a sub-record of this record."),
  values: z.record(z.string(), z.unknown()).optional().describe("Field key → value. Link fields take a list of record ids."),
}).strict();

export const UpdateInput = z.object({
  record: RecordRef,
  title: z.string().min(1).max(500).optional().describe("New record title. Omit to keep the current title."),
  values: z.record(z.string(), z.unknown()).optional().describe("Field key → new value (null clears)."),
  clear: z.array(Key).max(200).optional().describe("Field keys to clear."),
  expected_version: Version.optional(),
}).strict();

export const MoveStageInput = z.object({
  record: RecordRef,
  stage: Key.describe("The stage key to move to."),
  status_field: Key.optional().describe("The status field's key; optional when the type has one status field."),
  expected_version: Version.optional(),
}).strict();

export const MoveBoardInput = z.object({
  record: RecordRef,
  board: Key.describe("The destination board's key (same object type)."),
  expected_version: Version.optional(),
}).strict();

/** Exactly one of `before`, `after` and `position`. */
export const PlaceInput = z.object({
  record: RecordRef,
  before: RecordRef.optional().describe("Put it just before this record of the same board: an id or a display id."),
  after: RecordRef.optional().describe("Put it just after this record of the same board: an id or a display id."),
  position: z.enum(["top", "bottom"]).optional().describe("Put it first or last on its board."),
}).strict();

export const LinkInput = z.object({
  record: RecordRef,
  field: Key.describe("The link field's key (forward or backlink)."),
  target: RecordRef.describe("The record to link to: id or display id."),
}).strict();

export const CommentInput = z.object({
  record: RecordRef,
  body: z.string().min(1).max(10_000).describe("The comment text. Mention someone with a `<@person-id>` token; a mention of someone who can't see the record is dropped."),
  visibility: z.enum(["internal", "client"]).optional().describe("internal (default) or client-visible."),
}).strict();

export const ArchiveInput = z.object({ record: RecordRef }).strict();

export const DescribeInput = z.object({}).strict();

const Binding = z.object({ binding: z.enum(["me", "my_teams", "today", "now"]) }).strict();
const Scalar = z.union([z.string(), z.number(), z.boolean(), z.null(), Binding]);
const LeafOperand = z.union([z.object({ field: Key }).strict(), z.object({ attr: z.enum(ATTRS) }).strict()]);

const ConditionShape: z.ZodType<unknown> = z.lazy(() => z.union([
  z.object({ all: z.array(ConditionShape).max(50) }).strict(),
  z.object({ any: z.array(ConditionShape).max(50) }).strict(),
  z.object({ not: ConditionShape }).strict(),
  z.object({ op: z.enum(["is_empty", "is_not_empty"]), left: LeafOperand }).strict(),
  z.object({ op: z.enum(["eq", "neq", "gt", "gte", "lt", "lte", "contains", "not_contains"]), left: LeafOperand, right: Scalar }).strict(),
  z.object({ op: z.enum(["in", "not_in", "contains_any", "contains_all"]), left: LeafOperand, right: z.array(Scalar).max(500) }).strict(),
  z.object({
    linked: z.union([
      z.object({ field: Key, quantifier: z.enum(["any", "all"]), where: ConditionShape }).strict(),
      z.object({ field: Key, count: z.object({ op: z.enum(["eq", "gt", "gte", "lt", "lte"]), value: z.number().int().min(0) }).strict() }).strict(),
    ]),
  }).strict(),
]));

/** A malformed condition is a 422, never a crash. */
export function isValidConditionShape(where: unknown): boolean {
  return nestingWithin(where, MAX_JSON_NESTING) && ConditionShape.safeParse(where).success;
}

export function issuesText(err: z.ZodError): string {
  return err.issues.slice(0, 5).map((i) => `${i.path.length ? i.path.join(".") : "input"}: ${i.message}`).join("; ");
}
