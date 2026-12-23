import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { capabilitiesOf } from "@/lib/access/capabilities";
import { loadAccessScope, type AccessScope } from "@/lib/access/boards";
import type { ConfigOp } from "@/lib/changesets/ops";
import type { ProposalView } from "@/lib/changesets/proposals";
import { loadGraph, type Graph } from "@/lib/core/computed/graph";
import { loadTypeDefs } from "@/lib/core/defs";
import { isDomainError } from "@/lib/core/errors";
import { isComputed } from "@/lib/core/fields/registry";
import type { Condition } from "@/lib/core/query/ast";
import type { FieldDef, Id, ObjectTypeDef } from "@/lib/core/types";
import { one, rows, type Tx } from "@/lib/db/tx";
import { isExternalTarget, type StoredPolicy } from "@/lib/core/approvals/policy";
import { emailTemplate } from "@/lib/inbound/endpoints";
import type { ActionT, AutomationDefinitionT } from "@/lib/automations/contract";
import { splitPath, templatePaths } from "@/lib/automations/engine/expr";
import { resolveDefinition } from "@/lib/automations/engine/publish";
import { EMAIL_LOOKUP_REFUSED } from "@/lib/automations/engine/payload";
import { aiMode } from "@/lib/ai/mode";
import { aiExternalSendOptedIn, loadAiSettings } from "@/lib/ai/settings";
import { UPDATES_INPUT } from "@/lib/ai/step/prompt";
import { readsAiColumn } from "@/lib/ai/columns/read";
import { aiInputWords } from "./describe";
import { describeDefinition, type Description } from "./describe";
import { conditionFields, definitionOf, readableIds, scopeBoardsOf, visibleAutomation, visibleAutomationIds } from "./visible";

/**
 * The review lists every CROSS-AUDIENCE flow an automation creates and every value sent out of the
 * workspace. Audience is judged by board, so the list errs towards showing a flow, never hiding one.
 * Anything copied from an inbound webhook or email is flagged as unverified outside data.
 * Computed for the READER: boards they can't read are named "a board you can't see" and runs they can't
 * see aren't counted.
 */
export interface Flow {
  kind: "copy" | "send" | "branch" | "condition" | "inbound" | "ai";
  /** A field key, or `trigger.<key>` for inbound data. */
  value: string;
  from: string;
  to: string;
  crossAudience: boolean;
  /** Unverified outside data. */
  unverified?: boolean;
  text: string;
  /**
   * `leaves`: the step's data goes to the provider (always), or, on a later send, AI text leaves the
   * workspace.
   */
  ai?: { step: string; task: string; tier: string; inputs: string[]; provider: string; target: string; leg: "provider" | "target" | "send" };
}
export interface PolicyPin { policy: string; pinned: number; current: number; text: string }
export interface AutomationReview {
  op: string;
  key: string;
  name: string;
  typeName: string;
  before: Description | null;
  after: Description | null;
  diff: { added: string[]; removed: string[] };
  scope: { boards: string[]; hidden: number };
  /** The other boards it is (or will be) granted, a for_each's `over.board` included. */
  targets: { boards: string[]; hidden: number };
  flows: Flow[];
  pins: PolicyPin[];
  liveRuns: Array<{ version: number; running: number; waiting: number }>;
  /** `externalSend` is the automation's opt-in now (null for one not yet published). */
  ai: { steps: number; sendsAiText: boolean; externalSend: boolean | null; destination: string } | null;
  error?: string;
}

const HIDDEN_BOARD = "a board you can't see";

interface Ctx {
  tx: Tx; reader: Actor; scope: AccessScope; graph: Graph;
  boards: Map<Id, { name: string; objectTypeId: Id; visibility: string }>;
  types: Map<Id, ObjectTypeDef>;
  /** Board → the fields its portal shows clients. */
  portal: Map<Id, Set<Id>>;
  /** Fields an AI step of a visible automation writes. */
  aiTargets?: Set<string>;
}

async function ctxFor(tx: Tx, reader: Actor): Promise<Ctx> {
  const scope = await loadAccessScope(tx, reader);
  const b = await rows<{ id: Id; name: string; object_type_id: Id; visibility: string }>(tx, sql`
    SELECT id, name, object_type_id, visibility FROM board WHERE workspace_id = ${reader.principal.workspaceId} AND archived_at IS NULL`);
  const portal = await rows<{ board_id: Id; fields: Id[] }>(tx, sql`
    SELECT board_id, exposed_field_ids AS fields FROM board_portal WHERE workspace_id = ${reader.principal.workspaceId} AND enabled`);
  return {
    tx, reader, scope, graph: await loadGraph(tx, reader.principal.workspaceId),
    boards: new Map(b.map((x) => [x.id, { name: x.name, objectTypeId: x.object_type_id, visibility: x.visibility }])), types: new Map(),
    portal: new Map(portal.map((p) => [p.board_id, new Set(p.fields ?? [])])),
  };
}

