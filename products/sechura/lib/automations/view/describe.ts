import { formatMoney } from "@/components/fields/format";
import type { Condition, Value } from "@/lib/core/query/ast";
import type { FieldDef, Id, ObjectTypeDef } from "@/lib/core/types";
import type { ActionT, AutomationDefinitionT, TriggerT } from "@/lib/automations/contract";
import { momentFor, onlyWords, SOURCE_NAMES } from "@/lib/suite-events/moments";

/**
 * Pure. Names come from the caller, which decides what the reader may see (a board they can't read is
 * never named).
 */
export interface DescribeCtx {
  defs: ObjectTypeDef;
  lookup: (typeId: Id) => ObjectTypeDef | undefined;
  boardName: (id: Id) => string;
  /** Approval policies, SLA policies and templates by id (else the id is shown). */
  names?: (id: Id) => string | undefined;
}
export interface DescribedAction { text: string; depth: number; kind: string }
export interface Description { trigger: string; conditions: string | null; actions: DescribedAction[] }

const UNIT: Record<string, [string, string]> = {
  minutes: ["minute", "minutes"], hours: ["hour", "hours"], days: ["day", "days"],
  business_hours: ["business hour", "business hours"], business_days: ["business day", "business days"],
};
const dur = (d: { amount: number; unit: string }) => `${d.amount} ${UNIT[d.unit]![d.amount === 1 ? 0 : 1]}`;
const q = (s: unknown) => `“${String(s)}”`;

function fieldName(defs: ObjectTypeDef, key: string): string {
  return defs.fields.find((f) => f.key === key)?.name ?? key;
}

type Names = ((id: Id) => string | undefined) | undefined;

function valueText(defs: ObjectTypeDef, f: FieldDef | undefined, v: unknown, names: Names): string {
  if (v && typeof v === "object" && "binding" in (v as object)) return ({ me: "me", my_teams: "my teams", today: "today", now: "now" } as Record<string, string>)[(v as { binding: string }).binding] ?? "?";
  if (Array.isArray(v)) return v.map((x) => valueText(defs, f, x, names)).join(" or ");
  if (f?.type === "status") { const s = defs.stages.get(f.id)?.find((x) => x.id === v || x.key === v); if (s) return s.label; }
  if (f?.options.choices) { const c = f.options.choices.find((x) => x.id === v || x.label === v); if (c) return c.label; }
  if ((f?.type === "person" || f?.type === "people") && typeof v === "string") { const name = names?.(v); if (name) return name; }
  if (v === null) return "empty";
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (f?.type === "currency" && typeof v === "number") return formatMoney(v, f.options.currency ?? "GBP");
  return q(v);
}

const OPS: Record<string, string> = {
  eq: "is", neq: "isn't", gt: "is more than", gte: "is at least", lt: "is less than", lte: "is at most",
  in: "is one of", not_in: "isn't any of", contains: "contains", not_contains: "doesn't contain",
  contains_any: "has any of", contains_all: "has all of",
};

export function conditionText(c: Condition, defs: ObjectTypeDef, lookup: (id: Id) => ObjectTypeDef | undefined, names?: Names): string {
  if ("all" in c) return c.all.length ? c.all.map((x) => paren(x, defs, lookup, names)).join(" and ") : "always";
  if ("any" in c) return c.any.length ? c.any.map((x) => paren(x, defs, lookup, names)).join(" or ") : "never";
  if ("not" in c) return `not (${conditionText(c.not, defs, lookup, names)})`;
  if ("event" in c) {
    if (c.event === "actor_is") return `the change was made by ${c.kinds.map((k) => (k === "external" ? "an outside sender" : `a ${k}`)).join(" or ")}`;
    const f = defs.fields.find((x) => x.key === c.field);
    const name = f?.name ?? c.field;
    if (c.event === "changed") return `${name} changed`;
    return `${name} changed ${c.event === "changed_to" ? "to" : "from"} ${valueText(defs, f, c.value, names)}`;
  }
  if ("linked" in c) {
    const f = defs.fields.find((x) => x.key === c.linked.field);
    const name = f?.name ?? c.linked.field;
    if ("count" in c.linked) return `the number of linked ${name} ${OPS[c.linked.count.op] ?? c.linked.count.op} ${c.linked.count.value}`;
    const t = f?.options.targetObjectTypeId ? lookup(f.options.targetObjectTypeId) : undefined;
    return `${c.linked.quantifier === "any" ? "any" : "every"} linked ${name} has ${t ? conditionText(c.linked.where, t, lookup, names) : "…"}`;
  }
  const f = "field" in c.left ? defs.fields.find((x) => x.key === (c.left as { field: string }).field) : undefined;
  const name = "field" in c.left ? f?.name ?? c.left.field : c.left.attr.replace("_", " ");
  if (c.op === "is_empty") return `${name} is empty`;
  if (c.op === "is_not_empty") return `${name} is set`;
  return `${name} ${OPS[c.op] ?? c.op} ${valueText(defs, f, (c as { right: Value | Value[] }).right, names)}`;
}

