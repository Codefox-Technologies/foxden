import { z } from "zod/v3";
import { MAX_JSON_NESTING, nestingWithin } from "@/lib/core/nesting";
import type { Tx } from "@/lib/db/tx";
import type { Id, PrincipalKind } from "@/lib/core/types";
import type { Actor } from "@/lib/access/actor";
import { MAX_KEYS, PAYLOAD_PATH_RE, RESPONSE_TYPES } from "./engine/payload";
import { AI_STEP_TASKS, AI_TIERS } from "@/lib/ai/contract";
import { SUITE_SOURCES } from "@/lib/suite-events/moments";

/** Every schema is `.strict()` and every union closed: an unknown kind fails validation. */

const KEY_RE = /^[a-z][a-z0-9_]{0,62}$/;
const key = z.string().regex(KEY_RE, "invalid_key");
const id = z.string().uuid();
/**
 * By id OR key (`tpl.<namespace>.<key>` included), so a change set can name one made earlier in the same
 * set. Publishing resolves it; the stored form is always the id.
 */
const ENTITY_KEY = /^(tpl\.[a-z][a-z0-9_]{0,30}\.)?[a-z][a-z0-9_]{0,62}$/;
const ref = z.union([id, z.string().regex(ENTITY_KEY, "invalid_key")]);
/** A template expression or literal, e.g. `{{record.due + 2bd}}`. */
const expr = z.string().max(2000);
const value = z.union([z.string().max(2000), z.number(), z.boolean(), z.null()]);

/**
 * `external` is an inbound webhook or email, which is no principal, so never `client`: that stays reserved
 * for authenticated portal principals.
 */
export type ActorKind = PrincipalKind | "external";
export const ACTOR_KINDS = ["member", "guest", "client", "agent", "automation", "external"] as const satisfies readonly ActorKind[];
const ATTRS = ["title", "number", "board", "created_at", "updated_at", "created_by", "updated_by", "parent", "archived", "client_account"] as const;

const Binding = z.object({ binding: z.enum(["me", "my_teams", "today", "now"]) }).strict();
const Operand = z.union([z.object({ field: key }).strict(), z.object({ attr: z.enum(ATTRS) }).strict()]);
const Scalar = z.union([z.string(), z.number(), z.boolean(), z.null(), Binding]);

const ConditionShape: z.ZodType<unknown> = z.lazy(() => z.union([
  z.object({ all: z.array(ConditionShape).max(50) }).strict(),
  z.object({ any: z.array(ConditionShape).max(50) }).strict(),
  z.object({ not: ConditionShape }).strict(),
  z.object({ op: z.enum(["is_empty", "is_not_empty"]), left: Operand }).strict(),
  z.object({ op: z.enum(["eq", "neq", "gt", "gte", "lt", "lte", "contains", "not_contains"]), left: Operand, right: Scalar }).strict(),
  z.object({ op: z.enum(["in", "not_in", "contains_any", "contains_all"]), left: Operand, right: z.array(Scalar).max(500) }).strict(),
  z.object({
    linked: z.union([
      z.object({ field: key, quantifier: z.enum(["any", "all"]), where: ConditionShape }).strict(),
      z.object({ field: key, count: z.object({ op: z.enum(["eq", "gt", "gte", "lt", "lte"]), value: z.number().int().min(0) }).strict() }).strict(),
    ]),
  }).strict(),
  z.object({ event: z.literal("changed"), field: key }).strict(),
  z.object({ event: z.enum(["changed_to", "changed_from"]), field: key, value: Scalar }).strict(),
  z.object({ event: z.literal("actor_is"), kinds: z.array(z.enum(ACTOR_KINDS)).min(1) }).strict(),
]));

export const MAX_CONDITION_DEPTH = 3;

function conditionDepth(c: unknown): number {
  if (!c || typeof c !== "object") return 0;
  const o = c as Record<string, unknown>;
  if (Array.isArray(o.all)) return 1 + Math.max(0, ...o.all.map(conditionDepth));
  if (Array.isArray(o.any)) return 1 + Math.max(0, ...o.any.map(conditionDepth));
  if ("not" in o) return 1 + conditionDepth(o.not);
  const linked = o.linked as Record<string, unknown> | undefined;
  if (linked && "where" in linked) return 1 + conditionDepth(linked.where);
  return 1;
}

