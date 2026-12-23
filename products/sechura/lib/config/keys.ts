/**
 * Keys inside a parent (a field, a stage, a view) are plain. Workspace-level keys may also be
 * `tpl.<namespace>.<key>`, which only a template install creates. Must match the database CHECKs
 * (migration 0040).
 */

export const PLAIN_KEY_RE = /^[a-z][a-z0-9_]{0,62}$/;
export const NAMESPACE_RE = /^[a-z][a-z0-9_]{0,30}$/;
export const ENTITY_KEY_RE = /^(tpl\.[a-z][a-z0-9_]{0,30}\.)?[a-z][a-z0-9_]{0,62}$/;

export const isTemplateKey = (key: string): boolean => key.startsWith("tpl.");
export const namespacedKey = (namespace: string, key: string): string => `tpl.${namespace}.${key}`;

/** `tpl.<namespace>.<key>` → its namespace; anything else → null. */
export function namespaceOf(key: string): string | null {
  const m = /^tpl\.([a-z][a-z0-9_]{0,30})\./.exec(key);
  return m ? m[1]! : null;
}

/** `tpl.<namespace>.<key>` → `<key>`; a plain key is returned as it is. */
export const localKey = (key: string): string => (isTemplateKey(key) ? key.slice(key.indexOf(".", 4) + 1) : key);

/** The workspace-level key a change-set operation creates, if it creates one (a template may own it). */
export function createdEntityKey(op: { op: string; key?: unknown }): string | null {
  switch (op.op) {
    case "create_object_type": case "create_board": case "create_automation": case "create_approval_policy": case "create_calendar":
    case "create_sla_policy": case "create_recurrence_rule": case "create_document_template": case "create_email_template": case "create_dashboard":
    case "create_role_bundle": case "create_record_rule": case "create_field_rule":
      return typeof op.key === "string" ? op.key : null;
    default:
      return null;
  }
}
