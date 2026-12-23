import { z } from "zod/v4";
import { tool, type WorkToolset } from "@/lib/mcp/define";
import { MAX_OPERATIONS } from "./ops";
import { aiRecomputeText, applyProposal, getProposal, listProposals, listRevisions, proposeChanges, proposeRollback, type ProposalView } from "./proposals";

/**
 * Every tool calls the same functions as the app, with the channel derived from how the request
 * authenticated, never from the client. A machine can only propose, and apply only what people approved in
 * the app (or additive changes where an admin enabled self-apply for that credential). There is
 * deliberately no approve tool.
 */
const OPS_HELP = `Operations (all name things by key): create_object_type, update_object_type, archive_object_type, restore_object_type, ` +
  `create_field, update_field, archive_field, restore_field, convert_field, create_stage, update_stage, archive_stage, restore_stage, ` +
  `Field options: number unit {text, at: prefix or suffix}, time or world_clock clock (12h or 24h), changed_by watch (field keys or title), rollup agg progress over a status field. Also country, colour and vote. ` +
  `create_board, update_board (its set.card lays out the board's item card: header, sections, hidden, tabs; describe_workspace shows the current one), ` +
  `archive_board, restore_board, set_board_member, remove_board_member, create_view, update_view, ` +
  `archive_view, restore_view; the workspace's own settings: update_workspace {set: {name?, timezone?, weekStart? (sun..sat), currency? (ISO 4217, ` +
  `for new money columns), linkExpiryDays?}} (working hours are the default calendar: update_calendar with isDefault); a board's face and ` +
  `place in the rail: update_board set.look {colour?, icon?} (null: automatic), set.folder (a folder key or null), set.position; its scheduling: ` +
  `update_board set.schedule {auto?, start?, end?, dependency?, calendar?, pin?} (auto-scheduling on its timeline's dates and dependency field, ` +
  `the business calendar a lag's working days come from, a tick box that keeps a record's dates fixed; null: the default); rail folders: ` +
  `create_folder {key, name, position?}, update_folder {key, set: {name?, position?}}, archive_folder, restore_folder; ` +
  `access rules (list_access_rules shows them): create_record_rule, create_field_rule, ` +
  `update_access_rule, archive_access_rule, restore_access_rule, create_role_bundle, update_role_bundle, archive_role_bundle, ` +
  `restore_role_bundle (a bundle's members and capabilities are set in the app only). update_object_type also sets what a type's fields mean ` +
  `(set.roles: {status, deadline: {field, status}, myWorkPeople}), its Title and ID column names (set.labels: {title, number}) and its plural ` +
  `(set.plural); null puts one back to its default. update_field's set.notifyOnAssign turns "assigned you" notices on or off for a person field. At most ${MAX_OPERATIONS} per change set. The server computes the risk and who must approve; a refused ` +
  `change set comes back with issues whose path points at the operation.`;

