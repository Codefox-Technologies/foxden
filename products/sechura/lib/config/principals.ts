import { sql } from "drizzle-orm";
import type { Id } from "@/lib/core/types";
import { rows, type Tx } from "@/lib/db/tx";
import { validationError, type Issue } from "@/lib/changesets/ops";
import { mapMarkers, markersIn, type MarkerKind } from "./refs";
import { WORKSPACE_SECTIONS } from "./sections";
import type { CoreFile } from "./sections/core";

export type PrincipalKind = MarkerKind;
export interface PrincipalUse { kind: PrincipalKind; ref: string; where: string[] }
export type PrincipalMapping = Record<string, string>;

const norm = (kind: PrincipalKind, ref: string) => (kind === "person" ? ref.trim().toLowerCase() : ref.trim());
/** An email is a person, anything else an agent's key. */
const kindOfRef = (ref: string): PrincipalKind => (ref.includes("@") ? "person" : "agent");

function policyTeams(def: unknown): string[] {
  const out: string[] = [];
  const d = (def ?? {}) as { steps?: Array<{ approvers?: Array<{ by?: string; team?: unknown }> }>; escalateTo?: Array<{ by?: string; team?: unknown }> };
  for (const a of [...(d.steps ?? []).flatMap((s) => s.approvers ?? []), ...(d.escalateTo ?? [])]) {
    if (a?.by === "team" && typeof a.team === "string") out.push(a.team);
  }
  return out;
}

/**
 * `role` names a TEAM by key here, so it is listed, mapped and checked at import, never left to fail at
 * delivery. (An approval policy's own `role` is the workspace role: not a team.)
 */
function mapRoleTeams(v: unknown, fn: (team: string) => string): unknown {
  if (Array.isArray(v)) return v.map((x) => mapRoleTeams(x, fn));
  if (!v || typeof v !== "object") return v;
  const o = v as Record<string, unknown>;
  const out = Object.fromEntries(Object.entries(o).map(([k, x]) => [k, mapRoleTeams(x, fn)]));
  if (o.by === "role" && typeof o.role === "string") out.role = fn(o.role);
  return out;
}
function roleTeams(def: unknown): string[] {
  const out: string[] = [];
  mapRoleTeams(def, (t) => { out.push(t); return t; });
  return out;
}

export function principalUses(file: CoreFile): PrincipalUse[] {
  const uses = new Map<string, PrincipalUse>();
  const add = (kind: PrincipalKind, ref: string, where: string) => {
    const k = `${kind}:${norm(kind, ref)}`;
    const u = uses.get(k) ?? { kind, ref: norm(kind, ref), where: [] };
    u.where.push(where);
    uses.set(k, u);
  };
  const markers = (v: unknown, where: string) => { for (const m of markersIn(v)) add(m.kind, m.ref, where); };
  for (const b of file.boards ?? []) {
    if (b.owner) add(kindOfRef(b.owner), b.owner, `boards.${b.key}.owner`);
    for (const m of b.members ?? []) add(kindOfRef(m.principal), m.principal, `boards.${b.key}.members`);
    for (const v of b.views ?? []) markers(v.definition, `boards.${b.key}.views.${v.key}`);
  }
  for (const t of file.types ?? []) {
    for (const f of t.fields ?? []) {
      markers(f.default, `types.${t.key}.${f.key}.default`);
      for (const s of f.stages ?? []) markers(s.entryRule, `types.${t.key}.${f.key}.${s.key}.entryRule`);
    }
  }
  for (const a of file.automations ?? []) {
    markers(a.definition, `automations.${a.key}`);
    for (const t of roleTeams(a.definition)) add("team", t, `automations.${a.key}`);
  }
  for (const p of file.approvalPolicies ?? []) {
    markers(p.definition, `approvalPolicies.${p.key}`);
    for (const t of policyTeams(p.definition)) add("team", t, `approvalPolicies.${p.key}`);
  }
  for (const r of file.recurrenceRules ?? []) markers(r.definition, `recurrenceRules.${r.key}`);
  for (const p of file.slaPolicies ?? []) markers(p.definition, `slaPolicies.${p.key}`);
  for (const d of file.dashboards ?? []) {
    if (d.owner) add("person", d.owner, `dashboards.${d.key}.owner`);
    markers(d.widgets, `dashboards.${d.key}`);
  }
  for (const s of WORKSPACE_SECTIONS) if (s.io) markers((file as Record<string, unknown>)[s.key], s.key);
  return [...uses.values()];
}

export interface Resolved { kind: PrincipalKind; id: Id; ref: string }
/** `kind:ref` (the file's reference, normalised) → this workspace's principal. */
export type PrincipalMap = Map<string, Resolved>;
export const mapKey = (kind: PrincipalKind, ref: string) => `${kind}:${norm(kind, ref)}`;

/**
 * Refuses with one `unmapped_principal` issue per reference if any is left. A person is an active member
 * or guest, never a client. Nothing is written.
 */