/**
 * Clients are an audience of their own: a value written into a field the portal shows reaches them, so the
 * flow is always listed.
 */
function portalDest(c: Ctx, typeDefs: ObjectTypeDef | undefined, boards: Iterable<Id>, fieldKey: string): boolean {
  const f = typeDefs?.fields.find((x) => x.key === fieldKey);
  return !!f && [...boards].some((b) => c.portal.get(b)?.has(f.id));
}
const CLIENTS = " (shown to clients in the portal)";

async function typeOf(c: Ctx, id: Id): Promise<ObjectTypeDef> {
  if (!c.types.has(id)) c.types.set(id, await loadTypeDefs(c.tx, id));
  return c.types.get(id)!;
}

const boardName = (c: Ctx, id: Id) => (c.scope.grants.has(id) ? c.boards.get(id)?.name ?? HIDDEN_BOARD : HIDDEN_BOARD);
const namesOf = (c: Ctx, ids: Iterable<Id>) => {
  const names = [...new Set([...ids].map((b) => boardName(c, b)))];
  return names.length ? names.join(", ") : "no board";
};
/** Only boards the READER can read: the list never hints at another. */
const boardsOfType = (c: Ctx, typeId: Id) => [...c.boards.entries()].filter(([id, b]) => b.objectTypeId === typeId && c.scope.grants.has(id)).map(([id]) => id);

/** Where a field's value comes from: its own boards, or (calculated) the boards of every type it reads. */
function sourceBoards(c: Ctx, f: FieldDef, own: Id[]): { boards: Set<Id>; computed: boolean } {
  if (!isComputed(f)) return { boards: new Set(own), computed: false };
  const types = c.graph.nodes.get(f.id)?.naturalTypes ?? [];
  const boards = new Set<Id>();
  for (const t of types) for (const b of t === f.objectTypeId ? own : boardsOfType(c, t)) boards.add(b);
  return { boards, computed: true };
}

interface Dest { label: string; boards: Set<Id> | null; portal?: boolean }

const quote = (s: string) => `“${s}”`;

export function aiProviderWords(): string {
  const m = aiMode();
  return m === "gateway" ? "Foxden Admin's AI gateway" : m === "direct" ? "Anthropic (this server's API key)" : "the AI provider (AI is off on this server)";
}