export function proposalForAgent(p: ProposalView) {
  return {
    id: p.id, version: p.version, status: p.status, kind: p.kind, origin: p.origin, summary: p.summary, baseRevision: p.baseRevision,
    hash: p.hash, risk: p.risk, appliedRevision: p.appliedRevision, lastError: p.lastError,
    needsApprovalFrom: p.authorities.filter((a) => !a.satisfied).map((a) => a.label),
    changes: p.review.changes.map((c) => c.text),
    conversions: p.review.conversions.map((c) => c.report),
    expectedBlockingMs: p.review.expectedBlockingMs,
    ...(p.review.aiRecompute ? { aiRecompute: { ...p.review.aiRecompute, text: aiRecomputeText(p.review.aiRecompute) } } : {}),
    youCan: p.youCan,
    next: p.status === "applied" ? "Applied." : p.youCan.apply
      ? "Approved: call apply_proposal with this id and version."
      : p.status === "open" && p.authorities.every((a) => a.satisfied)
        ? "Approved in the app; a person applies it there." // an agent never applies
        : "Waiting for approval in the app. Share the proposal id with a manager (or the board's owner).",
  };
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
const int = (v: unknown) => (typeof v === "number" && Number.isInteger(v) ? v : Number.NaN);
const arg = (input: unknown) => (input && typeof input === "object" ? input as Record<string, unknown> : {});

const ProposeInput = z.object({
  changeSet: z.object({
    baseRevision: z.number().int().optional().describe("The configuration revision you read (describe_workspace). Optional; a stale one is refused."),
    summary: z.string().optional().describe("One line for the reviewer."),
    operations: z.array(z.record(z.string(), z.unknown())).describe(
      "Ordered operations, e.g. {\"op\":\"create_field\",\"objectType\":\"job\",\"key\":\"due\",\"name\":\"Due\",\"type\":\"date\"}."),
  }).describe("Ordered configuration changes to submit for review."),
});
const ProposalInput = z.object({ proposalId: z.string().describe("Proposal id from list_proposals.") });
const ListProposalsInput = z.object({ status: z.enum(["open", "applied", "superseded", "withdrawn"]).optional().describe("Show proposals at this stage."), limit: z.number().int().optional().describe("Maximum number of entries to return.") });
const ListRevisionsInput = z.object({ limit: z.number().int().optional().describe("Maximum number of entries to return.") });
const RollbackInput = z.object({ toRevision: z.number().int().describe("Target configuration revision from list_revisions.") });
const ApplyInput = z.object({ proposalId: z.string().describe("Proposal id from list_proposals."), version: z.number().int().describe("Exact proposal version returned by get_proposal.") });

export const CONFIG_TOOLS: WorkToolset = [
  tool({
    name: "propose_changes", title: "Propose configuration changes", scope: "readwrite", idempotent: false,
    description: `Proposes a change set to the workspace's boards, object types, fields, stages and views. Nothing changes until it is approved in the app and applied. ${OPS_HELP}`,
  }, ProposeInput, async (actor, input) => proposalForAgent(await proposeChanges(actor, arg(input).changeSet))),
  tool({
    name: "get_proposal", title: "Get a proposal", scope: "read",
    description: "A proposal's status, risk, plain-language changes, conversion impact, and whose approval it still needs.",
  }, ProposalInput, async (actor, input) => proposalForAgent(await getProposal(actor, str(arg(input).proposalId)))),
  tool({
    name: "list_proposals", title: "List proposals", scope: "read",
    description: "Recent configuration proposals you can see, newest first.",
  }, ListProposalsInput, async (actor, input) => {
    const a = arg(input);
    const list = await listProposals(actor, { status: typeof a.status === "string" ? a.status : undefined, limit: typeof a.limit === "number" ? a.limit : undefined });
    return { proposals: list.map(proposalForAgent) };
  }),
  tool({
    name: "list_revisions", title: "List configuration revisions", scope: "read",
    description: "The applied configuration history, newest first. Use a revision number with propose_rollback.",
  }, ListRevisionsInput, async (actor, input) => {
    const a = arg(input);
    return { revisions: await listRevisions(actor, { limit: typeof a.limit === "number" ? a.limit : undefined }) };
  }),
  tool({
    name: "propose_rollback", title: "Propose a rollback", scope: "readwrite", idempotent: false,
    description: "Proposes the change set that takes the configuration back to a revision's shape. Created things are archived, archived things restored; converted fields are converted back with each record's old value restored where nobody edited it since.",
  }, RollbackInput, async (actor, input) => proposalForAgent(await proposeRollback(actor, { toRevision: int(arg(input).toRevision) }))),
  tool({
    name: "apply_proposal", title: "Apply an approved proposal", scope: "readwrite", destructive: true, idempotent: true,
    description: "Applies a proposal that people approved in the app. An agent's credential never applies: a person does, in the app. Applying the same id and version twice is a no-op.",
  }, ApplyInput, async (actor, input) => {
    const a = arg(input);
    const r = await applyProposal(actor, { proposalId: str(a.proposalId), version: int(a.version) });
    return { revision: r.revision, proposal: proposalForAgent(r.proposal) };
  }),
];