/** Semantics are the compiler's (lib/core/query). */
export const Condition = ConditionShape.refine((c) => conditionDepth(c) <= MAX_CONDITION_DEPTH, "condition_too_deep");

export const MAX_ONLY_KEYS = 5;

const duration = z.object({ amount: z.number().int().min(1).max(10_000), unit: z.enum(["minutes", "hours", "days", "business_hours", "business_days"]) }).strict();

export const Trigger = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("record.created") }).strict(),
  z.object({ kind: z.literal("record.updated"), fields: z.array(key).max(50).optional() }).strict(),
  /** `field`: the status field it watches (by key); left out, any. */
  z.object({ kind: z.literal("record.stage_changed"), field: key.optional(), from: key.optional(), to: key.optional() }).strict(),
  /** Fires on the transition INTO a match. */
  z.object({ kind: z.literal("record.field_matches"), where: Condition }).strict(),
  z.object({ kind: z.literal("record.idle"), for: duration }).strict(),
  z.object({ kind: z.literal("record.derived_changed"), fields: z.array(key).min(1).max(50) }).strict(),
  z.object({ kind: z.literal("time.logged") }).strict(),
  z.object({ kind: z.literal("form.submitted"), form: id.optional() }).strict(),
  /** `timed_out` and `cancelled` are resolutions too. */
  z.object({ kind: z.literal("approval.resolved"), outcome: z.enum(["approved", "rejected", "timed_out", "cancelled", "any"]).default("any") }).strict(),
  z.object({ kind: z.literal("date.reached"), field: key, offset: expr.optional() }).strict(),
  z.object({ kind: z.literal("sla.warning"), policy: ref.optional() }).strict(),
  z.object({ kind: z.literal("sla.breached"), policy: ref.optional() }).strict(),
  z.object({ kind: z.literal("recurrence.due"), rule: ref.optional() }).strict(),
  /** Cron in the workspace timezone. */
  z.object({ kind: z.literal("schedule"), cron: z.string().min(9).max(120) }).strict(),
  z.object({ kind: z.literal("manual"), label: z.string().trim().min(1).max(80) }).strict(),
  /**
   * `only` narrows it to events whose keys hold exactly these values; an event without a key it names starts
   * nothing.
   */
  z.object({
    kind: z.literal("suite.event"), source: z.enum(SUITE_SOURCES), event: z.string().min(1).max(100),
    only: z.record(key, z.union([z.string().min(1).max(200), z.number(), z.boolean()])).refine((o) => Object.keys(o).length <= MAX_ONLY_KEYS, "too_many_filters").optional(),
  }).strict(),
  z.object({ kind: z.literal("webhook.received"), endpoint: key }).strict(),
  z.object({ kind: z.literal("email.received"), mailbox: key }).strict(),
]);

const recordTarget = z.enum(["trigger", "linked"]).default("trigger");
const assignee = z.discriminatedUnion("by", [
  z.object({ by: z.literal("user"), principal: id }).strict(),
  z.object({ by: z.literal("role"), role: key }).strict(),
  z.object({ by: z.literal("round_robin"), team: id }).strict(),
  z.object({ by: z.literal("least_loaded"), team: id }).strict(),
  z.object({ by: z.literal("person_field"), field: key }).strict(),
]);
const fieldMap = z.record(key, expr);