async function flowsOf(c: Ctx, def: AutomationDefinitionT, defs: ObjectTypeDef, allScope: Id[]): Promise<Flow[]> {
  const out: Flow[] = [];
  const scope = allScope.filter((b) => c.scope.grants.has(b));
  const inbound = ["webhook.received", "email.received", "suite.event"].includes(def.trigger.kind);
  const seen = new Set<string>();
  const add = (f: Flow) => { const k = `${f.kind}|${f.value}|${f.to}`; if (!seen.has(k)) { seen.add(k); out.push(f); } };

  const inboundFrom = def.trigger.kind === "email.received" ? "an inbound email" : def.trigger.kind === "webhook.received" ? "an inbound webhook call" : "a suite event";
  // `as` to host.
  const hosts = new Map<string, string>();
  for (const a of def.actions) if (a.kind === "call_webhook" && a.as) { let h = a.url; try { h = new URL(a.url).host; } catch { } hosts.set(a.as, h); }
  // By name, with the field it writes (a later send reading it carries AI text).
  const aiNames = new Set<string>();
  const aiFields = new Map<string, string>();
  for (const a of def.actions) if (a.kind === "ai_step") { aiNames.add(a.as); if ("field" in a.output) aiFields.set(a.output.field, a.as); }
  // A field ANY automation's AI step writes carries the mark, so a send that reads it needs the opt-in too.
  // Only automations the reader can see are asked.
  const elsewhere = await aiTargetsOf(c);
  const aiWriter = (on: ObjectTypeDef, key: string, head: string): string | undefined =>
    (head === "record" ? aiFields.get(key) : undefined) ?? (elsewhere.has(`${on.id}:${key}`) ? "" : undefined);
  const provider = aiProviderWords();
  let payloadItem = false;
  // A value read from `subject` (fields on its boards) flowing to `dest`.
  const reads = (paths: string[], subject: ObjectTypeDef, itemType: ObjectTypeDef | null, subjectBoards: Id[], dest: Dest, verb: "copy" | "send") => {
    for (const p of paths) {
      const [head, key] = splitPath(p);
      // Outside data that isn't the trigger's own fields: a list item of the event, a webhook's answer.
      if (head === "item" && payloadItem && key) {
        add({ kind: "inbound", value: p, from: inboundFrom, to: dest.label, crossAudience: true, unverified: true,
          text: `${verb === "copy" ? "Copies" : "Sends"} an item of the event's list (\`${p}\`, unverified: it comes from outside) into ${dest.label}` });
        continue;
      }
      if (head.startsWith("step.") && key && aiNames.has(head.slice(5))) {
        const step = head.slice(5);
        const leaves = verb === "send" && dest.boards === null;
        add({ kind: "ai", value: p, from: `the AI step ${quote(step)}`, to: dest.label, crossAudience: true, unverified: true,
          text: `${verb === "copy" ? "Copies" : "Sends"} the answer of the AI step ${quote(step)} (\`${p}\`, model output) to ${dest.label}${leaves ? ": only with this automation's external-send opt-in and an evaluated model" : ""}`,
          ...(leaves ? { ai: { step, task: "", tier: "", inputs: [], provider, target: dest.label, leg: "send" as const } } : {}) });
        continue;
      }
      if (head.startsWith("step.") && key) {
        const host = hosts.get(head.slice(5)) ?? "an outside address";
        add({ kind: "inbound", value: p, from: `the answer of ${host}`, to: dest.label, crossAudience: true, unverified: true,
          text: `${verb === "copy" ? "Copies" : "Sends"} the answer of ${host} (\`${p}\`, outside data) into ${dest.label}` });
        continue;
      }
      if (head === "trigger" && inbound && key && key !== "kind") {
        const sender = key === "from" || key === "from_name";
        add({
          kind: "inbound", value: p, from: inboundFrom,
          to: dest.label, crossAudience: true, unverified: true,
          text: `${verb === "copy" ? "Copies" : "Sends"} ${sender ? "the inbound sender" : "inbound data"} (\`${p}\`, unverified: ${sender ? "anyone can claim any sender" : "it comes from outside"}) into ${dest.label}`,
        });
        continue;
      }
      const on = head === "record" ? subject : head === "item" ? itemType : null;
      const f = on && key ? on.fields.find((x) => x.key === key) : undefined;
      const attr = !!key && ["id", "title", "number", "display_id", "board"].includes(key);
      if (!on || (!f && !attr)) continue;
      const own = head === "item" && itemType ? boardsOfType(c, itemType.id) : subjectBoards;
      const src = f ? sourceBoards(c, f, own) : { boards: new Set(own), computed: false };
      const cross = dest.portal || dest.boards === null || [...src.boards].some((b) => !dest.boards!.has(b));
      if (!cross) continue;
      const from = src.computed ? `calculated from ${namesOf(c, src.boards)}` : `from ${namesOf(c, src.boards)}`;
      // A field an AI step writes, an AI column's value and anything computed from one all need the opt-in when
      // they leave.
      const aiWrote = key ? aiWriter(on, key, head) : undefined;
      const aiColumn = f ? readsAiColumn(c.graph, f.id) : false;
      const leaves = verb === "send" && dest.boards === null && (aiWrote !== undefined || aiColumn);
      const who = aiWrote ? `the AI step ${quote(aiWrote)} writes it`
        : aiColumn ? (f!.type === "ai" ? "it is an AI column" : "it is calculated from an AI column")
        : "an AI step of another automation writes it";
      add({ kind: verb, value: key!, from, to: dest.label, crossAudience: true,
        text: `${verb === "copy" ? "Copies" : "Sends"} \`${key}\` (${from}) to ${dest.label}${leaves ? `: ${who}, so this needs the external-send opt-in and an evaluated model` : ""}`,
        ...(leaves ? { ai: { step: aiWrote ?? "", task: "", tier: "", inputs: [], provider, target: dest.label, leg: "send" as const } } : {}) });
    }
  };
  const templatePathsOf = (v: unknown): string[] => { try { return typeof v === "string" ? templatePaths(v) : []; } catch { return []; } };

  const decides = (cond: Condition, on: ObjectTypeDef, own: Id[], kind: "branch" | "condition") => {
    for (const { defs: d, field } of conditionFields(cond, on, (id) => c.types.get(id))) {
      const ownBoards = d.id === on.id ? own : boardsOfType(c, d.id);
      const src = sourceBoards(c, field, ownBoards);
      const foreign = [...src.boards].filter((b) => !own.includes(b));
      if (!foreign.length) continue;
      const from = src.computed ? `calculated from ${namesOf(c, src.boards)}` : `on ${namesOf(c, foreign)}`;
      add({ kind, value: field.key, from, to: `what this automation does on ${namesOf(c, own)}`, crossAudience: true,
        text: `${kind === "branch" ? "Branches" : "Runs only"} on \`${field.key}\` (${from})` });
    }
  };
  for (const t of def.trigger.kind === "record.field_matches" ? [def.trigger.where as Condition] : []) decides(t, defs, scope, "condition");
  if (def.conditions) decides(def.conditions as Condition, defs, scope, "condition");

  const visit = async (a: ActionT, item: ObjectTypeDef | null) => {
    const subjectBoards = item ? boardsOfType(c, item.id) : scope;
    const toBoard = (b: Id, what: string): Dest => ({ label: `${what} on ${boardName(c, b)}`, boards: new Set([b]) });
    switch (a.kind) {
      case "set_field": {
        const linked = a.target === "linked" && item;
        const on = linked ? boardsOfType(c, item!.id) : scope;
        const portal = portalDest(c, linked ? item! : defs, on, a.field);
        const d: Dest = { label: `\`${a.field}\` on ${namesOf(c, on)}${portal ? CLIENTS : ""}`, boards: new Set(on), portal };
        reads(templatePathsOf(a.value), defs, item, scope, d, "copy");
        break;
      }
      case "create_record": case "create_linked_record":
      case "create_from_rows": {
        const fields = a.kind === "create_from_rows" ? a.mapping : a.fields;
        const target = c.boards.get(a.board);
        const tdefs = target ? await typeOf(c, target.objectTypeId) : undefined;
        for (const [k, v] of Object.entries(fields)) {
          const d = toBoard(a.board, "a new record");
          const portal = portalDest(c, tdefs, [a.board], k);
          reads(templatePathsOf(v), defs, item, scope, portal ? { ...d, label: `${d.label}${CLIENTS}`, portal } : d, "copy");
        }
        break;
      }
      case "create_checklist":
        for (const v of a.items) reads(templatePathsOf(v), defs, item, scope, { label: `checklist items on ${namesOf(c, subjectBoards)}`, boards: new Set(subjectBoards) }, "copy");
        break;
      case "notify":
        reads(templatePathsOf(a.message), defs, item, scope, a.channel === "email"
          ? { label: "an email (it leaves the workspace)", boards: null }
          : { label: "an in-app notification (sent only to people who can read the record)", boards: new Set(scope) }, a.channel === "email" ? "send" : "copy");
        break;
      case "send_email": {
        const t = await emailTemplate(c.tx, c.reader.principal.workspaceId, a.template);
        const d = { label: `an email to the address in \`${a.to}\` (it leaves the workspace)`, boards: null };
        for (const v of [t?.subject, t?.body]) reads(templatePathsOf(v), defs, item, scope, d, "send");
        break;
      }
      case "call_webhook": {
        let host = a.url;
        try { host = new URL(a.url).host; } catch { }
        for (const v of Object.values(a.body ?? {})) reads(templatePathsOf(v), defs, item, scope, { label: `the outside address ${host}`, boards: null }, "send");
        if (!a.body || !Object.keys(a.body).length) add({ kind: "send", value: "record", from: `from ${namesOf(c, subjectBoards)}`, to: `the outside address ${host}`, crossAudience: true, text: `Calls ${host} outside the workspace` });
        break;
      }
      case "request_approval": {
        // An outside approver is asked by email, which names the record: the version pinned, and the one other
        // boards use.
        const versions = await rows<{ definition: Pick<StoredPolicy, "steps"> }>(c.tx, sql`
          SELECT v.definition FROM approval_policy p JOIN approval_policy_version v ON v.policy_id = p.id AND v.version IN (p.current_version, ${a.policyVersion ?? 0})
          WHERE p.id = ${a.policy}::uuid`);
        for (const t of versions.flatMap((v) => v.definition.steps).flatMap((s) => s.approvers).filter(isExternalTarget)) {
          const to = t.by === "email" ? t.address : "the record's client contacts";
          add({ kind: "send", value: "the record's ID and title", from: `from ${namesOf(c, subjectBoards)}`, to, crossAudience: true,
            text: `Emails the record's ID and title (from ${namesOf(c, subjectBoards)}) to ${to}, who is asked to approve it (it leaves the workspace)`.replace("contacts, who is", "contacts, who are") });
        }
        break;
      }
      case "move_board": case "duplicate":
        if (a.board && !scope.includes(a.board)) add({ kind: "copy", value: "the whole record", from: `from ${namesOf(c, subjectBoards)}`, to: boardName(c, a.board), crossAudience: true,
          text: `${a.kind === "move_board" ? "Moves" : "Copies"} the whole record to ${boardName(c, a.board)}` });
        break;
      case "branch":
        decides(a.if as Condition, defs, scope, "branch");
        for (const x of [...a.then, ...a.else]) await visit(x as ActionT, item);
        break;
      case "find_record": {
        const key = /trigger\.([a-z0-9_]+)/.exec(a.equals)?.[1] ?? a.equals;
        // An email never picks the record (a version from before it fails at this step).
        if (def.trigger.kind === "email.received") {
          add({ kind: "inbound", value: `trigger.${key}`, from: inboundFrom, to: "nothing: refused", crossAudience: false, unverified: true,
            text: `Refused: ${EMAIL_LOOKUP_REFUSED} Its runs fail at this step without looking anything up.` });
          break;
        }
        add({ kind: "inbound", value: `trigger.${key}`, from: inboundFrom, to: `which record on ${namesOf(c, scope)} it acts on`, crossAudience: true, unverified: true,
          text: `Picks the record it acts on (on ${namesOf(c, scope)}) by \`${a.field}\` = \`trigger.${key}\` (unverified: whoever can send this event chooses among the records on these boards; it can't reach any other board)` });
        // The event's own values, on a record nobody has seen yet: `reads` says where each goes.
        if (a.orCreate) for (const v of [a.equals, ...Object.values(a.orCreate.fields)]) reads(templatePathsOf(v), defs, item, scope, toBoard(a.orCreate.board, "a new record"), "copy");
        break;
      }
      case "for_each": {
        let it: ObjectTypeDef | null = null;
        if ("trigger" in a.over) {
          payloadItem = true;
          for (const x of a.do) await visit(x as ActionT, null);
          payloadItem = false;
          break;
        }
        if ("link" in a.over) {
          const lf = defs.fields.find((f) => f.key === (a.over as { link: string }).link);
          if (lf?.options.targetObjectTypeId) it = await typeOf(c, lf.options.targetObjectTypeId);
          if (it && a.where) decides(a.where as Condition, it, boardsOfType(c, it.id), "condition");
        }
        for (const x of a.do) await visit(x as ActionT, it);
        break;
      }
      case "wait_for":
        for (const x of a.onTimeout) await visit(x as ActionT, item);
        break;
      case "ai_step": {
        const inputs = a.inputs.map((i) => (i.trim() === UPDATES_INPUT ? "the latest updates" : aiInputWords(i, defs)));
        const named = (k: string) => defs.fields.find((f) => f.key === k)?.name ?? k;
        // A flow from staff to clients: `{{updates.recent}}` alone carries internal comments.
        const toClients = "field" in a.output && portalDest(c, defs, scope, a.output.field);
        const target = "field" in a.output ? `${named(a.output.field)} on ${namesOf(c, scope)}${toClients ? CLIENTS : ""}`
          : a.output.draft === "comment" ? `A comment marked AI draft on ${namesOf(c, scope)}`
          : `An email to ${named(a.output.to)}, held for a person to send`;
        const leg = { step: a.as, task: a.task, tier: a.tier ?? "fast", inputs, provider, target };
        // A calculated input brings its source boards' data too.
        const read = new Set<Id>(scope);
        for (const i of a.inputs) for (const p of templatePathsOf(i)) {
          const [h, k] = splitPath(p);
          const f = h === "record" && k ? defs.fields.find((x) => x.key === k) : undefined;
          if (f && isComputed(f)) for (const b of sourceBoards(c, f, scope).boards) read.add(b);
        }
        add({ kind: "ai", value: a.as, from: `from ${namesOf(c, read)}`, to: provider, crossAudience: true,
          text: `Sends ${inputs.join(", ")} (from ${namesOf(c, read)}) to ${provider} for the AI step ${quote(a.as)}`, ai: { ...leg, leg: "provider" } });
        add({ kind: "ai", value: `${a.as}:target`, from: `the AI step ${quote(a.as)}`, to: target, crossAudience: toClients,
          text: `Writes the answer of the AI step ${quote(a.as)} (model output, read from ${inputs.join(", ")}) into ${target}`
            + (toClients ? ": clients see it only when an evaluated model wrote it or a person has edited it" : ""), ai: { ...leg, leg: "target" } });
        break;
      }
    }
  };
  for (const f of defs.fields) if (f.options.targetObjectTypeId) await typeOf(c, f.options.targetObjectTypeId);
  for (const a of def.actions) await visit(a, null);
  return out;
}

