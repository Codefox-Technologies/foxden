import { canonical, same, sha256 } from "./canonical";
import type { EntityKind, EntityRef, Flat, FlatEntity } from "./flat";

/**
 * The three-way diff, as units: one entity's creation, one property, an archive or a restore. A plain file
 * import uses the workspace as its own base.
 * base: the template content accepted so far
 * next: the template's new content
 * current: the workspace now
 * applied: the workspace when each change was accepted, so a local edit is told apart from the form it
 * stores a template value in
 * A signature names the template's change, so a rejected one is recognised until the template changes it
 * again. A `noop` advances the base with nothing to apply.
 */

export type Conflict = "local_change" | "archived_locally" | "collision" | "missing_locally";
export type UnitChange = "create" | "set" | "archive" | "restore";

export interface Unit {
  signature: string;
  kind: EntityKind;
  path: string;
  ref: EntityRef;
  change: UnitChange;
  /** For choices, the merged list when the merge is clean. */
  prop?: string;
  value?: unknown;
  /** restore: properties the template changed, written with it. */
  with?: Record<string, unknown>;
  conflict: Conflict | null;
  /** For a removal, its base form, archived. */
  next: FlatEntity;
  /** The workspace's entity, if it has one. */
  current: FlatEntity | null;
}

export interface Noop { path: string; prop: string | null; next: FlatEntity }
export interface ThreeWay { units: Unit[]; noops: Noop[] }

/** Properties the template doesn't manage when its entity leaves them out. */
export const UNMANAGED_WHEN_ABSENT = new Set(["position", "colour", "owner", "card", "boards", "preset", "rank", "css", "page", "look", "folder", "notifyOnAssign", "schedule"]);

function signatureOf(u: Pick<Unit, "path" | "change" | "prop" | "with"> & { templateValue?: unknown }): string {
  return sha256(canonical({ path: u.path, change: u.change, prop: u.prop, value: u.templateValue, with: u.with }));
}

interface Choice { label: string; colour?: string; archived?: boolean }
const CHOICE_CONFLICT = Symbol("choice-conflict");

/**
 * By label. An option the template adds or recolours is taken unless the workspace changed that same
 * option differently; options the workspace added stay. Order: the workspace's, then the template's
 * additions.
 */
export function mergeChoiceLists(b: Choice[] | null, n: Choice[] | null, c: Choice[] | null): Choice[] | null | typeof CHOICE_CONFLICT {
  const byLabel = (xs: Choice[] | null) => new Map((xs ?? []).map((x) => [x.label.trim().toLowerCase(), x]));
  const B = byLabel(b), N = byLabel(n), C = byLabel(c);
  const labels = [...new Set([...C.keys(), ...N.keys(), ...B.keys()])];
  const out = new Map<string, Choice>();
  for (const l of labels) {
    const bv = B.get(l), nv = N.get(l), cv = C.get(l);
    let v: Choice | undefined;
    if (same(bv, nv)) v = cv;
    else if (same(cv, bv)) v = nv;
    else if (same(cv, nv)) v = cv;
    else return CHOICE_CONFLICT;
    if (v) out.set(l, v);
  }
  if (!c && !n) return null;
  const order = [...C.keys(), ...N.keys()].filter((l, i, a) => a.indexOf(l) === i && out.has(l));
  return order.map((l) => out.get(l)!);
}

/** Compared with what it stored then, else the base. */
function locallyChanged(prop: string, c: FlatEntity, a: FlatEntity | undefined, b: FlatEntity): boolean {
  const was = a && prop in a.props ? a.props[prop] : b.props[prop];
  return !same(c.props[prop], was);
}

