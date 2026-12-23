import type { Change } from "@/lib/changesets/model";
import type { ConfigOp } from "@/lib/changesets/ops";

/** Written from the operation itself; the preview run has already validated it. */
type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});

function target(t: unknown): string {
  const x = obj(t);
  const amount = typeof x.hours === "number" ? `${x.hours} h` : typeof x.minutes === "number" ? `${x.minutes} min` : "?";
  return `${amount} ${x.clock === "elapsed" ? "elapsed" : "business time"}`;
}

function slaSummary(d: Obj): string {
  const parts: string[] = [];
  const r = obj(d.response);
  if (d.response) parts.push(`respond within ${target(r.target)}`);
  if (d.resolution) parts.push(`resolve within ${target(obj(d.resolution).target)}`);
  const boards = obj(d.match).boards;
  parts.push(Array.isArray(boards) && boards.length ? `on ${boards.join(", ")}` : "on every non-private board of the type");
  if (typeof d.calendar === "string") parts.push(`calendar ${d.calendar}`);
  return parts.join(", ");
}

const entity = (op: string): Change["entity"] =>
  op.endsWith("_calendar") ? "calendar" : op.endsWith("_sla_policy") ? "sla_policy" : op.endsWith("_recurrence_rule") ? "recurrence_rule"
    : op.endsWith("_document_template") ? "document_template" : op.endsWith("_email_template") ? "email_template" : op.endsWith("_dashboard") ? "dashboard"
    : op.endsWith("_client_account") ? "client_account"
    : "approval_policy";

export function describeConfigOps(ops: ConfigOp[]): Change[] {
  const out: Change[] = [];
  const push = (op: ConfigOp & { key: string }, action: Change["action"], text: string) =>
    out.push({ entity: entity(op.op), action, path: op.key, id: op.key, text });
  for (const op of ops) {
    switch (op.op) {
      case "create_calendar": {
        const d = obj(op.definition);
        push(op, "create", `Add calendar ${op.name} (${op.key}, ${String(d.timezone ?? "?")}${Array.isArray(d.regions) && d.regions.length ? `, holidays of ${d.regions.join(", ")}` : ""})${op.isDefault ? " as the workspace default" : ""}`);
        break;
      }
      case "update_calendar":
        push(op, "update", `Change calendar ${op.key}: ${Object.keys(op.set).join(", ")}${op.set.definition !== undefined ? " (a new version: running SLA clocks keep the one they started with, and private boards keep the one their owner approved until they re-approve)" : ""}`);
        break;
      case "archive_calendar": push(op, "archive", `Archive calendar ${op.key}`); break;
      case "restore_calendar": push(op, "restore", `Restore calendar ${op.key}`); break;
      case "create_sla_policy":
        push(op, "create", `Add SLA policy ${op.name} (${op.key}) for ${op.objectType}: ${slaSummary(obj(op.definition))}`);
        break;
      case "update_sla_policy":
        push(op, "update", `Change SLA policy ${op.key}: ${op.set.definition !== undefined ? `${slaSummary(obj(op.set.definition))} (new clocks only)` : Object.keys(op.set).join(", ")}`);
        break;
      case "archive_sla_policy": push(op, "archive", `Archive SLA policy ${op.key} (it starts no new clocks; running ones finish)`); break;
      case "restore_sla_policy": push(op, "restore", `Restore SLA policy ${op.key}`); break;
      case "create_recurrence_rule": {
        const d = obj(op.definition);
        const c = obj(d.create);
        push(op, "create", `Add recurrence ${String(d.name ?? op.key)} (${op.key}) on ${String(d.board ?? "?")}: ${String(d.rrule ?? "?")} from ${String(d.dtstart ?? "?")}${d.create ? `, creating "${String(c.title ?? "")}" on ${String(c.board ?? "?")}` : ""}`);
        break;
      }
      case "archive_recurrence_rule": push(op, "archive", `Stop recurrence ${op.key}`); break;
      case "restore_recurrence_rule": push(op, "restore", `Restart recurrence ${op.key} from now (missed occurrences are skipped)`); break;
      case "create_approval_policy": push(op, "create", `Add approval policy ${op.name} (${op.key}) for ${op.objectType}`); break;
      case "update_approval_policy": push(op, "update", `Change approval policy ${op.key}: ${Object.keys(op.set).join(", ")} (open requests keep their version)`); break;
      case "archive_approval_policy": push(op, "archive", `Archive approval policy ${op.key}`); break;
      case "restore_approval_policy": push(op, "restore", `Restore approval policy ${op.key}`); break;
      case "create_document_template": push(op, "create", `Add document template ${op.name} (${op.key}) for ${op.objectType}`); break;
      case "update_document_template": push(op, "update", `Change document template ${op.key}: ${Object.keys(op.set).join(", ")}${op.set.body !== undefined || op.set.css !== undefined || op.set.page !== undefined ? " (a new version; documents already rendered keep theirs)" : ""}`); break;
      case "archive_document_template": push(op, "archive", `Archive document template ${op.key}`); break;
      case "restore_document_template": push(op, "restore", `Restore document template ${op.key}`); break;
      case "create_email_template": push(op, "create", `Add email template ${op.name} (${op.key}): "${op.subject}"`); break;
      case "update_email_template": push(op, "update", `Change email template ${op.key}: ${Object.keys(op.set).join(", ")}`); break;
      case "archive_email_template": push(op, "archive", `Archive email template ${op.key}`); break;
      case "restore_email_template": push(op, "restore", `Restore email template ${op.key}`); break;
      case "create_dashboard": push(op, "create", `Add shared dashboard ${op.name} (${op.key}) with ${op.widgets.length} widget${op.widgets.length === 1 ? "" : "s"}`); break;
      case "update_dashboard": push(op, "update", `Change dashboard ${op.key}: ${Object.keys(op.set).join(", ")}`); break;
      case "archive_dashboard": push(op, "archive", `Archive dashboard ${op.key}`); break;
      case "restore_dashboard": push(op, "restore", `Restore dashboard ${op.key}`); break;
      case "create_client_account": push(op, "create", `Add client account ${op.name}`); break;
      case "update_client_account": push(op, "update", `Rename client account ${op.key}${op.set.name ? ` to ${op.set.name}` : ""}`); break;
      case "archive_client_account": push(op, "archive", `Archive client account ${op.key}`); break;
      case "restore_client_account": push(op, "restore", `Restore client account ${op.key}`); break;
      default: break;
    }
  }
  return out;
}