/** `${typeId}:${fieldKey}`, over live automations the reader can see. Loaded once per review. */
async function aiTargetsOf(c: Ctx): Promise<Set<string>> {
  if (c.aiTargets) return c.aiTargets;
  const visible = await visibleAutomationIds(c.tx, c.scope);
  const out = new Set<string>();
  if (visible.size) {
    for (const r of await rows<{ object_type_id: Id; definition: AutomationDefinitionT }>(c.tx, sql`
      SELECT a.object_type_id, v.definition FROM automation a JOIN automation_version v ON v.automation_id = a.id AND v.version = a.current_version
      WHERE a.archived_at IS NULL AND a.id = ANY(ARRAY[${sql.join([...visible].map((x) => sql`${x}`), sql`, `)}]::uuid[])`)) {
      for (const a of r.definition.actions) if (a.kind === "ai_step" && "field" in a.output) out.add(`${r.object_type_id}:${a.output.field}`);
    }
  }
  c.aiTargets = out;
  return out;
}

/** Private boards keep an older policy version until their owner re-approves. */
async function pinsOf(c: Ctx, def: AutomationDefinitionT): Promise<PolicyPin[]> {
  const out: PolicyPin[] = [];
  const walk = async (list: ActionT[]) => {
    for (const a of list) {
      if (a.kind === "request_approval" && a.policyVersion) {
        const p = await one<{ name: string; current_version: number }>(c.tx, sql`SELECT name, current_version FROM approval_policy WHERE id = ${a.policy}::uuid`);
        if (p && p.current_version !== a.policyVersion) out.push({
          policy: p.name, pinned: a.policyVersion, current: p.current_version,
          text: `Uses approval policy ${p.name} version ${a.policyVersion}; the current version is ${p.current_version}. On a private board it stays on version ${a.policyVersion} until the board's owner approves a new version of this automation.`,
        });
      }
      if (a.kind === "branch") { await walk(a.then as ActionT[]); await walk(a.else as ActionT[]); }
      if (a.kind === "for_each") await walk(a.do as ActionT[]);
      if (a.kind === "wait_for") await walk(a.onTimeout as ActionT[]);
    }
  };
  await walk(def.actions);
  return out;
}

