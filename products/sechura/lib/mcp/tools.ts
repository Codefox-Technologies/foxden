import { CONFIG_TOOLS } from "@/lib/changesets/mcp";
import { REMINDER_TOOLS } from "@/lib/core/reminders/api";
import {
  archiveRecordOp, commentOnRecordOp, createRecordOp, describeWorkspace, findRecords, getRecordOp,
  linkRecordsOp, moveRecordBoardOp, moveRecordStageOp, placeRecordOp, unlinkRecordsOp, updateRecordOp,
} from "@/lib/api/operations";
import {
  ArchiveInput, CommentInput, CreateInput, DescribeInput, FindInput, GetInput, LinkInput, MoveBoardInput, MoveStageInput, PlaceInput, UpdateInput,
} from "@/lib/api/schemas";
import { ListViewsInput, listViewsOp } from "@/lib/api/views";
import { ListDashboardsInput, listDashboardsOp } from "@/lib/api/dashboards";
import { tool, type WorkToolset } from "./define";
import { AUTOMATION_TOOLS } from "@/lib/automations/mcp";
import { AI_STEP_TOOLS } from "@/lib/ai/step/mcp";
import { APPROVAL_TOOLS } from "@/lib/core/approvals/mcp";
import { AUDIT_TOOLS } from "@/lib/audit/mcp";
import { TEMPLATE_TOOLS } from "@/lib/templates/mcp";
import { ACCESS_TOOLS } from "@/lib/access/rules/mcp";
import { CLIENT_TOOLS } from "@/lib/clients/mcp";
import { TEAM_TOOLS } from "@/lib/teams/mcp";
import { WORK_READ_TOOLS } from "@/lib/core/search/mcp";
import { z } from "zod/v4";
import { getAiStatus } from "@/lib/ai/status";
import { PREFERENCE_TOOLS } from "@/lib/core/preferences/api";

export type { WorkMcpCtx, WorkToolset } from "./define";

/**
 * Generic and key-addressed: a client caches tools/list, so names never change with the workspace's shape.
 * The shape is taught by describe_workspace's RESULT. Every tool calls the same operation its REST route
 * does, as the credential's Actor.
 */
const REF = "Records are addressed by id or display id (e.g. JOB-12).";

export const CORE_TOOLS: WorkToolset = [
  tool({
    name: "describe_workspace", title: "Describe workspace", scope: "read",
    description: "The boards and object types this credential can see: board keys, each type's fields (key, type, choices, " +
      "status stages, link targets). Call this first: every other tool takes these keys.",
  }, DescribeInput, describeWorkspace),
  tool({
    name: "find_records", title: "Find records", scope: "read",
    description: `Find records on a board (or across every board of an object type) by free-text search and an optional simple condition. ` +
      `Pages with limit + cursor. ${REF}`,
  }, FindInput.omit({ group_by: true }), findRecords),
  tool({
    name: "query_records", title: "Query records", scope: "read",
    description: "List records with a full condition (`where`), sort and optional group_by counts over one board or object type. " +
      "Counts cover only records this credential can read.",
  }, FindInput, findRecords),
  tool({
    name: "get_record", title: "Get record", scope: "read",
    description: `One record with its values, its readable linked records and sub-records. ${REF}`,
  }, GetInput, getRecordOp),
  tool({
    name: "create_record", title: "Create record", scope: "readwrite", idempotent: false,
    description: "Create a record on a board: a title and field values by key (status values are stage keys). " +
      "`parent` makes it a sub-record.",
  }, CreateInput, createRecordOp),
  tool({
    name: "update_record", title: "Update record", scope: "readwrite", idempotent: true,
    description: `Change a record's title or field values by key; \`clear\` empties fields. Pass expected_version to avoid overwriting someone else's change. ${REF}`,
  }, UpdateInput, updateRecordOp),
  tool({
    name: "move_record_stage", title: "Move record to a stage", scope: "readwrite", idempotent: true,
    description: "Move a record to a stage (by stage key) of one of its status fields. Stage entry rules apply.",
  }, MoveStageInput, moveRecordStageOp),
  tool({
    name: "move_record_board", title: "Move record to another board", scope: "readwrite", idempotent: true,
    description: "Move a record to another board of the same object type.",
  }, MoveBoardInput, moveRecordBoardOp),
  tool({
    name: "place_record", title: "Place record in its board's order", scope: "readwrite", idempotent: true,
    description: "Put a record at a spot in its board's manual order, the order every view without a sort shows (a table's rows and " +
      "groups, a kanban's columns): just `before` or `after` another record of the same board, or `position` top or bottom. Give exactly " +
      "one. Only this record moves; nothing else is renumbered. To move it to another group or column too, change that field first " +
      `(update_record or move_record_stage). A view with a sort of its own still shows its sort. ${REF}`,
  }, PlaceInput, placeRecordOp),
  tool({
    name: "link_records", title: "Link records", scope: "readwrite", idempotent: true,
    description: "Add a link from a record to another through a link field (by key).",
  }, LinkInput, linkRecordsOp),
  tool({
    name: "unlink_records", title: "Unlink records", scope: "readwrite", idempotent: true, destructive: true,
    description: "Remove a link between two records through a link field (by key).",
  }, LinkInput, unlinkRecordsOp),
  tool({
    name: "comment_on_record", title: "Comment on record", scope: "readwrite", idempotent: false,
    description: "Add a comment to a record's activity feed. Internal by default.",
  }, CommentInput, commentOnRecordOp),
  tool({
    name: "archive_record", title: "Archive record", scope: "readwrite", idempotent: true, destructive: true,
    description: `Archive a record: it leaves views but keeps its history and can be restored from the app or REST. ${REF}`,
  }, ArchiveInput, archiveRecordOp),
];

