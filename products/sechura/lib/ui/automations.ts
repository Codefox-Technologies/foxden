/** Pure and client-side. It only composes: resolveDefinition / proposeChanges validate every definition. */
import { currencyDigits } from "@/components/fields/format";
import { readNumber } from "@/lib/core/fields/units";
import { RECORD_STEPS, RECORDLESS_TRIGGERS } from "@/lib/automations/record-steps";

export type Json = Record<string, unknown>;

export interface DraftCondition { field: string; op: string; value: string }

export interface Draft {
  mode: "create" | "update";
  key: string;
  name: string;
  objectType: string;
  /** Board keys it acts on; empty = every non-private board of the type. */
  boards: string[];
  trigger: Json;
  match: "all" | "any";
  conditions: DraftCondition[];
  /** Nested, linked or event conditions: kept as is. */
  customCondition: unknown;
  actions: Json[];
}

export interface FieldInfo { key: string; name: string; type: string; unique?: boolean; choices?: Array<{ id: string; label: string }>; stages?: Array<{ id: string; key: string; label: string }>; main?: true; currency?: string }

/** The main status by default; null when the type has only one status field. */
export function stageFieldDefault(fields: FieldInfo[]): string | undefined {
  const statuses = fields.filter((f) => f.stages);
  return statuses.length > 1 ? (statuses.find((f) => f.main) ?? statuses[0])!.key : undefined;
}
/** The named status field's, else every status field's. */
export function stagesFor(fields: FieldInfo[], field: unknown): Array<{ id: string; key: string; label: string }> {
  return fields.filter((f) => f.stages && (!field || f.key === field)).flatMap((f) => f.stages ?? []);
}

export const TRIGGERS: Array<{ group: string; kinds: Array<[string, string]> }> = [
  { group: "When a record…", kinds: [
    ["record.created", "is created"], ["record.updated", "changes"], ["record.stage_changed", "moves stage"],
    ["record.field_matches", "comes to match a condition"], ["record.idle", "has had no changes for a while"],
  ] },
  { group: "On a date or schedule", kinds: [["date.reached", "a date field is reached"], ["schedule", "on a schedule"], ["recurrence.due", "a repeating record comes round"]] },
  { group: "Work in progress", kinds: [["time.logged", "time is logged"], ["approval.resolved", "an approval is resolved"], ["sla.warning", "an SLA is close to breaching"], ["sla.breached", "an SLA is breached"]] },
  { group: "From outside", kinds: [["webhook.received", "a webhook call arrives"], ["email.received", "an email arrives"]] },
  { group: "In another app", kinds: [["suite.event", "something happens in another app"]] },
  { group: "By hand", kinds: [["manual", "someone presses a button"]] },
];

/** With the choices its trigger can narrow it by (lib/suite-events/moments.ts). */
export interface SuiteEventOption {
  source: string; event: string;
  label: string;
  filters: Array<{ key: string; label: string; any: string; choices?: Array<{ value: string | boolean; label: string }> }>;
}
/** `fennec.deal.stage_changed`. */
export const suiteEventId = (t: { source?: unknown; event?: unknown }): string => `${String(t.source ?? "")}.${String(t.event ?? "")}`;
/** Its `only` starts empty. */
export const suiteTrigger = (o: Pick<SuiteEventOption, "source" | "event">): Json => ({ kind: "suite.event", source: o.source, event: o.event });
/** Cleared by an empty value; an empty `only` is left out. */
export function withOnly(trigger: Json, key: string, value: string | boolean | undefined): Json {
  const { only: was, ...rest } = trigger;
  const only = { ...(was as Json | undefined) };
  if (value === undefined || value === "") delete only[key];
  else only[key] = value;
  return Object.keys(only).length ? { ...rest, only } : rest;
}