/** Counts only runs the reader can see. */
async function liveRunsOf(c: Ctx, automationId: Id): Promise<AutomationReview["liveRuns"]> {
  const live = await rows<{ version: number; state: string; record_id: Id | null }>(c.tx, sql`
    SELECT version, state, record_id FROM automation_run WHERE automation_id = ${automationId} AND state IN ('running','waiting') LIMIT 2000`);
  const readable = await readableIds(c.tx, c.reader, live.flatMap((r) => (r.record_id ? [r.record_id] : [])));
  const admin = capabilitiesOf(c.reader).has("config.approve");
  const by = new Map<number, { version: number; running: number; waiting: number }>();
  for (const r of live) {
    if (r.record_id ? !readable.has(r.record_id) : !admin) continue;
    const x = by.get(r.version) ?? { version: r.version, running: 0, waiting: 0 };
    if (r.state === "running") x.running++; else x.waiting++;
    by.set(r.version, x);
  }
  return [...by.values()].sort((a, b) => a.version - b.version);
}

function describe(c: Ctx, def: AutomationDefinitionT, defs: ObjectTypeDef, names: Map<Id, string>): Description {
  return describeDefinition(def, { defs, lookup: (id) => c.types.get(id), boardName: (id) => boardName(c, id), names: (id) => names.get(id) });
}