/** Actions that may appear inside `branch` and `for_each` bodies (no flow nesting). */
const SIMPLE_ACTIONS = [
  z.object({ kind: z.literal("set_field"), field: key, value: z.union([expr, value]), target: recordTarget }).strict(),
  z.object({ kind: z.literal("clear_field"), field: key, target: recordTarget }).strict(),
  /** `field`: the status field it moves (by key); left out, the first status field holding the stage. */
  z.object({ kind: z.literal("move_stage"), stage: key, field: key.optional() }).strict(),
  z.object({ kind: z.literal("move_board"), board: ref }).strict(),
  z.object({ kind: z.literal("create_record"), objectType: z.string().regex(ENTITY_KEY, "invalid_key"), board: ref, fields: fieldMap }).strict(),
  /**
   * `once`: a unique field, set in `fields`. Where a record already holds that value nothing is made, so an
   * event told twice makes one record.
   */
  z.object({ kind: z.literal("create_linked_record"), link: key, board: ref, fields: fieldMap, once: key.optional() }).strict(),
  z.object({ kind: z.literal("duplicate"), board: ref.optional() }).strict(),
  z.object({ kind: z.literal("archive") }).strict(),
  z.object({ kind: z.literal("assign"), field: key, to: assignee }).strict(),
  z.object({ kind: z.literal("create_checklist"), items: z.array(z.string().trim().min(1).max(500)).min(1).max(100) }).strict(),
  z.object({ kind: z.literal("notify"), channel: z.enum(["in_app", "email"]), to: z.array(assignee).min(1).max(20), message: expr }).strict(),
  z.object({ kind: z.literal("send_email"), template: ref, to: key }).strict(),
  z.object({ kind: z.literal("create_from_rows"), source: z.enum(["time_entry", "booking"]), where: Condition.optional(), link: key, board: ref, mapping: fieldMap }).strict(),
  z.object({ kind: z.literal("start_sla"), policy: ref }).strict(),
  z.object({ kind: z.literal("pause_sla"), policy: ref }).strict(),
  z.object({ kind: z.literal("resume_sla"), policy: ref }).strict(),
  z.object({ kind: z.literal("stop_sla"), policy: ref }).strict(),
  z.object({ kind: z.literal("render_document"), template: ref }).strict(),
  z.object({ kind: z.literal("create_signature_document"), from: z.union([z.object({ document: z.literal("rendered") }).strict(), z.object({ corsacTemplate: z.string().min(1).max(200) }).strict()]), signers: z.array(key).min(1).max(20) }).strict(),
  z.object({ kind: z.literal("send_form"), form: z.string().min(1).max(200), to: key }).strict(),
  z.object({
    kind: z.literal("call_webhook"), url: z.string().url().max(2000), body: z.record(z.string(), expr).optional(),
    /**
     * Keep the response as `{{step.<as>.<key>}}`. Outside data: size-capped, flat, validated against
     * `response.fields` when declared, never config. Top-level steps only.
     */
    as: key.optional(),
    response: z.object({
      fields: z.record(key, z.enum(RESPONSE_TYPES)).refine((f) => Object.keys(f).length <= MAX_KEYS, "too_many_fields"),
    }).strict().optional(),
  }).strict(),
] as const;

const SimpleAction = z.discriminatedUnion("kind", [...SIMPLE_ACTIONS]);

/**
 * Top-level steps only: its output is read later by name.
 * inputs: expressions, read as the automation's service principal; `{{updates.recent}}` on its own is the
 * record's latest updates
 * instruction: configuration, never record content or an expression
 * as: its output is outside data, never configuration
 * output: a field, or a draft. An email draft names the record's field it goes to, so a recipient is
 * always configuration, never the model's
 * tier: `fast` unless the step asks for `best`
 */
export const AiStepAction = z.object({
  kind: z.literal("ai_step"),
  task: z.enum(AI_STEP_TASKS),
  inputs: z.array(expr).min(1).max(20),
  instruction: z.string().trim().min(1).max(2000),
  as: key,
  output: z.union([
    z.object({ field: key }).strict(),
    z.object({ draft: z.literal("comment") }).strict(),
    z.object({ draft: z.literal("email"), to: key }).strict(),
  ]),
  tier: z.enum(AI_TIERS).optional(),
}).strict();
export type AiStepActionT = z.infer<typeof AiStepAction>;

export const FOR_EACH_CAP = 500;

