import type { FieldDef } from "@/lib/core/types";
import { mergeChoices } from "./execute";
import { CLIENT_ACCOUNT_OPS, PORTAL_SETTING_OPS, type ConfigOp, type Issue, type OpName } from "./ops";

/**
 * Risk classes, computed by the server from the operation itself; nothing the proposer says about risk is
 * read.
 * additive_safe: new things, and cosmetic changes (names, labels, colours, order)
 * behavioural: changes how work behaves or who can see it (a board with no named owner too: the approver
 * owns it)
 * destructive: archives, removing a choice, and every type conversion
 */
export type Risk = "additive_safe" | "behavioural" | "destructive";
export const RISK_ORDER: Risk[] = ["additive_safe", "behavioural", "destructive"];
export const maxRisk = (a: Risk, b: Risk): Risk => (RISK_ORDER.indexOf(a) >= RISK_ORDER.indexOf(b) ? a : b);

export function classifyOp(op: ConfigOp, ctx: { field?: FieldDef } = {}): Risk {
  switch (op.op) {
    case "create_object_type":
    case "create_view":
      return "additive_safe";
    case "create_field":
      // It sends record data to a model.
      return op.options?.participant || op.type === "ai" ? "behavioural" : "additive_safe";
    case "create_stage":
      return op.entryRule ? "behavioural" : "additive_safe";
    case "create_board":
      return op.owner ? "additive_safe" : "behavioural";
    case "update_object_type":
      // A field's role decides whose My Work a record is on and when it counts as late; the column names and
      // plural are words.
      return op.set.allowedParents || op.set.roles ? "behavioural" : "additive_safe";
    case "update_field": {
      const s = op.set;
      let r: Risk = "additive_safe";
      // A new formula recalculates every record's value. An AI column's set-up decides what is sent to a model
      // and what it may answer.
      if (s.required !== undefined || s.validation !== undefined || s.default !== undefined || s.participant !== undefined || s.notifyOnAssign !== undefined || s.formula !== undefined || s.ai !== undefined) r = "behavioural";
      if (s.choices && ctx.field?.type === "ai") r = "behavioural";
      if (s.choices && ctx.field) {
        const before = new Set((ctx.field.options.choices ?? []).filter((c) => !c.archived).map((c) => c.id));
        let merged: ReturnType<typeof mergeChoices> = [];
        try { merged = mergeChoices(ctx.field, s.choices); } catch { /* the apply refuses it */ }
        if ((merged ?? []).some((c) => c.archived && before.has(c.id))) r = "destructive";
      }
      return r;
    }
    case "update_stage":
      return op.set.category !== undefined || op.set.entryRule !== undefined ? "behavioural" : "additive_safe";
    case "update_board":
      return op.set.visibility !== undefined || op.set.editPreset !== undefined ? "behavioural" : "additive_safe";
    // Name and currency for NEW money columns are cosmetic. Timezone and week start change how every date and
    // deadline reads, and the public links' default life how long data is out.
    case "update_workspace":
      return op.set.timezone !== undefined || op.set.weekStart !== undefined || op.set.linkExpiryDays !== undefined ? "behavioural" : "additive_safe";
    case "create_folder":
    case "update_folder":
      return "additive_safe";
    case "restore_folder":
      return "behavioural";
    case "archive_folder":
      return "destructive";
    // An existing view is what people on the board see.
    case "update_view":
    case "restore_view":
    case "set_board_member":
    case "remove_board_member":
    case "restore_object_type":
    case "restore_field":
    case "restore_stage":
    case "restore_board":
      return "behavioural";
    case "archive_object_type":
    case "archive_field":
    case "archive_stage":
    case "archive_board":
    case "archive_view":
    case "convert_field":
      return "destructive";
    case "create_automation":
    case "update_automation":
    case "restore_automation":
    case "cancel_automation_runs":
      return "behavioural";
    case "archive_automation":
      return "destructive";
    case "create_approval_policy":
    case "update_approval_policy":
    case "restore_approval_policy":
      return "behavioural";
    case "archive_approval_policy":
      return "destructive";
    case "create_calendar":
    case "update_calendar":
    case "restore_calendar":
    case "create_sla_policy":
    case "update_sla_policy":
    case "restore_sla_policy":
    case "create_recurrence_rule":
    case "restore_recurrence_rule":
      return "behavioural";
    case "archive_calendar":
    case "archive_sla_policy":
    case "archive_recurrence_rule":
      return "destructive";
    // Portal settings and client accounts change what people outside see. Whatever their class, they are
    // machine-forbidden (below).
    case "set_board_portal":
    case "set_board_reference":
    case "set_board_client":
    case "create_client_account":
    case "update_client_account":
    case "restore_client_account":
      return "behavioural";
    case "archive_client_account":
      return "destructive";
    // A new shared dashboard is additive; changing one people already use isn't. Document and email templates
    // go out to clients and suppliers, so an admin approves them.
    case "create_dashboard":
      return "additive_safe";
    case "update_dashboard":
    case "restore_dashboard":
    case "create_document_template":
    case "update_document_template":
    case "restore_document_template":
    case "create_email_template":
    case "update_email_template":
    case "restore_email_template":
      return "behavioural";
    case "archive_dashboard":
    case "archive_document_template":
    case "archive_email_template":
      return "destructive";
    // Archiving a rule or bundle widens or narrows access as much as creating one: behavioural too.
    case "create_record_rule":
    case "create_field_rule":
    case "update_access_rule":
    case "archive_access_rule":
    case "restore_access_rule":
    case "create_role_bundle":
    case "update_role_bundle":
    case "archive_role_bundle":
    case "restore_role_bundle":
      return "behavioural";
  }
}