async function namesFor(tx: Tx, ws: Id): Promise<Map<Id, string>> {
  const r = await rows<{ id: Id; name: string }>(tx, sql`
    SELECT id, name FROM approval_policy WHERE workspace_id = ${ws}
    UNION ALL SELECT id, name FROM sla_policy WHERE workspace_id = ${ws}
    UNION ALL SELECT id, name FROM document_template WHERE workspace_id = ${ws}
    UNION ALL SELECT id, name FROM email_template WHERE workspace_id = ${ws}
    UNION ALL SELECT id, name FROM principal WHERE workspace_id = ${ws} AND kind IN ('member','guest','agent')`);
  return new Map(r.map((x) => [x.id, x.name]));
}

const lines = (d: Description | null) => (d ? [d.trigger, ...(d.conditions ? [`Only if ${d.conditions}`] : []), ...d.actions.map((a) => `${"  ".repeat(a.depth)}${a.text}`)] : []);

async function reviewOne(c: Ctx, op: ConfigOp, names: Map<Id, string>): Promise<AutomationReview | null> {
  const ws = c.reader.principal.workspaceId;
  if (op.op !== "create_automation" && op.op !== "update_automation" && op.op !== "archive_automation" && op.op !== "restore_automation" && op.op !== "cancel_automation_runs") return null;
  const key = op.op === "cancel_automation_runs" ? op.automation : op.key;
  const existing = await one<{ id: Id; name: string; object_type_id: Id; current_version: number }>(c.tx, sql`
    SELECT id, name, object_type_id, current_version FROM automation WHERE workspace_id = ${ws} AND key = ${key}`);
  const typeId = op.op === "create_automation"
    ? (await one<{ id: Id }>(c.tx, sql`SELECT id FROM object_type WHERE workspace_id = ${ws} AND key = ${op.objectType}`))?.id
    : existing?.object_type_id;
  const name = op.op === "create_automation" ? op.name : op.op === "update_automation" && op.set.name ? op.set.name : existing?.name ?? key;
  const base: AutomationReview = {
    op: op.op, key, name, typeName: "", before: null, after: null, diff: { added: [], removed: [] }, scope: { boards: [], hidden: 0 }, targets: { boards: [], hidden: 0 },
    flows: [], pins: [], liveRuns: [], ai: null,
  };
  if (!typeId) return { ...base, error: "Its record type doesn't exist." };
  const defs = await typeOf(c, typeId);
  base.typeName = defs.name;
  for (const f of defs.fields) if (f.options.targetObjectTypeId) await typeOf(c, f.options.targetObjectTypeId);

  // Scope: the named boards, the automation's current ones, or every non-private board of the type.
  const named = op.op === "create_automation" ? op.boards : op.op === "update_automation" ? op.set.boards : undefined;
  let scope: Id[];
  if (named) scope = (await rows<{ id: Id }>(c.tx, sql`SELECT id FROM board WHERE workspace_id = ${ws} AND key = ANY(ARRAY[${sql.join(named.map((k) => sql`${k}`), sql`, `)}]::text[])`)).map((x) => x.id);
  else if (existing) scope = await scopeBoardsOf(c.tx, existing.id);
  else scope = boardsOfType(c, typeId).filter((b) => c.boards.get(b)!.visibility !== "private");
  base.scope = { boards: scope.filter((b) => c.scope.grants.has(b)).map((b) => boardName(c, b)), hidden: scope.filter((b) => !c.scope.grants.has(b)).length };

  let targets: Id[] = existing
    ? (await rows<{ board_id: Id }>(c.tx, sql`SELECT board_id FROM automation_grant WHERE automation_id = ${existing.id} AND NOT scope`)).map((x) => x.board_id)
    : [];
  if (existing) {
    const cur = await definitionOf(c.tx, existing.id, existing.current_version);
    base.before = describe(c, cur, defs, names);
    base.liveRuns = await liveRunsOf(c, existing.id);
    if (op.op !== "create_automation" && !(op.op === "update_automation" && op.set.definition !== undefined)) {
      base.flows = await flowsOf(c, cur, defs, scope);
      base.pins = await pinsOf(c, cur);
    }
  }
  const raw = op.op === "create_automation" ? op.definition : op.op === "update_automation" ? op.set.definition : undefined;
  if (raw !== undefined) {
    let resolved: AutomationDefinitionT;
    try {
      const res = await resolveDefinition(c.tx, ws, defs, raw);
      resolved = res.definition;
      targets = [...res.refs.boards].filter((b) => !scope.includes(b));
    } catch (e) {
      if (!isDomainError(e)) throw e;
      const issues = (e.details?.issues as Array<{ message: string }> | undefined) ?? [];
      return { ...base, error: issues[0]?.message ?? e.message };
    }
    base.after = describe(c, resolved, defs, names);
    base.flows = await flowsOf(c, resolved, defs, scope);
    base.pins = await pinsOf(c, resolved);
  }
  base.targets = { boards: targets.filter((b) => c.scope.grants.has(b)).map((b) => boardName(c, b)), hidden: targets.filter((b) => !c.scope.grants.has(b)).length };
  // The AI steps of what it will (or does) do, and the external-send opt-in as it stands.
  const shown = base.after ?? base.before;
  const aiSteps = shown?.actions.filter((x) => x.kind === "ai_step").length ?? 0;
  // A send of any AI-written value needs the opt-in, so an automation that sends gets the AI card whenever
  // AI is on or AI-written values exist.
  const sends = shown?.actions.some((x) => x.kind === "send_email" || x.kind === "call_webhook") ?? false;
  const aiAround = sends && ((await loadAiSettings(c.tx, ws)).enabled || !!(await one(c.tx, sql`SELECT 1 FROM ai_value_mark WHERE workspace_id = ${ws} LIMIT 1`)));
  if (aiSteps || base.flows.some((f) => f.ai?.leg === "send") || aiAround) {
    base.ai = {
      steps: aiSteps, sendsAiText: base.flows.some((f) => f.ai?.leg === "send"),
      externalSend: existing ? await aiExternalSendOptedIn(c.tx, existing.id) : null, destination: aiProviderWords(),
    };
  }
  const before = lines(base.before);
  const after = base.after ? lines(base.after) : op.op === "archive_automation" ? [] : before;
  base.diff = { added: after.filter((l) => !before.includes(l)), removed: before.filter((l) => !after.includes(l)) };
  return base;
}