export const Action = z.discriminatedUnion("kind", [
  ...SIMPLE_ACTIONS,
  /**
   * The policy by id OR key; the stored form is its id. `policyVersion` is the version current when this
   * automation version was approved: a request on a PRIVATE board uses it, so an admin's later policy edit
   * reaches that board only when its owner approves a new version.
   */
  z.object({ kind: z.literal("request_approval"), policy: ref, policyVersion: z.number().int().positive().optional() }).strict(),
  /**
   * Looked up as the automation's service principal, only on its SCOPE boards, by a unique field equal to
   * one of the event's keys (never the sender). Found: it becomes the run's record. Not found: the run ends
   * the same way whether or not such a record exists elsewhere. Top level only, once, inbound triggers only.
   * `orCreate`: where the event carries a value and no record holds it, one is made and the run goes on with
   * it.
   */
  z.object({ kind: z.literal("find_record"), field: key, equals: expr, orCreate: z.object({ board: ref, fields: fieldMap }).strict().optional() }).strict(),
  AiStepAction,
  /** Exactly one of `until` / `for`, checked in AutomationDefinition (a refine can't sit in a discriminated union). */
  z.object({ kind: z.literal("wait"), until: expr.optional(), for: duration.optional() }).strict(),
  /** The timeout and its branch are mandatory. */
  z.object({
    kind: z.literal("wait_for"),
    event: z.enum(["approval.resolved", "suite.event", "webhook.received", "email.received", "record.updated", "record.stage_changed"]),
    timeout: duration,
    onTimeout: z.array(SimpleAction).max(20),
  }).strict(),
  /** One level: bodies hold simple actions only. */
  z.object({ kind: z.literal("branch"), if: Condition, then: z.array(SimpleAction).max(20), else: z.array(SimpleAction).max(20).default([]) }).strict(),
  /** Never nested; the set is snapshotted when the step starts. */
  z.object({
    kind: z.literal("for_each"),
    /**
     * `board` names the board of the linked records it acts on, so publishing grants it there. Without it the
     * automation holds no grant on that board and the set is empty.
     */
    over: z.union([
      z.object({ link: key, board: ref.optional() }).strict(),
      z.object({ rows: z.enum(["time_entry", "booking"]) }).strict(),
      /** A list in the inbound event's payload, e.g. `summary.action_items`; items read as `{{item.<key>}}`. */
      z.object({ trigger: z.string().regex(PAYLOAD_PATH_RE, "invalid_path") }).strict(),
    ]),
    where: Condition.optional(),
    cap: z.number().int().min(1).max(FOR_EACH_CAP).default(FOR_EACH_CAP),
    do: z.array(SimpleAction).min(1).max(20),
  }).strict(),
]);

export type TriggerT = z.infer<typeof Trigger>;
export type ActionT = z.infer<typeof Action>;
export type TriggerKind = TriggerT["kind"];
export type ActionKind = ActionT["kind"];

/** Scoped to boards. */
export const AutomationDefinition = z.object({
  trigger: Trigger,
  conditions: Condition.optional(),
  actions: z.array(Action).min(1).max(50),
}).strict().superRefine((d, ctx) => {
  const names = new Set<string>();
  let finds = 0;
  d.actions.forEach((a, i) => {
    if (a.kind === "wait" && (a.until === undefined) === (a.for === undefined)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["actions", i], message: "wait_needs_until_xor_for" });
    }
    // One lookup per run; step names unique; a declared response needs a name to read it by.
    if (a.kind === "find_record" && ++finds > 1) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["actions", i], message: "one_find_record" });
    // An ai_step's name shares the namespace.
    const named = a.kind === "call_webhook" ? a.as : a.kind === "ai_step" ? a.as : undefined;
    if (named !== undefined) {
      if (names.has(named)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["actions", i, "as"], message: "duplicate_step_name" });
      names.add(named);
    }
  });
  const nested = (list: unknown[], path: (string | number)[]) => list.forEach((a, j) => {
    const x = a as { kind?: string; as?: unknown; response?: unknown };
    if (x.kind === "call_webhook" && (x.as !== undefined || x.response !== undefined)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: [...path, j], message: "step_output_top_level_only" });
    }
  });
  d.actions.forEach((a, i) => {
    if (a.kind === "call_webhook" && a.response !== undefined && a.as === undefined) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["actions", i, "response"], message: "response_needs_as" });
    if (a.kind === "branch") { nested(a.then, ["actions", i, "then"]); nested(a.else, ["actions", i, "else"]); }
    if (a.kind === "for_each") nested(a.do, ["actions", i, "do"]);
    if (a.kind === "wait_for") nested(a.onTimeout, ["actions", i, "onTimeout"]);
  });
});
export type AutomationDefinitionT = z.infer<typeof AutomationDefinition>;

