/**
 * The column-permission dialog on field rules. Admins always can. Pure: the change set goes through the
 * ordinary in-place path.
 * see Only S: the rule col_<field id>_view, hidden for everyone except admins and S
 * edit Only E: the rule col_<field id>_edit, read-only for everyone except admins and E
 * People are "members", "guests", "agents", "bundle:<key>".
 */
export type Who = string[] | null;
export interface RuleState { exists: boolean; live: boolean }
export interface ColumnPermissionState {
  field: string; name: string;
  /** Besides admins; null: everyone (who can see it). */
  view: Who; edit: Who;
  viewRule: RuleState; editRule: RuleState;
  /** The dialog shows but doesn't change them. */
  others: string[];
  bundles: Array<{ key: string; name: string }>;
}

export const columnRuleKey = (fieldId: string, which: "view" | "edit") => `col_${fieldId.replace(/-/g, "").toLowerCase()}_${which}`;

const same = (a: Who, b: Who) => JSON.stringify(a && [...a].sort()) === JSON.stringify(b && [...b].sort());

/** Empty when nothing changes. */
export function permissionOps(typeKey: string, fieldId: string, state: ColumnPermissionState, next: { view: Who; edit: Who }): Array<Record<string, unknown>> {
  const ops: Array<Record<string, unknown>> = [];
  // Whoever may edit must be able to see it.
  const edit = next.edit && next.view ? next.edit.filter((x) => next.view!.includes(x)) : next.edit;
  const one = (which: "view" | "edit", want: Who, have: Who, rule: RuleState) => {
    const key = columnRuleKey(fieldId, which);
    if (want === null) {
      if (rule.exists && rule.live) ops.push({ op: "archive_access_rule", key });
      return;
    }
    const audience = { appliesTo: "everyone", except: ["admins", ...want] };
    if (!rule.exists) {
      ops.push({
        op: "create_field_rule", key, objectType: typeKey, field: state.field, access: which === "view" ? "hidden" : "read_only", ...audience,
        description: `Column permission: who can ${which === "view" ? "see" : "edit"} ${state.name}`,
      });
      return;
    }
    if (!rule.live) ops.push({ op: "restore_access_rule", key });
    if (!rule.live || !same(want, have)) ops.push({ op: "update_access_rule", key, set: audience });
  };
  one("view", next.view, state.view, state.viewRule);
  one("edit", edit, state.edit, state.editRule);
  return ops;
}

/** "Everyone" / "Admins, Members and Finance". */
export function whoText(who: Who, bundles: ColumnPermissionState["bundles"]): string {
  if (who === null) return "everyone";
  const names = ["admins", ...who].map((s) => s === "admins" ? "managers" : s === "members" ? "members" : s === "guests" ? "guests" : s === "agents" ? "agents"
    : bundles.find((b) => `bundle:${b.key}` === s)?.name ?? s.slice(7));
  return names.length === 1 ? "managers only" : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}