/** Anything else (branch, for_each, wait_for…) is kept and edited as JSON. */
export const ACTIONS: Array<[string, string]> = [
  ["set_field", "Set a field"], ["clear_field", "Clear a field"], ["move_stage", "Move to a stage"], ["assign", "Assign someone"],
  ["notify", "Notify people"], ["create_linked_record", "Create a linked record"], ["create_record", "Create a record"],
  ["create_checklist", "Add a checklist"], ["send_email", "Send an email"], ["call_webhook", "Call a webhook"],
  ["request_approval", "Ask for approval"], ["render_document", "Make a document"], ["wait", "Wait"], ["archive", "Archive the record"],
  ["find_record", "Find the record the event is about"], ["ai_step", "Ask AI"],
];
export const EDITABLE_ACTIONS = new Set(ACTIONS.map(([k]) => k));
/** Edited as JSON, from a template. */
export const MORE_ACTIONS: Array<[string, string]> = [["for_each_event", "For each item in the event's list"]];
/**
 * Finding the record and looping an event's list need a webhook or suite event; an email never picks the
 * record. The builder doesn't offer what publishing refuses.
 */
const INBOUND_STEPS = new Set(["find_record", "for_each_event"]);
export function stepsFor(trigger: string): Array<[string, string]> {
  const inbound = trigger === "webhook.received" || trigger === "suite.event";
  // A schedule or an email never has a record: publish refuses a step on it.
  const recordless = RECORDLESS_TRIGGERS.has(trigger);
  return [...ACTIONS, ...MORE_ACTIONS].filter(([k]) => (inbound || !INBOUND_STEPS.has(k)) && !(recordless && (k === "ai_step" || RECORD_STEPS.has(k))));
}
/** Must match lib/automations/engine/publish.ts LOOKUP_TYPES. Only when the field is unique. */
export const LOOKUP_TYPES = new Set(["text", "email", "phone", "url", "number"]);

export const AI_TASKS: Array<[string, string]> = [["summarise", "Summarise"], ["classify", "Classify"], ["extract", "Extract"], ["draft", "Draft"]];
/** Must match lib/ai/step/prompt.ts TARGET_TYPES (a unit test keeps the two equal). */
export const AI_TARGET_TYPES: Readonly<Record<string, readonly string[]>> = {
  summarise: ["text", "long_text"],
  draft: ["text", "long_text"],
  classify: ["select"],
  extract: ["text", "long_text", "number", "currency", "percent", "date", "phone"],
};
export const AI_UPDATES_INPUT = "{{updates.recent}}";

