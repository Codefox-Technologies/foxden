import { AutomationDefinition } from "@/lib/automations/contract";
import { DomainError } from "@/lib/core/errors";
import { normaliseTypeSettings } from "@/lib/core/roles";
import { WORKSPACE_SECTIONS } from "./sections";
import type { CoreFile } from "./sections/core";
import type { WorkspaceSection } from "./workspace-file";

/**
 * The workspace file as a flat map of entities for diffs. Properties take one normal form: absent ones
 * with a default take it, so a hand-written file and an export compare equal; the few not managed when
 * absent are left out. `archived` is always a boolean.
 * `scopes` are the lists the file holds: an import archives what such a list doesn't name; an absent list
 * says nothing.
 */

export type CoreKind =
  | "type" | "field" | "stage" | "board" | "member" | "view" | "automation" | "approvalPolicy" | "calendar"
  | "slaPolicy" | "recurrenceRule" | "documentTemplate" | "emailTemplate" | "dashboard";
export const CORE_KINDS: readonly CoreKind[] = [
  "type", "field", "stage", "board", "member", "view", "automation", "approvalPolicy", "calendar",
  "slaPolicy", "recurrenceRule", "documentTemplate", "emailTemplate", "dashboard",
];
/** A core kind, or one a registered section's `io` declares (lib/config/section-io.ts). */
export type EntityKind = CoreKind | (string & {});
export const isCoreKind = (k: string): k is CoreKind => (CORE_KINDS as readonly string[]).includes(k);

export interface EntityRef { type?: string; field?: string; board?: string; key: string }

export interface FlatEntity {
  kind: EntityKind;
  path: string;
  ref: EntityRef;
  scope: string;
  props: Record<string, unknown>;
  /** So creations keep the file's order. */
  order: number;
}
export type Flat = Map<string, FlatEntity>;
export interface FlatFile { entities: Flat; scopes: Set<string> }

const sortedUnique = (xs: readonly string[] | undefined) => [...new Set(xs ?? [])].sort();

/** Drops undefined members, so `{a: 1, b: undefined}` and `{a: 1}` are one value. */
function compact<T extends Record<string, unknown>>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}

/**
 * As publishing stores it, so a hand-written definition compares equal to its stored form. One the
 * contract doesn't parse is left as written.
 */
function withContractDefaults(def: unknown): unknown {
  const r = AutomationDefinition.safeParse(def);
  return r.success ? r.data : def;
}