export function validateAutomation(input: unknown): { ok: true; value: AutomationDefinitionT } | { ok: false; reason: "ai_step_nested" | "invalid"; error?: z.ZodError } {
  if (!nestingWithin(input, MAX_JSON_NESTING)) return { ok: false, reason: "invalid" }; // Before any recursion
  if (nestedAiStep(input)) return { ok: false, reason: "ai_step_nested" };
  const r = AutomationDefinition.safeParse(input);
  return r.success ? { ok: true, value: r.data } : { ok: false, reason: "invalid", error: r.error };
}

function mentionsAiStep(v: unknown): boolean {
  if (Array.isArray(v)) return v.some(mentionsAiStep);
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  return o.kind === "ai_step" || Object.values(o).some(mentionsAiStep);
}

function nestedAiStep(input: unknown): boolean {
  const actions = (input as { actions?: unknown } | null)?.actions;
  if (!Array.isArray(actions)) return false;
  return actions.some((a) => {
    if (!a || typeof a !== "object") return false;
    const { kind: _k, ...rest } = a as Record<string, unknown>;
    return (a as { kind?: unknown }).kind !== "ai_step" && mentionsAiStep(rest);
  });
}

/**
 * `sourceEventId` is the dedup key for `automation_dispatch`: stable across redelivery. Record events use
 * `record_event:<id>`; others their own row ids.
 */
export type TriggerEvent =
  | { kind: "record.created" | "record.updated" | "record.stage_changed" | "record.field_matches" | "record.derived_changed";
      workspaceId: Id; boardId: Id; recordId: Id; recordEventId: number; sourceEventId: string }
  /** `automationId`: the watch belongs to one automation, so only it is offered the event. */
  | { kind: "record.idle" | "date.reached"; workspaceId: Id; boardId: Id; recordId: Id; automationId?: Id; sourceEventId: string }
  | { kind: "time.logged"; workspaceId: Id; boardId: Id; recordId: Id; timeEntryId: Id; sourceEventId: string }
  | { kind: "form.submitted"; workspaceId: Id; boardId: Id; recordId: Id; formId: Id; sourceEventId: string }
  | { kind: "approval.resolved"; workspaceId: Id; boardId: Id; recordId: Id; approvalId: Id; generation: number; outcome: ApprovalOutcome; sourceEventId: string }
  /** `threshold` is in thousandths of the target; 1000 = the breach. */
  | { kind: "sla.warning" | "sla.breached"; workspaceId: Id; boardId: Id; recordId: Id; clockId: Id; policyId: Id; target: "response" | "resolution"; threshold: number; sourceEventId: string }
  | { kind: "recurrence.due"; workspaceId: Id; boardId: Id; recordId: Id | null; ruleId: Id; sourceEventId: string }
  | { kind: "schedule"; workspaceId: Id; automationId: Id; firesAt: string; sourceEventId: string }
  /** `pressedBy`: the person who pressed, so a request it makes names its requester. */
  | { kind: "manual"; workspaceId: Id; boardId: Id; recordIds: Id[]; automationId: Id; sourceEventId: string; pressedBy?: Id }
  /**
   * `origin`: a suite event's record in the app it came from, kept with the run so a record it makes can
   * lead back after the event has passed its retention.
   */
  | { kind: "suite.event" | "webhook.received" | "email.received"; workspaceId: Id; inboundEventId: Id; sourceEventId: string; origin?: SuiteOrigin };