function paren(c: Condition, defs: ObjectTypeDef, lookup: (id: Id) => ObjectTypeDef | undefined, names?: Names): string {
  const t = conditionText(c, defs, lookup, names);
  return ("all" in c && c.all.length > 1) || ("any" in c && c.any.length > 1) ? `(${t})` : t;
}

export function triggerText(t: TriggerT, ctx: DescribeCtx): string {
  const a = `a ${ctx.defs.name}`;
  const stage = (k: string | undefined) => {
    for (const f of ctx.defs.fields.filter((x) => x.type === "status" && (t.kind !== "record.stage_changed" || !t.field || x.key === t.field))) {
      const s = ctx.defs.stages.get(f.id)?.find((x) => x.key === k);
      if (s) return s.label;
    }
    return k ?? "";
  };
  switch (t.kind) {
    case "record.created": return `When ${a} is created`;
    case "record.updated": return t.fields?.length ? `When ${t.fields.map((k) => fieldName(ctx.defs, k)).join(", ")} of ${a} changes` : `When ${a} changes`;
    case "record.stage_changed": return `When ${t.field ? `${a}'s ${fieldName(ctx.defs, t.field)}` : a} moves${t.from ? ` from ${stage(t.from)}` : ""}${t.to ? ` to ${stage(t.to)}` : " to another stage"}`;
    case "record.field_matches": return `When ${a} comes to match: ${conditionText(t.where as Condition, ctx.defs, ctx.lookup, ctx.names)}`;
    case "record.idle": return `When ${a} has had no changes for ${dur(t.for)}`;
    case "record.derived_changed": return `When the calculated ${t.fields.map((k) => fieldName(ctx.defs, k)).join(", ")} of ${a} changes`;
    case "time.logged": return `When time is logged on ${a}`;
    case "form.submitted": return `When a form creates ${a}`;
    case "approval.resolved": return `When an approval on ${a} is ${t.outcome === "any" ? "resolved" : t.outcome.replace("_", " ")}`;
    case "date.reached": return `When ${fieldName(ctx.defs, t.field)}${t.offset && t.offset !== "0" ? ` ${t.offset}` : ""} is reached`;
    case "sla.warning": return `When an SLA${t.policy ? ` (${ctx.names?.(t.policy) ?? "a policy"})` : ""} is close to breaching`;
    case "sla.breached": return `When an SLA${t.policy ? ` (${ctx.names?.(t.policy) ?? "a policy"})` : ""} is breached`;
    case "recurrence.due": return `When a recurring ${ctx.defs.name} falls due`;
    case "schedule": return `On the schedule ${q(t.cron)}`;
    case "manual": return `When someone presses ${q(t.label)}`;
    case "suite.event": {
      const moment = momentFor(t.source, t.event);
      return moment ? `When ${moment.label}${onlyWords(moment, t.only)}` : `When ${SOURCE_NAMES[t.source]} sends ${q(t.event)} (no app sends this yet, so it does not run)`;
    }
    case "webhook.received": return `When the webhook endpoint ${q(t.endpoint)} receives a call (from outside)`;
    case "email.received": return `When the mailbox ${q(t.mailbox)} receives an email (from outside)`;
  }
}