export async function resolvePrincipals(tx: Tx, ws: Id, uses: PrincipalUse[], mapping: PrincipalMapping = {}): Promise<PrincipalMap> {
  const lookup = new Map(Object.entries(mapping).map(([k, v]) => [k.trim().toLowerCase(), v.trim()]));
  const people = await rows<{ id: Id; email: string }>(tx, sql`
    SELECT id, lower(email) AS email FROM principal WHERE workspace_id = ${ws} AND kind IN ('member', 'guest') AND deactivated_at IS NULL AND email IS NOT NULL`);
  const agents = await rows<{ id: Id; key: string }>(tx, sql`
    SELECT id, key FROM principal WHERE workspace_id = ${ws} AND kind = 'agent' AND deactivated_at IS NULL AND key IS NOT NULL`);
  const teams = await rows<{ id: Id; key: string }>(tx, sql`SELECT id, key FROM team WHERE workspace_id = ${ws} AND archived_at IS NULL`);
  const byKind: Record<PrincipalKind, Map<string, Id>> = {
    person: new Map(people.map((p) => [p.email, p.id])),
    agent: new Map(agents.map((a) => [a.key, a.id])),
    team: new Map(teams.map((t) => [t.key, t.id])),
  };
  const out: PrincipalMap = new Map();
  const issues: Issue[] = [];
  for (const u of uses) {
    // A key may name its kind (`agent:ops`, `team:ops`): that wins over a bare key, which maps every kind.
    const to = norm(u.kind, lookup.get(`${u.kind}:${u.ref.toLowerCase()}`) ?? lookup.get(u.ref.toLowerCase()) ?? u.ref);
    const id = byKind[u.kind].get(to);
    if (id) out.set(mapKey(u.kind, u.ref), { kind: u.kind, id, ref: to });
    else issues.push({
      path: ["principals", `${u.kind}:${u.ref}`], code: "unmapped_principal",
      message: `${u.kind === "person" ? "Nobody here has the email" : u.kind === "agent" ? "No agent here has the key" : "No team here has the key"} ${u.ref} (used by ${u.where.slice(0, 3).join(", ")}${u.where.length > 3 ? `, and ${u.where.length - 3} more` : ""}). Map it to someone, or remove it from the file.`,
    });
  }
  if (issues.length) throw validationError(issues, `${issues.length} ${issues.length === 1 ? "person, agent or team" : "people, agents or teams"} in the file ${issues.length === 1 ? "isn't" : "aren't"} in this workspace. Map ${issues.length === 1 ? "it" : "them"} first.`);
  return out;
}

/** Markers stay markers; `toIds` makes them ids. */
export function applyMapping(file: CoreFile, map: PrincipalMap): CoreFile {
  const ref = (kind: PrincipalKind, r: string) => map.get(mapKey(kind, r))?.ref ?? r;
  const markers = (v: unknown) => mapMarkers(v, (kind, r) => ({ [`$${kind}`]: ref(kind, r) }));
  const teamsIn = (def: unknown): unknown => {
    const d = markers(def) as Record<string, unknown> | null;
    if (!d || typeof d !== "object") return d;
    const fix = (a: Record<string, unknown>) => (a?.by === "team" && typeof a.team === "string" ? { ...a, team: ref("team", a.team) } : a);
    const steps = Array.isArray(d.steps) ? d.steps.map((s: Record<string, unknown>) => ({ ...s, ...(Array.isArray(s.approvers) ? { approvers: s.approvers.map(fix) } : {}) })) : d.steps;
    const escalateTo = Array.isArray(d.escalateTo) ? d.escalateTo.map(fix) : d.escalateTo;
    return { ...d, ...(steps !== undefined ? { steps } : {}), ...(escalateTo !== undefined ? { escalateTo } : {}) };
  };
  return {
    ...file,
    types: file.types?.map((t) => ({ ...t, fields: t.fields?.map((f) => ({
      ...f, ...(f.default !== undefined ? { default: markers(f.default) } : {}),
      stages: f.stages?.map((s) => ({ ...s, ...(s.entryRule !== undefined ? { entryRule: markers(s.entryRule) } : {}) })),
    })) })),
    boards: file.boards?.map((b) => ({
      ...b, ...(b.owner ? { owner: ref(kindOfRef(b.owner), b.owner) } : {}),
      members: b.members?.map((m) => ({ ...m, principal: ref(kindOfRef(m.principal), m.principal) })),
      views: b.views?.map((v) => ({ ...v, definition: markers(v.definition) as typeof v.definition })),
    })),
    automations: file.automations?.map((a) => ({ ...a, definition: mapRoleTeams(markers(a.definition), (t) => ref("team", t)) })),
    approvalPolicies: file.approvalPolicies?.map((p) => ({ ...p, definition: teamsIn(p.definition) })),
    recurrenceRules: file.recurrenceRules?.map((r) => ({ ...r, definition: markers(r.definition) })),
    slaPolicies: file.slaPolicies?.map((p) => ({ ...p, definition: markers(p.definition) })),
    dashboards: file.dashboards?.map((d) => ({ ...d, ...(d.owner ? { owner: ref("person", d.owner) } : {}), widgets: markers(d.widgets) as typeof d.widgets })),
    ...Object.fromEntries(WORKSPACE_SECTIONS.flatMap((s) => {
      const v = (file as Record<string, unknown>)[s.key];
      return s.io && v !== undefined ? [[s.key, markers(v)]] : [];
    })),
  };
}

/** Every reference was mapped already. */
export function toIds(v: unknown, map: PrincipalMap): unknown {
  const byTarget = new Map([...map.values()].map((x) => [mapKey(x.kind, x.ref), x.id]));
  return mapMarkers(v, (kind, r) => {
    const id = byTarget.get(mapKey(kind, r));
    if (!id) throw new Error(`unmapped ${kind} ${r}`);
    return id;
  });
}