/** One record in another app of the suite, as the suite's graph names it (`@codefox/shared/contracts/suite-graph.ts`). */
export interface SuiteOrigin { app: string; type: string; id: string }

export type ApprovalOutcome = "approved" | "rejected" | "timed_out" | "cancelled";

export interface TriggerEmission {
  event: TriggerEvent;
  /** Loop protection: carried through every wait and resume. */
  causalRootId: string | null;
  depth: number;
  actorKind: ActorKind;
}

/** Inside the emitting command's transaction, so dispatch commits with the write or not at all. */
export async function emitTrigger(tx: Tx, emission: TriggerEmission): Promise<void> {
  // Imported lazily: the engine imports this file's schemas.
  const { dispatchEmission } = await import("./engine/dispatch");
  await dispatchEmission(tx, emission);
}

/** Suite adapters stay `at_most_once_uncertain` until the sibling apps have a receiver contract. */
export const EFFECT_GUARANTEES = ["exactly_once", "at_least_once_reconcilable", "at_least_once", "at_most_once_uncertain"] as const;
export type EffectGuarantee = (typeof EFFECT_GUARANTEES)[number];

/** `run_id:node_id:iteration`, sent as `Idempotency-Key` to remote receivers. */
export type EffectId = `${string}:${string}:${number}`;
export const effectId = (runId: Id, nodeId: string, iteration: number): EffectId => `${runId}:${nodeId}:${iteration}`;

export interface EffectContext {
  /**
   * The node's checkpoint transaction, for `exactly_once` adapters. A remote adapter is called holding NO
   * transaction: `tx` throws there, and the adapter opens its own short ones.
   */
  tx: Tx;
  /**
   * The automation's service principal, rebuilt for THIS action, so every command re-checks current
   * permissions.
   */
  actor: Actor;
  /**
   * The run's trigger record (or the one `find_record` found), and inside a for_each the current item. A
   * `payload` item is one flattened entry of an event's list; its `id` is its index.
   */
  subject: { recordId: Id | null; item: { kind: "record" | "time_entry" | "booking" | "payload"; id: Id; value?: Record<string, unknown> } | null };
  /** Evaluated against the subject, as the service principal sees it. */
  expr(v: unknown, extra?: Record<string, Record<string, unknown>>): Promise<unknown>;
  effectId: EffectId;
  workspaceId: Id;
  runId: Id;
  /** The automation's service principal; permissions are re-checked per action. */
  principalId: Id;
  /** Pinned configuration revision the run interprets with (N13). */
  configRevision: number;
  /** Job lease token; an effect commit must check it (lease loss). */
  leaseToken: string;
}

export type EffectOutcome =
  | { state: "succeeded" | "sent"; remoteRef?: string; output?: unknown }
  /** `code` names the failure on the node (`rate_limited`, `invalid_output`…); default `failed`. */
  | { state: "failed"; error: string; retryable: boolean; code?: string }
  | { state: "uncertain"; reason: string };

export type RemoteOperationState = "unknown" | "in_progress" | "succeeded" | "failed" | "expired";

export interface EffectAdapter<K extends ActionKind = ActionKind> {
  readonly kinds: readonly K[];
  readonly guarantee: EffectGuarantee;
  /** For a guarantee that depends on the action (notify: in-app exactly once, email at most once). */
  guaranteeFor?(action: ActionT): EffectGuarantee;
  execute(ctx: EffectContext, action: Extract<ActionT, { kind: K }>): Promise<EffectOutcome>;
  /**
   * For an at-least-once adapter whose answer lands as LOCAL writes: made inside the engine's outcome
   * transaction, so only the committed attempt's answer is kept. Called for a succeeded outcome only; a
   * refusal it throws fails the node.
   */
  commit?(ctx: EffectContext, action: Extract<ActionT, { kind: K }>, outcome: EffectOutcome): Promise<EffectOutcome>;
  /** Remote adapters only: reconcile an effect whose outcome is unknown, by effect id. */
  lookup?(ctx: Omit<EffectContext, "tx">, remoteRef: string | null): Promise<RemoteOperationState>;
}

export const INBOUND_RETENTION_DAYS = 30;