export function aiInputWords(input: string, defs: ObjectTypeDef): string {
  const m = /^\{\{\s*([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)(?:\.([a-z_][a-z0-9_]*))?\s*\}\}$/.exec(input.trim());
  if (!m) return q(input.replace(/\{\{[^}]*\}\}/g, (p) => (/^\{\{\s*[a-z_][a-z0-9_.]*\s*\}\}$/.test(p) ? `[${aiInputWords(p, defs)}]` : p)));
  const [, head, key, sub] = m;
  if (head === "record") return fieldName(defs, key!);
  if (head === "updates") return "the latest updates";
  if (head === "trigger") return `the event's ${q(key)}`;
  if (head === "step") return `the answer ${q(key)}${sub && sub !== "text" ? ` (${sub})` : ""}`;
  return q(input);
}

function who(to: Extract<ActionT, { kind: "assign" }>["to"], defs: ObjectTypeDef): string {
  switch (to.by) {
    case "user": return "a named person";
    case "role": return `whoever holds the role ${q(to.role)}`;
    case "round_robin": return "the next person in a team, in turn";
    case "least_loaded": return "the least busy person in a team";
    case "person_field": return `the person in ${fieldName(defs, to.field)}`;
  }
}

function actionText(a: ActionT, ctx: DescribeCtx, subject: ObjectTypeDef): string {
  const name = (id: Id) => ctx.names?.(id) ?? "a configured item";
  switch (a.kind) {
    case "set_field": {
      const on = a.target === "linked" ? "the linked record's " : "";
      const f = subject.fields.find((x) => x.key === a.field) ?? ctx.defs.fields.find((x) => x.key === a.field);
      return `Set ${on}${f?.name ?? a.field} to ${typeof a.value === "string" && a.value.includes("{{") ? q(a.value) : valueText(subject, f, a.value, ctx.names)}`;
    }
    case "clear_field": return `Clear ${a.target === "linked" ? "the linked record's " : ""}${fieldName(subject, a.field)}`;
    case "move_stage": {
      const on = a.field ? `${fieldName(subject, a.field)} ` : "";
      for (const f of subject.fields.filter((x) => x.type === "status" && (!a.field || x.key === a.field))) {
        const s = subject.stages.get(f.id)?.find((x) => x.key === a.stage);
        if (s) return `Move ${on}to ${s.label}`;
      }
      return `Move ${on}to ${a.stage}`;
    }
    case "move_board": return `Move to the board ${ctx.boardName(a.board)}`;
    case "create_record": return `Create a ${a.objectType} on ${ctx.boardName(a.board)}${Object.keys(a.fields).length ? ` with ${Object.keys(a.fields).join(", ")}` : ""}`;
    case "create_linked_record": return `Create a record on ${ctx.boardName(a.board)} linked through ${fieldName(subject, a.link)}${a.once ? `, once for each ${q(a.once)}` : ""}`;
    case "duplicate": return `Duplicate it${a.board ? ` onto ${ctx.boardName(a.board)}` : ""}`;
    case "archive": return "Archive it";
    case "assign": return `Assign ${fieldName(subject, a.field)} to ${who(a.to, subject)}`;
    case "create_checklist": return `Add a checklist of ${a.items.length} item${a.items.length === 1 ? "" : "s"}`;
    case "notify": return `Notify ${a.to.map((t) => who(t, subject)).join(", ")} ${a.channel === "email" ? "by email" : "in the app"}: ${q(a.message)}`;
    case "send_email": return `Email the address in ${fieldName(subject, a.to)} using the template ${name(a.template)}`;
    case "create_from_rows": return `Create a record on ${ctx.boardName(a.board)} for each ${a.source === "time_entry" ? "time entry" : "booking"}`;
    case "start_sla": return `Start the SLA ${name(a.policy)}`;
    case "pause_sla": return `Pause the SLA ${name(a.policy)}`;
    case "resume_sla": return `Resume the SLA ${name(a.policy)}`;
    case "stop_sla": return `Stop the SLA ${name(a.policy)}`;
    case "render_document": return `Make a document from the template ${name(a.template)}`;
    case "create_signature_document": return "Send a document for signature";
    case "send_form": return `Send the form ${q(a.form)}`;
    case "call_webhook": {
      let host = a.url;
      try { host = new URL(a.url).host; } catch { /* shown as written */ }
      const kept = a.as ? `, and keep its answer as ${q(a.as)}${a.response ? ` (${Object.entries(a.response.fields).map(([k, t]) => `${k}: ${t}`).join(", ")})` : ""}, which is outside data` : "";
      return `Call the webhook at ${host} (outside the workspace)${kept}`;
    }
    case "find_record": {
      const from = /trigger\.([a-z0-9_]+)/.exec(a.equals)?.[1] ?? a.equals;
      return `Find the ${ctx.defs.name} on its boards whose ${fieldName(ctx.defs, a.field)} is the event's ${q(from)} (unverified outside data); if there's none, ${a.orCreate ? `make it on ${ctx.boardName(a.orCreate.board)}` : "stop"}`;
    }
    case "request_approval": return `Ask for approval under ${name(a.policy)}${a.policyVersion ? ` (version ${a.policyVersion})` : ""}`;
    case "ai_step": {
      const verb = { summarise: "summarise", classify: "classify", extract: "extract a value from", draft: "draft from" }[a.task];
      const into = "field" in a.output ? `into ${fieldName(subject, a.output.field)}`
        : a.output.draft === "comment" ? "as an internal comment marked AI draft"
        : `as an email to the address in ${fieldName(subject, a.output.to)}, held for a person to send`;
      return `Ask AI to ${verb} ${a.inputs.map((i) => aiInputWords(i, subject)).join(", ")} ${into}; its answer is kept as ${q(a.as)} (outside data)${a.tier === "best" ? ", on the best model" : ""}`;
    }
    case "wait": return a.for ? `Wait ${dur(a.for)}` : `Wait until ${q(a.until)}`;
    case "wait_for": return `Wait up to ${dur(a.timeout)} for ${a.event.replace(".", " ")}`;
    case "branch": return `If ${conditionText(a.if as Condition, subject, ctx.lookup, ctx.names)}`;
    case "for_each": {
      if ("trigger" in a.over) return `For each item in the event's ${q(a.over.trigger)} (outside data)`;
      const over = "link" in a.over ? `linked ${fieldName(subject, a.over.link)}` : a.over.rows === "time_entry" ? "time entry" : "booking";
      const on = "link" in a.over && a.over.board ? ` on ${ctx.boardName(a.over.board)}` : "";
      return `For each ${over}${on}${a.where ? " that matches" : ""}`;
    }
  }
}