export async function reviewProposalAutomations(tx: Tx, reader: Actor, p: Pick<ProposalView, "operations">): Promise<AutomationReview[]> {
  const c = await ctxFor(tx, reader);
  const names = await namesFor(tx, reader.principal.workspaceId);
  const out: AutomationReview[] = [];
  for (const op of p.operations) {
    const r = await reviewOne(c, op, names);
    if (r) out.push(r);
  }
  return out;
}

/** `not_found` if hidden. */
export async function reviewAutomation(tx: Tx, reader: Actor, keyOrId: string): Promise<AutomationReview> {
  const a = await visibleAutomation(tx, reader, keyOrId);
  const c = await ctxFor(tx, reader);
  const names = await namesFor(tx, reader.principal.workspaceId);
  return (await reviewOne(c, { op: "restore_automation", key: a.key }, names))!;
}

/**
 * Automations on private boards that request this policy; each stays on the version it pins until the
 * board's owner approves a new one. Ones the reader can't see aren't mentioned, not even counted.
 */
export async function policyPinsFor(tx: Tx, reader: Actor, policyKey: string): Promise<Array<{ automation: string; version: number; boards: string[] }>> {
  const c = await ctxFor(tx, reader);
  const p = await one<{ id: Id }>(tx, sql`SELECT id FROM approval_policy WHERE workspace_id = ${reader.principal.workspaceId} AND key = ${policyKey}`);
  if (!p) return [];
  const visible = await visibleAutomationIds(tx, c.scope);
  const r = await rows<{ id: Id; key: string; definition: AutomationDefinitionT }>(tx, sql`
    SELECT a.id, a.key, v.definition FROM automation a JOIN automation_version v ON v.automation_id = a.id AND v.version = a.current_version
    WHERE a.workspace_id = ${reader.principal.workspaceId} AND a.archived_at IS NULL ORDER BY a.key`);
  const out: Array<{ automation: string; version: number; boards: string[] }> = [];
  for (const a of r) {
    if (!visible.has(a.id)) continue;
    const pins: number[] = [];
    const walk = (list: ActionT[]) => {
      for (const x of list) {
        if (x.kind === "request_approval" && x.policy === p.id && x.policyVersion) pins.push(x.policyVersion);
        if (x.kind === "branch") { walk(x.then as ActionT[]); walk(x.else as ActionT[]); }
        if (x.kind === "for_each") walk(x.do as ActionT[]);
        if (x.kind === "wait_for") walk(x.onTimeout as ActionT[]);
      }
    };
    walk(a.definition.actions);
    const privateBoards = (await scopeBoardsOf(tx, a.id)).filter((b) => c.boards.get(b)?.visibility === "private" && c.scope.grants.has(b));
    if (pins.length && privateBoards.length) out.push({ automation: a.key, version: Math.min(...pins), boards: privateBoards.map((b) => boardName(c, b)) });
  }
  return out;
}