export function aiInputLabel(input: string, fields: FieldInfo[]): string {
  const m = /^\{\{\s*([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)(?:\.([a-z_][a-z0-9_]*))?\s*\}\}$/.exec(input.trim());
  if (!m) return input;
  const [, head, key, sub] = m;
  if (head === "record") return fields.find((f) => f.key === key)?.name ?? key!;
  if (head === "updates") return "Latest updates";
  if (head === "trigger") return `Event: ${key}`;
  if (head === "step") return `Answer “${key}”${sub && sub !== "text" ? ` (${sub})` : ""}`;
  return input;
}

export function aiTargetLabel(output: Json | undefined, fields: FieldInfo[]): string {
  if (!output) return "Nowhere yet";
  if (typeof output.field === "string") return fields.find((f) => f.key === output.field)?.name ?? (output.field || "Pick a field");
  if (output.draft === "comment") return "A comment marked AI draft";
  if (output.draft === "email") return `An email to ${fields.find((f) => f.key === output.to)?.name ?? "…"}, held for a person`;
  return "Nowhere yet";
}

/** `ai`, `ai_2`… */
export function freeStepName(actions: Json[], base = "ai"): string {
  const used = new Set(actions.map((a) => a.as).filter((x): x is string => typeof x === "string"));
  if (!used.has(base)) return base;
  for (let i = 2; ; i++) if (!used.has(`${base}_${i}`)) return `${base}_${i}`;
}

/** Must match engine/payload.ts RESPONSE_TYPES. */
export const RESPONSE_FIELD_TYPES = ["text", "number", "boolean", "date"] as const;

export const OPERATORS: Array<[string, string]> = [
  ["eq", "is"], ["neq", "is not"], ["gt", "is more than"], ["lt", "is less than"], ["contains", "contains"],
  ["is_empty", "is empty"], ["is_not_empty", "is not empty"],
];
export const NO_VALUE = new Set(["is_empty", "is_not_empty"]);

export function keyFromName(name: string): string {
  const k = name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").replace(/^[^a-z]+/, "");
  return (k || "automation").slice(0, 63);
}

/** Stage key / choice label. */
export function editableValue(f: FieldInfo | undefined, v: unknown): string {
  if (v === null || v === undefined) return "";
  if (f?.stages) { const s = f.stages.find((x) => x.id === v || x.key === v); if (s) return s.key; }
  if (f?.choices) { const c = f.choices.find((x) => x.id === v || x.label === v); if (c) return c.label; }
  // Money is held in minor units and typed in major ones.
  if (f?.type === "currency" && typeof v === "number") return String(v / 10 ** currencyDigits(f.currency ?? "GBP"));
  return String(v);
}

/** Numbers and yes/no typed. */
export function typedValue(f: FieldInfo | undefined, v: string): unknown {
  if (!f) return v;
  if (["number", "currency", "percent", "duration", "rating"].includes(f.type) && !v.includes("{{")) {
    const n = readNumber(v);
    if (Number.isFinite(n)) return f.type === "currency" ? Math.round(n * 10 ** currencyDigits(f.currency ?? "GBP")) : n;
  }
  if (f.type === "checkbox") return v === "true" || v === "yes";
  return v;
}

function simpleLeaf(c: unknown, fields: FieldInfo[]): DraftCondition | null {
  if (!c || typeof c !== "object") return null;
  const o = c as { op?: string; left?: { field?: string }; right?: unknown };
  if (!o.op || !o.left?.field || !OPERATORS.some(([k]) => k === o.op)) return null;
  if (o.right !== undefined && (typeof o.right === "object" && o.right !== null)) return null;
  const f = fields.find((x) => x.key === o.left!.field);
  return { field: o.left.field, op: o.op, value: editableValue(f, o.right) };
}

export function draftParts(def: { trigger: Json; conditions?: unknown; actions: Json[] }, fields: FieldInfo[]): Pick<Draft, "trigger" | "match" | "conditions" | "customCondition" | "actions"> {
  let match: "all" | "any" = "all";
  let conditions: DraftCondition[] = [];
  let customCondition: unknown = null;
  const c = def.conditions as Json | undefined;
  if (c) {
    const list = Array.isArray(c.all) ? (match = "all", c.all) : Array.isArray(c.any) ? (match = "any", c.any) : [c];
    const leaves = (list as unknown[]).map((x) => simpleLeaf(x, fields));
    if (leaves.every((x): x is DraftCondition => !!x)) conditions = leaves;
    else customCondition = c;
  }
  const actions = def.actions.map((a) => {
    if (a.kind !== "set_field") return a;
    const f = fields.find((x) => x.key === a.field);
    return typeof a.value === "string" && a.value.includes("{{") ? a : { ...a, value: editableValue(f, a.value) };
  });
  return { trigger: def.trigger, match, conditions, customCondition, actions };
}

export function definitionOf(d: Draft, fields: FieldInfo[]): Json {
  const leaves = d.conditions.filter((c) => c.field && c.op).map((c) => {
    const f = fields.find((x) => x.key === c.field);
    return NO_VALUE.has(c.op) ? { op: c.op, left: { field: c.field } } : { op: c.op, left: { field: c.field }, right: typedValue(f, c.value) };
  });
  const conditions = d.customCondition ?? (leaves.length === 0 ? undefined : leaves.length === 1 ? leaves[0] : { [d.match]: leaves });
  const actions = d.actions.map((a) => {
    if (a.kind !== "set_field") return a;
    const f = fields.find((x) => x.key === a.field);
    return { ...a, value: typedValue(f, String(a.value ?? "")) };
  });
  return { trigger: d.trigger, ...(conditions ? { conditions } : {}), actions };
}

export function opOf(d: Draft, fields: FieldInfo[], previous?: { name: string; boards: string[] }): Json {
  const definition = definitionOf(d, fields);
  if (d.mode === "create") {
    return {
      op: "create_automation", key: d.key, name: d.name, objectType: d.objectType, definition,
      ...(d.boards.length ? { boards: d.boards } : {}),
    };
  }
  const set: Json = { definition };
  if (previous && d.name !== previous.name) set.name = d.name;
  if (previous && d.boards.length && d.boards.join() !== previous.boards.join()) set.boards = d.boards;
  return { op: "update_automation", key: d.key, set };
}

export function newAction(kind: string, fields: FieldInfo[]): Json {
  const first = (pred: (f: FieldInfo) => boolean) => fields.find(pred)?.key ?? "";
  switch (kind) {
    case "set_field": return { kind, field: first((f) => !["status", "link", "formula", "lookup", "rollup", "ai"].includes(f.type)), value: "" };
    case "clear_field": return { kind, field: first((f) => !["status", "link", "formula", "lookup", "rollup", "ai"].includes(f.type)) };
    case "move_stage": {
      const field = stageFieldDefault(fields);
      return { kind, ...(field ? { field } : {}), stage: stagesFor(fields, field)[0]?.key ?? "" };
    }
    case "assign": return { kind, field: first((f) => f.type === "person" || f.type === "people"), to: { by: "user", principal: "" } };
    case "notify": return { kind, channel: "in_app", to: [{ by: "person_field", field: first((f) => f.type === "person" || f.type === "people") }], message: "{{record.display_id}} {{record.title}} needs you" };
    case "create_linked_record": return { kind, link: first((f) => f.type === "link"), board: "", fields: { title: "Follow-up for {{record.title}}" } };
    case "create_record": return { kind, objectType: "", board: "", fields: { title: "" } };
    case "create_checklist": return { kind, items: ["First item"] };
    case "send_email": return { kind, template: "", to: first((f) => ["email", "person", "people"].includes(f.type)) };
    case "call_webhook": return { kind, url: "https://", body: { record: "{{record.display_id}}" } };
    case "request_approval": return { kind, policy: "" };
    case "render_document": return { kind, template: "" };
    case "wait": return { kind, for: { amount: 1, unit: "days" } };
    case "find_record": return { kind, field: first((f) => !!f.unique && LOOKUP_TYPES.has(f.type)), equals: "{{trigger.id}}" };
    case "for_each_event": return { kind: "for_each", over: { trigger: "items" }, do: [{ kind: "create_checklist", items: ["{{item.title}}"] }] };
    case "ai_step": {
      const input = fields.find((f) => f.type === "long_text") ?? fields.find((f) => f.type === "text");
      const target = fields.find((f) => AI_TARGET_TYPES.summarise!.includes(f.type) && f.key !== input?.key);
      return { kind, task: "summarise", inputs: [input ? `{{record.${input.key}}}` : "{{record.title}}"], instruction: "", as: "ai",
        output: target ? { field: target.key } : { draft: "comment" } };
    }
    default: return { kind };
  }
}

/** Kept when the type changes. */
const TYPE_FREE_KEYS = ["message", "channel", "items", "for", "url", "body", "task", "instruction", "as", "do", "over"];

/**
 * Every step is kept; what it points at on the record is picked afresh for the new type, and what it says
 * stays.
 */
export function actionsForType(actions: Json[], fields: FieldInfo[]): Json[] {
  return actions.map((a) => {
    const fresh = newAction(String(a.kind === "for_each" ? "for_each_event" : a.kind), fields);
    return { ...fresh, ...Object.fromEntries(TYPE_FREE_KEYS.filter((k) => k in a).map((k) => [k, a[k]])) };
  });
}

/** A field the new type lacks is left to be picked again. */
export function triggerForType(trigger: Json, fields: FieldInfo[]): Json {
  // The new type's main status when it has several, from any stage to any.
  if (trigger.kind === "record.stage_changed" && trigger.field && !fields.some((f) => f.key === trigger.field && f.stages)) {
    const field = stageFieldDefault(fields);
    return field ? { kind: trigger.kind, field } : { kind: trigger.kind };
  }
  return typeof trigger.field === "string" && trigger.field && !fields.some((f) => f.key === trigger.field) ? { ...trigger, field: "" } : trigger;
}

/**
 * In words, so the builder says what to fill instead of the server's "That automation isn't valid.". Only
 * blanks nobody means are named.
 */
export function draftGap(d: Draft): string | null {
  const t = d.trigger;
  if (t.kind === "date.reached" && !t.field) return "When: pick the date it waits for.";
  if (t.kind === "record.field_matches" && (t.where as Json | undefined)?.right === "") return "When: say what it has to match.";
  if (t.kind === "email.received" && !t.mailbox) return "When: name the mailbox. A manager adds one in Settings, Mail and webhooks.";
  if (t.kind === "webhook.received" && !t.endpoint) return "When: name the endpoint. A manager adds one in Settings, Mail and webhooks.";
  for (const [i, c] of d.conditions.entries()) {
    if (!c.field) continue;
    if (!NO_VALUE.has(c.op) && !c.value.trim()) return `Condition ${i + 1} needs a value.`;
  }
  for (const [i, a] of d.actions.entries()) {
    const n = `Step ${i + 1}`;
    const list = [a.to].flat() as Array<Json | undefined>;
    if ((a.kind === "set_field" || a.kind === "clear_field" || a.kind === "assign") && !a.field) return `${n}: pick the field.`;
    // Saved blank, it empties the field on every record it runs for: "Clear a field" is the step that says so.
    if (a.kind === "set_field" && !String(a.value ?? "").trim()) return `${n}: say what to set it to.`;
    if (a.kind === "move_stage" && !a.stage) return `${n}: pick the stage.`;
    if (a.kind === "assign" && list.some((x) => x?.by === "user" ? !x.principal : x?.by === "role" ? !x.role : x?.by === "person_field" && !x.field)) return `${n}: pick who to assign.`;
    if (a.kind === "create_record" && !a.board) return `${n}: pick the board.`;
    if (a.kind === "create_linked_record" && (!a.link || !a.board)) return `${n}: pick the link and the board.`;
    if (a.kind === "notify" && list.some((x) => x?.by === "user" ? !x.principal : x?.by === "role" ? !x.role : x?.by === "person_field" && !x.field)) return `${n}: pick who to notify.`;
    if ((a.kind === "send_email" || a.kind === "render_document") && !a.template) return `${n}: pick the template.`;
    if (a.kind === "request_approval" && !a.policy) return `${n}: pick the approval policy.`;
  }
  return null;
}

export const RUN_STATE: Record<string, { label: string; tone: "neutral" | "quiet" | "accent" | "success" | "warning" | "danger" }> = {
  running: { label: "Running", tone: "accent" }, waiting: { label: "Waiting", tone: "quiet" }, succeeded: { label: "Done", tone: "success" },
  failed: { label: "Failed", tone: "danger" }, cancelled: { label: "Cancelled", tone: "neutral" }, uncertain: { label: "May not have happened", tone: "warning" },
  skipped: { label: "Skipped", tone: "neutral" }, pending: { label: "Pending", tone: "quiet" },
  sent: { label: "Sent", tone: "success" }, sending: { label: "Sending", tone: "quiet" },
};
export const runState = (s: string) => RUN_STATE[s] ?? { label: s.replace(/_/g, " "), tone: "neutral" as const };

export const AUTOMATION_STATE: Record<string, { label: string; tone: "neutral" | "quiet" | "accent" | "success" | "warning" | "danger" }> = {
  live: { label: "Live", tone: "success" }, failing: { label: "Failing", tone: "danger" }, off: { label: "Not started", tone: "warning" }, archived: { label: "Archived", tone: "neutral" },
};

const ACTION_LABEL = new Map<string, string>([...ACTIONS, ["branch", "Branch"], ["for_each", "For each"], ["wait_for", "Wait for an event"], ["create_from_rows", "Create from rows"],
  ["duplicate", "Duplicate"], ["move_board", "Move to a board"], ["start_sla", "Start an SLA"], ["pause_sla", "Pause an SLA"], ["resume_sla", "Resume an SLA"], ["stop_sla", "Stop an SLA"],
  ["create_signature_document", "Send for signature"], ["send_form", "Send a form"]]);
export const actionLabel = (kind: string) => ACTION_LABEL.get(kind) ?? kind.replace(/_/g, " ");

/** "a record is created", "an email arrives". */
export function triggerWords(kind: string): string {
  for (const g of TRIGGERS) for (const [k, label] of g.kinds) if (k === kind) return g.group.startsWith("When a record") ? `a record ${label}` : label;
  return kind.replace(/[._]/g, " ");
}

/** "under a second", "4 s", "2 min 5 s"; null while it runs. */
export function runTook(startedAt: Date, finishedAt: Date | null): string | null {
  if (!finishedAt) return null;
  const s = Math.max(0, Math.round((finishedAt.getTime() - startedAt.getTime()) / 1000));
  if (s < 1) return "under a second";
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m} min${s % 60 ? ` ${s % 60} s` : ""}` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
}

const show = (v: unknown) => (v === null || v === undefined || v === "" ? "empty" : Array.isArray(v) ? v.join(", ") : typeof v === "object" ? JSON.stringify(v) : String(v));

export function stepLine(kind: string, d: Record<string, unknown> | null): string {
  if (!d) return actionLabel(kind);
  switch (kind) {
    case "set_field": return `Set ${d.field} to “${show(d.value)}”`;
    case "clear_field": return `Cleared ${d.field}`;
    case "move_stage": return `Move to ${d.stage}`;
    case "branch": return d.path === "then" ? "Condition held" : "Condition didn't hold (otherwise)";
    case "for_each": { const n = Number(d.count ?? (Array.isArray(d.items) ? d.items.length : 0)); return `${n} item${n === 1 ? "" : "s"}`; }
    case "wait": return d.until ? `Until ${new Date(String(d.until)).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}` : "Wait";
    case "wait_for": return `For ${String(d.event ?? "an event").replace(".", " ")}`;
    case "notify": return d.message ? `“${show(d.message)}”` : `Notified ${show(d.notified ?? "")}`;
    case "create_record": case "create_linked_record": if (d.already) return "Already made: nothing added";
      return d.title ? `“${show(d.title)}”` : "Record created";
    case "call_webhook": {
      const host = d.url ? (() => { try { return new URL(String(d.url)).host; } catch { return String(d.url); } })() : "Called";
      // Never what the answer said.
      if (!d.as) return host;
      return `${host} · answer ${d.response ? `kept as “${String(d.as)}”` : d.responseError ? `not kept (${String(d.responseError).replace("_", " ")})` : `“${String(d.as)}”`}`;
    }
    case "find_record": return d.createdRecordId || (d.title && !d.found) ? "Made the record the event is about" : d.found ? "Found the record the event is about" : "No such record on its boards: stopped";
    case "ai_step": {
      // Where the answer went, never its words.
      const w = d.wrote as Json | null | undefined;
      const where = !w ? "nothing written (none found)" : "field" in w ? `written to ${String(w.field)}` : "commentId" in w ? "posted as an AI draft comment" : "held as an email draft";
      const task = String(d.task ?? "AI");
      return `${task.charAt(0).toUpperCase()}${task.slice(1)} · answer “${String(d.as)}” kept (${Number(d.chars ?? 0)} characters) · ${where}${d.model ? ` · ${String(d.model)}, ${String(d.tier)}` : ""}`;
    }
    default: return actionLabel(kind);
  }
}

export const NOTICES: Record<string, string> = {
  approved: "Your approval is recorded.",
  published: "Saved. It is live.",
  applied: "Applied.",
  waiting: "Saved for approval: it takes effect once it is approved.",
  undo: "The undo is below. Approve it to apply it.",
  sent: "Sent for review.",
  withdrawn: "Withdrawn. Nothing changed.",
  resend: "Resend requested. It goes out at most once.",
  cancelled: "The run is cancelled.",
  refused_not_found: "That doesn't exist or you can't see it.",
  refused_forbidden: "You can't do that here.",
  rebased: "Brought up to date. Review it, then approve it again.",
  refused_stale_proposal: "The configuration changed since this was proposed. Bring it up to date, then review it again.",
  refused_review_required: "What applying would do has changed since it was approved. It needs a fresh review.",
  refused_validation: "That can't be done as it stands.",
  refused_reauth_required: "Sign in again to approve or apply.",
  ai_send_on: "This automation's later sends may now carry AI text written by an evaluated model.",
  ai_send_off: "This automation's sends can no longer carry AI text.",
};
export const noticeText = (code: string | undefined) => (code ? NOTICES[code] ?? (code.startsWith("refused_") ? "That was refused." : undefined) : undefined);
