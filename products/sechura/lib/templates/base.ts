import type { ConfigOp } from "@/lib/changesets/ops";
import type { Conflict, Noop, Unit, UnitChange } from "@/lib/config/diff";
import type { CoreKind, EntityKind, EntityRef, Flat, FlatEntity } from "@/lib/config/flat";

/**
 * template: the template's entities as accepted so far (namespaced), path to entity
 * workspace: each accepted entity's properties as the workspace stored them then, so a later local edit is
 * told apart from the form a value is kept in
 * A change advances only what it changed; a rejected change nothing; a collision nothing until the two
 * agree, when the entity becomes the install's.
 */

export interface StoredBase {
  template: Record<string, FlatEntity>; workspace: Record<string, Record<string, unknown>>;
  /** Role key to team key, so another copy asks with them chosen. */
  principalMap?: Record<string, string>;
}

export const emptyBase = (): StoredBase => ({ template: {}, workspace: {} });

export function baseFlats(b: StoredBase): { template: Flat; workspace: Flat } {
  const template: Flat = new Map(Object.entries(b.template));
  const workspace: Flat = new Map(Object.entries(b.workspace).map(([path, props]) => {
    const t = b.template[path];
    return [path, { ...(t ?? { kind: "type", ref: { key: path }, scope: "", order: 0 }), path, props } as FlatEntity];
  }));
  return { template, workspace };
}

/** Enough to advance the base when people accept it. */
export interface StoredChange {
  path: string; kind: EntityKind; ref: EntityRef; change: UnitChange; prop?: string; with?: Record<string, unknown>;
  conflict: Conflict | null;
  next: FlatEntity;
  /** A plain-language line for the install's page. */
  text: string;
  /** With their phases: the rest of a declined set is re-proposed from them. */
  ops?: ConfigOp[];
  phases?: number[];
}

const label = (u: { kind: EntityKind; ref: EntityRef }) => {
  const r = u.ref;
  const what: Record<CoreKind, string> = {
    type: "type", field: "field", stage: "stage", board: "board", member: "member", view: "view", automation: "automation",
    approvalPolicy: "approval policy", calendar: "calendar", slaPolicy: "SLA policy", recurrenceRule: "recurrence rule",
    documentTemplate: "document template", emailTemplate: "email template", dashboard: "dashboard",
  };
  const where = r.type ? (r.field ? `${r.type}.${r.field}.${r.key}` : `${r.type}.${r.key}`) : r.board ? `${r.board}/${r.key}` : r.key;
  return `${what[u.kind as CoreKind] ?? u.kind.replace(/[A-Z]/g, (c) => ` ${c.toLowerCase()}`)} ${where}`;
};

export function storedChange(u: Unit): StoredChange {
  const show = (v: unknown) => (v === null || v === undefined ? "nothing" : typeof v === "string" ? `"${v.length > 60 ? `${v.slice(0, 57)}…` : v}"` : Array.isArray(v) || typeof v === "object" ? "a new value" : String(v));
  const text = u.change === "create" ? `Add ${label(u)}`
    : u.change === "archive" ? `Archive ${label(u)}`
    : u.change === "restore" ? `Restore ${label(u)}${u.with && Object.keys(u.with).length ? ` and change ${Object.keys(u.with).join(", ")}` : ""}`
    : `Change ${label(u)}: ${u.prop} → ${show(u.value)}`;
  const conflictText = u.conflict === "local_change" ? " (changed here too)" : u.conflict === "archived_locally" ? " (archived here)"
    : u.conflict === "collision" ? " (this workspace already has one under that key)" : u.conflict === "missing_locally" ? " (no longer here)" : "";
  return {
    path: u.path, kind: u.kind, ref: u.ref, change: u.change, ...(u.prop ? { prop: u.prop } : {}), ...(u.with ? { with: u.with } : {}),
    conflict: u.conflict, next: u.next, text: text + conflictText,
  };
}

/** Reads what the workspace now stores from `current`. */
export function advance(base: StoredBase, c: Pick<StoredChange, "path" | "change" | "prop" | "with" | "conflict" | "next">, current: Flat): void {
  if (c.conflict === "collision") return;
  const now = current.get(c.path)?.props;
  const t = base.template[c.path];
  const w = (base.workspace[c.path] ??= {});
  const take = (k: string) => { if (now && k in now) w[k] = now[k]; else delete w[k]; };
  switch (c.change) {
    case "create":
      base.template[c.path] = c.next;
      base.workspace[c.path] = now ? { ...now } : {};
      return;
    case "set":
      base.template[c.path] = t ? { ...t, props: { ...t.props, [c.prop!]: c.next.props[c.prop!] } } : c.next;
      take(c.prop!);
      return;
    case "archive":
      base.template[c.path] = { ...(t ?? c.next), props: { ...(t ?? c.next).props, archived: true } };
      take("archived");
      return;
    case "restore": {
      const props = { ...(t ?? c.next).props, archived: false, ...Object.fromEntries(Object.keys(c.with ?? {}).map((k) => [k, c.next.props[k]])) };
      base.template[c.path] = { ...(t ?? c.next), props };
      for (const k of ["archived", ...Object.keys(c.with ?? {})]) take(k);
      return;
    }
  }
}

/** The workspace already matched: nothing is applied. */
export function advanceNoop(base: StoredBase, n: Noop, current: Flat): void {
  const now = current.get(n.path)?.props;
  if (n.prop === null) {
    base.template[n.path] = n.next;
    base.workspace[n.path] = now ? { ...now } : {};
    return;
  }
  advance(base, { path: n.path, change: "set", prop: n.prop, conflict: null, next: n.next }, current);
}