/**
 * No machine channel may propose or apply these, even once people approved them. The class is still for
 * the people who approve. Portal settings, client accounts, and an approval policy that asks clients or
 * email addresses: all send record content outside the organisation. (Board ownership is refused to
 * machines at propose: proposals.ts.)
 */
export const MACHINE_FORBIDDEN_OPS: ReadonlySet<OpName> = new Set<OpName>([...PORTAL_SETTING_OPS, ...CLIENT_ACCOUNT_OPS]);

/**
 * Role grants: who is in a bundle and what its members may do, never a machine's. A name alone is not a
 * grant. Archiving is: it gives a narrowing bundle's members their capabilities back, and lifts every rule
 * that names it in `appliesTo`; restoring is the reverse for `except`.
 */
const isRoleGrant = (op: ConfigOp): boolean =>
  (op.op === "create_role_bundle" && (op.members !== undefined || op.capabilities !== undefined))
  || (op.op === "update_role_bundle" && (op.set.members !== undefined || op.set.capabilities !== undefined))
  || op.op === "archive_role_bundle" || op.op === "restore_role_bundle";

export const isMachineForbidden = (op: ConfigOp): boolean => (MACHINE_FORBIDDEN_OPS.has(op.op) && !isPortalLayoutOnly(op)) || isRoleGrant(op) || asksOutsiders(op);

/**
 * A change to only the layout shows clients nothing new, so a machine may propose it. Whether the board is
 * in the portal, which records and fields it shows and what clients may do stay people's alone: a set
 * naming any of them is refused whole. Read defensively: the op isn't validated yet.
 */
function isPortalLayoutOnly(op: ConfigOp): boolean {
  if (op.op !== "set_board_portal") return false;
  const set = (op as { set?: unknown }).set;
  return !!set && typeof set === "object" && !Array.isArray(set) && Object.keys(set).length > 0 && Object.keys(set).every((k) => k === "layout");
}

/** Read defensively: the op isn't validated yet. */
function asksOutsiders(op: ConfigOp): boolean {
  const definition = op.op === "create_approval_policy" ? op.definition : op.op === "update_approval_policy" ? op.set.definition : undefined;
  const steps = (definition as { steps?: unknown } | null | undefined)?.steps;
  return Array.isArray(steps) && steps.some((s) => {
    const approvers = (s as { approvers?: unknown } | null)?.approvers;
    return Array.isArray(approvers) && approvers.some((a) => ["client", "email"].includes((a as { by?: unknown } | null)?.by as string));
  });
}

/** One `forbidden_operation` issue per machine-forbidden op of a change set. */
export function machineForbiddenIssues(ops: ConfigOp[]): Issue[] {
  return ops.flatMap((op, i) => isMachineForbidden(op)
    ? [{
      path: ["operations", i], code: "forbidden_operation",
      message: isRoleGrant(op)
        ? "Who is in a role bundle, and what its members may do, is changed by people in the app, never over an API or agent connection."
        : asksOutsiders(op)
          ? "An approval policy that asks clients or email addresses is changed by people in the app, never over an API or agent connection."
          : op.op === "set_board_portal"
            ? "Whether a board is in the client portal, what it shows and what clients may do there are changed by people in the app, never over an API or agent connection. Only its layout (set: { layout }) may be proposed from here."
            : "Portal settings and client accounts are changed by people in the app, never over an API or agent connection.",
    }]
    : []);
}

export function boardOf(op: ConfigOp): string | null {
  switch (op.op) {
    case "update_board": case "archive_board": case "restore_board": return op.key;
    case "set_board_member": case "remove_board_member":
    case "create_view": case "update_view": case "archive_view": case "restore_view":
    case "set_board_portal": case "set_board_reference": case "set_board_client": return op.board;
    default: return null;
  }
}

/** The board OWNER's to approve, not an admin's: membership, visibility and presets, and the board's views. */
export function isOwnerGoverned(op: ConfigOp): boolean {
  return op.op === "set_board_member" || op.op === "remove_board_member" ||
    op.op === "create_view" || op.op === "update_view" || op.op === "archive_view" || op.op === "restore_view" ||
    (op.op === "update_board" && (op.set.visibility !== undefined || op.set.editPreset !== undefined));
}