export function threeWay(base: Flat, next: Flat, current: Flat, applied: Flat): ThreeWay {
  const units: Unit[] = [];
  const noops: Noop[] = [];
  const paths = [...new Set([...next.keys(), ...base.keys()])];
  // Creations in the template's order; removals (in base only) after.
  const orderOf = (p: string) => next.get(p)?.order ?? Number.MAX_SAFE_INTEGER;
  paths.sort((x, y) => orderOf(x) - orderOf(y));

  const unit = (u: Omit<Unit, "signature">, templateValue?: unknown) =>
    units.push({ ...u, signature: signatureOf({ path: u.path, change: u.change, prop: u.prop, with: u.with, templateValue }) });

  for (const path of paths) {
    const b = base.get(path);
    const n0 = next.get(path);
    if (!b && !n0) continue;
    const n: FlatEntity = n0 ?? { ...b!, props: { ...b!.props, archived: true } };
    const c = current.get(path) ?? null;
    const a = applied.get(path);
    const common = { kind: n.kind, path, ref: n.ref, next: n, current: c };

    if (!b) {
      if (!c) {
        unit({ ...common, change: "create", value: n.props, conflict: null }, n.props);
        continue;
      }
      // Collision: the workspace already has something under this key.
      const diffs = Object.keys(n.props).filter((k) => k !== "archived" && !same(c.props[k], n.props[k]));
      if (!diffs.length && c.props.archived === n.props.archived) {
        noops.push({ path, prop: null, next: n });
        continue;
      }
      if (c.props.archived && !n.props.archived) {
        const w = Object.fromEntries(diffs.map((k) => [k, n.props[k]]));
        unit({ ...common, change: "restore", with: w, conflict: "collision" });
        continue;
      }
      if (!c.props.archived && n.props.archived) {
        unit({ ...common, change: "archive", conflict: "collision" });
        continue;
      }
      for (const k of diffs) unit({ ...common, change: "set", prop: k, value: n.props[k], conflict: "collision" }, n.props[k]);
      continue;
    }

    const changed = Object.keys({ ...b.props, ...n.props }).filter((k) =>
      k !== "archived" && !(UNMANAGED_WHEN_ABSENT.has(k) && !(k in n.props)) && !same(b.props[k], n.props[k]));
    const archivedChanged = b.props.archived !== n.props.archived;
    if (!changed.length && !archivedChanged) continue;

    if (!c) {
      // Nothing to archive; otherwise make it again.
      if (n.props.archived) noops.push({ path, prop: null, next: n });
      else unit({ ...common, change: "create", value: n.props, conflict: "missing_locally" }, n.props);
      continue;
    }
    if (archivedChanged && n.props.archived) {
      if (c.props.archived) noops.push({ path, prop: null, next: n });
      else {
        const touched = Object.keys(c.props).some((k) => k !== "archived" && locallyChanged(k, c, a, b));
        unit({ ...common, change: "archive", conflict: touched ? "local_change" : null });
      }
      continue;
    }
    if (archivedChanged && !n.props.archived) {
      if (c.props.archived) unit({ ...common, change: "restore", conflict: null });
      else noops.push({ path, prop: "archived", next: n });
    } else if (c.props.archived && !b.props.archived) {
      // Bringing back what the workspace archived is a person's call.
      const w = Object.fromEntries(changed.map((k) => [k, n.props[k]]));
      unit({ ...common, change: "restore", with: w, conflict: "archived_locally" }, w);
      continue;
    } else if (c.props.archived) {
      // Archived in the template and here: nothing to change on it.
      noops.push({ path, prop: null, next: n });
      continue;
    }
    for (const k of changed) {
      if (same(c.props[k], n.props[k])) { noops.push({ path, prop: k, next: n }); continue; }
      if (k === "choices") {
        const merged = mergeChoiceLists(b.props[k] as Choice[] | null, n.props[k] as Choice[] | null, c.props[k] as Choice[] | null);
        if (merged !== CHOICE_CONFLICT) {
          if (same(merged, c.props[k])) noops.push({ path, prop: k, next: n });
          else unit({ ...common, change: "set", prop: k, value: merged, conflict: null }, n.props[k]);
          continue;
        }
      }
      unit({ ...common, change: "set", prop: k, value: n.props[k], conflict: locallyChanged(k, c, a, b) ? "local_change" : null }, n.props[k]);
    }
  }
  return { units, noops };
}