export function flatten(file: CoreFile, sections: readonly WorkspaceSection[] = WORKSPACE_SECTIONS): FlatFile {
  const entities: Flat = new Map();
  const scopes = new Set<string>();
  let order = 0;
  const add = (kind: EntityKind, path: string, ref: EntityRef, scope: string, props: Record<string, unknown>) => {
    // A pasted file may list the same entry twice.
    if (entities.has(path)) throw new DomainError("validation", `The file lists ${path} twice.`, { path });
    entities.set(path, { kind, path, ref, scope, props: compact(props), order: order++ });
  };
  const archived = (x: { archived?: true }) => x.archived === true;

  if (file.calendars) {
    scopes.add("section:calendars");
    for (const c of file.calendars) {
      add("calendar", `calendar:${c.key}`, { key: c.key }, "section:calendars", { name: c.name, isDefault: c.isDefault ?? false, definition: c.definition, archived: archived(c) });
    }
  }
  if (file.types) {
    scopes.add("section:types");
    for (const t of file.types) {
      const settings = normaliseTypeSettings(t.settings);
      add("type", `type:${t.key}`, { key: t.key }, "section:types", {
        name: t.name, numberPrefix: t.numberPrefix, allowedParents: sortedUnique(t.allowedParents),
        settings: Object.keys(settings).length ? settings : null, archived: archived(t),
      });
      if (!t.fields) continue;
      scopes.add(`fields:${t.key}`);
      for (const f of t.fields) {
        const { choices, participant, notifyOnAssign, formula, ...rest } = f.options ?? {};
        const options = compact(rest as Record<string, unknown>);
        add("field", `field:${t.key}/${f.key}`, { type: t.key, key: f.key }, `fields:${t.key}`, {
          name: f.name, type: f.type, description: f.description ?? null, required: f.required ?? false, unique: f.unique ?? false,
          locked: f.locked ?? false, default: f.default ?? null, validation: f.validation ?? null,
          choices: choices ? choices.map((c) => compact({ label: c.label, colour: c.colour, archived: c.archived })) : null,
          participant: !!participant, notifyOnAssign, formula: formula ?? null, options, position: f.position, archived: archived(f),
        });
        if (!f.stages) continue;
        scopes.add(`stages:${t.key}/${f.key}`);
        for (const s of f.stages) {
          add("stage", `stage:${t.key}/${f.key}/${s.key}`, { type: t.key, field: f.key, key: s.key }, `stages:${t.key}/${f.key}`, {
            label: s.label, category: s.category, entryRule: s.entryRule ?? null, colour: s.colour, position: s.position, archived: archived(s),
          });
        }
      }
    }
  }
  if (file.boards) {
    scopes.add("section:boards");
    for (const b of file.boards) {
      add("board", `board:${b.key}`, { key: b.key }, "section:boards", {
        name: b.name, objectType: b.objectType, visibility: b.visibility, editPreset: b.editPreset, description: b.description ?? null,
        owner: b.owner?.toLowerCase(), card: b.card, archived: archived(b),
        // Not managed when absent (diff.ts UNMANAGED_WHEN_ABSENT).
        ...(b.look !== undefined ? { look: b.look ?? null } : {}), ...(b.folder !== undefined ? { folder: b.folder ?? null } : {}),
        ...(b.position !== undefined ? { position: b.position } : {}),
        ...(b.schedule !== undefined ? { schedule: b.schedule ?? null } : {}),
      });
      if (b.members) {
        scopes.add(`members:${b.key}`);
        for (const m of b.members) {
          const who = m.principal.toLowerCase();
          add("member", `member:${b.key}/${who}`, { board: b.key, key: who }, `members:${b.key}`, { preset: m.preset, archived: false });
        }
      }
      if (b.views) {
        scopes.add(`views:${b.key}`);
        for (const v of b.views) {
          add("view", `view:${b.key}/${v.key}`, { board: b.key, key: v.key }, `views:${b.key}`, { name: v.name, kind: v.kind, definition: v.definition, position: v.position, archived: archived(v) });
        }
      }
    }
  }
  const simple = <T extends { key: string; archived?: true }>(list: T[] | undefined, kind: EntityKind, section: string, props: (x: T) => Record<string, unknown>) => {
    if (!list) return;
    scopes.add(`section:${section}`);
    for (const x of list) add(kind, `${kind}:${x.key}`, { key: x.key }, `section:${section}`, { ...props(x), archived: archived(x) });
  };
  simple(file.approvalPolicies, "approvalPolicy", "approvalPolicies", (p) => ({ name: p.name, objectType: p.objectType, definition: p.definition }));
  simple(file.slaPolicies, "slaPolicy", "slaPolicies", (p) => ({ name: p.name, objectType: p.objectType, definition: p.definition, rank: p.rank }));
  simple(file.documentTemplates, "documentTemplate", "documentTemplates", (t) => ({ name: t.name, objectType: t.objectType, body: t.body, css: t.css, page: t.page }));
  simple(file.emailTemplates, "emailTemplate", "emailTemplates", (t) => ({ name: t.name, subject: t.subject, body: t.body }));
  simple(file.recurrenceRules, "recurrenceRule", "recurrenceRules", (r) => ({ definition: r.definition }));
  simple(file.automations, "automation", "automations", (a) => ({
    name: a.name, objectType: a.objectType, definition: withContractDefaults(a.definition), boards: a.boards ? sortedUnique(a.boards) : undefined, preset: a.preset,
  }));
  simple(file.dashboards, "dashboard", "dashboards", (d) => ({ name: d.name, widgets: d.widgets, owner: d.owner?.toLowerCase() }));
  for (const s of sections) {
    const value = (file as Record<string, unknown>)[s.key];
    if (!s.io || value === undefined) continue;
    scopes.add(`section:${s.key}`);
    for (const e of s.io.entities(value)) add(e.kind, e.path, e.ref, `section:${s.key}`, { archived: false, ...e.props });
  }
  return { entities, scopes };
}