/**
 * Its names are a contract (mcp-contract.json): one that goes says what does its job now, in GONE_TOOLS
 * (./server.ts).
 */
/** Shared views are changed through propose_changes. */
export const VIEW_TOOLS: WorkToolset = [
  tool({
    name: "list_views", title: "List a board's views", scope: "read",
    description: "A board's saved views: its shared views (visible to every member; change them with propose_changes), " +
      "and your own personal views. A locked shared view's filter, sort, grouping and columns change only by the board's owner or a manager. " +
      "Definitions are in stored form (stage and choice references are ids).",
  }, ListViewsInput, listViewsOp),
  tool({
    name: "list_dashboards", title: "List dashboards", scope: "read",
    description: "The dashboards you can open: your own, then (for a member) the workspace's shared ones, each with its widgets' kind, " +
      "title, place and width (narrow, wide or full). A widget's definition (boards, filter, fields, sort, limit) is given only on your own " +
      "dashboards. A shared dashboard with a key changes through propose_changes (update_dashboard); the figures are computed in the app.",
  }, ListDashboardsInput, listDashboardsOp),
];

/** Read-only: the switch is the app's alone. */
export const AI_TOOLS: WorkToolset = [
  tool({
    name: "get_ai_status", title: "Get AI status", scope: "read",
    description: "Check AI status, feature switches, daily caps, today's use and refusals for this workspace. Managers only. " +
      "Sechura uses only Admin's AI gateway. While AI is on, see Admin's limits and the model and key availability for each tier. " +
      "While AI is off, Sechura does not contact Admin (`admin.checked` is false). Only a manager in the app can change settings or check the connection.",
  }, z.object({}).strict(), (actor) => getAiStatus(actor)),
];

export const TOOLS: WorkToolset = [...CORE_TOOLS, ...CONFIG_TOOLS, ...VIEW_TOOLS, ...AUTOMATION_TOOLS, ...APPROVAL_TOOLS, ...TEMPLATE_TOOLS, ...ACCESS_TOOLS, ...CLIENT_TOOLS, ...TEAM_TOOLS, ...WORK_READ_TOOLS, ...AI_STEP_TOOLS, ...AI_TOOLS, ...AUDIT_TOOLS, ...PREFERENCE_TOOLS, ...REMINDER_TOOLS];