export function describeDefinition(def: AutomationDefinitionT, ctx: DescribeCtx): Description {
  const actions: DescribedAction[] = [];
  const push = (list: ActionT[], depth: number, subject: ObjectTypeDef) => {
    for (const a of list) {
      actions.push({ text: actionText(a, ctx, subject), depth, kind: a.kind });
      if (a.kind === "branch") {
        push(a.then as ActionT[], depth + 1, subject);
        if (a.else.length) { actions.push({ text: "Otherwise", depth, kind: "else" }); push(a.else as ActionT[], depth + 1, subject); }
      } else if (a.kind === "for_each") {
        const f = "link" in a.over ? ctx.defs.fields.find((x) => x.key === (a.over as { link: string }).link) : undefined;
        const item = f?.options.targetObjectTypeId ? ctx.lookup(f.options.targetObjectTypeId) ?? subject : subject;
        push(a.do as ActionT[], depth + 1, item);
      } else if (a.kind === "wait_for" && a.onTimeout.length) {
        actions.push({ text: "If nothing comes in time", depth, kind: "timeout" });
        push(a.onTimeout as ActionT[], depth + 1, subject);
      }
    }
  };
  push(def.actions, 0, ctx.defs);
  return {
    trigger: triggerText(def.trigger, ctx),
    conditions: def.conditions ? conditionText(def.conditions as Condition, ctx.defs, ctx.lookup, ctx.names) : null,
    actions,
  };
}
