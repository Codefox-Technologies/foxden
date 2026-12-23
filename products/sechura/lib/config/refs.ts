import { sql } from "drizzle-orm";
import type { Id } from "@/lib/core/types";
import { rows, type Tx } from "@/lib/db/tx";

/**
 * Stored definitions hold ids; the file holds what they name: a key, a choice's label, or a person / agent
 * / team marker. People are mapped (lib/config/principals.ts) before an operation is built. An id this
 * workspace doesn't name as configuration is left as it is, with a warning: it isn't portable.
 */

export type Marker = { $person: string } | { $agent: string } | { $team: string };
export type MarkerKind = "person" | "agent" | "team";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

export type IdIndex = Map<string, string | Marker>;

/** `hiddenBoards`: boards the reader can't see are left out, so a definition never names one. */
export async function loadIdIndex(tx: Tx, ws: Id, opts: { hiddenBoards?: ReadonlySet<Id> } = {}): Promise<IdIndex> {
  const index: IdIndex = new Map();
  const keyed = await rows<{ id: Id; key: string; kind: string }>(tx, sql`
    SELECT id, key, 'type' AS kind FROM object_type WHERE workspace_id = ${ws}
    UNION ALL SELECT id, key, 'field' FROM field WHERE workspace_id = ${ws} AND dropped_at IS NULL
    UNION ALL SELECT id, key, 'stage' FROM stage WHERE workspace_id = ${ws}
    UNION ALL SELECT id, key, 'board' FROM board WHERE workspace_id = ${ws}
    UNION ALL SELECT id, key, 'automation' FROM automation WHERE workspace_id = ${ws}
    UNION ALL SELECT id, key, 'approval_policy' FROM approval_policy WHERE workspace_id = ${ws}
    UNION ALL SELECT id, key, 'sla_policy' FROM sla_policy WHERE workspace_id = ${ws}
    UNION ALL SELECT id, key, 'calendar' FROM business_calendar WHERE workspace_id = ${ws}
    UNION ALL SELECT id, key, 'recurrence_rule' FROM recurrence_rule WHERE workspace_id = ${ws} AND key IS NOT NULL
    UNION ALL SELECT id, key, 'document_template' FROM document_template WHERE workspace_id = ${ws}
    UNION ALL SELECT id, key, 'email_template' FROM email_template WHERE workspace_id = ${ws}
    UNION ALL SELECT id, key, 'dashboard' FROM dashboard WHERE workspace_id = ${ws} AND key IS NOT NULL`);
  for (const k of keyed) if (!(k.kind === "board" && opts.hiddenBoards?.has(k.id))) index.set(k.id, k.key);
  const choices = await rows<{ id: string; label: string }>(tx, sql`
    SELECT c->>'id' AS id, c->>'label' AS label FROM field f, jsonb_array_elements(COALESCE(f.options->'choices', '[]'::jsonb)) c
    WHERE f.workspace_id = ${ws} AND f.dropped_at IS NULL`);
  for (const c of choices) if (c.id && c.label) index.set(c.id, c.label);
  // Staff only: a client, an automation's service principal and the System principal are no one a file can name.
  const people = await rows<{ id: Id; kind: string; email: string | null; key: string | null }>(tx, sql`
    SELECT id, kind, email, key FROM principal WHERE workspace_id = ${ws} AND kind IN ('member', 'guest', 'agent')`);
  for (const p of people) {
    if (p.kind === "agent" && p.key) index.set(p.id, { $agent: p.key });
    else if (p.email) index.set(p.id, { $person: p.email.toLowerCase() });
  }
  const teams = await rows<{ id: Id; key: string }>(tx, sql`SELECT id, key FROM team WHERE workspace_id = ${ws}`);
  for (const t of teams) index.set(t.id, { $team: t.key });
  return index;
}

/** An unknown id is kept and reported under `where`. */
export function toFileRefs(v: unknown, index: IdIndex, warn: (where: string) => void, where: string): unknown {
  if (typeof v === "string") {
    if (!isUuid(v)) return v;
    const to = index.get(v.toLowerCase());
    if (to === undefined) { warn(where); return v; }
    return typeof to === "string" ? to : { ...to };
  }
  if (Array.isArray(v)) return v.map((x, i) => toFileRefs(x, index, warn, `${where}[${i}]`));
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, toFileRefs(x, index, warn, `${where}.${k}`)]));
  }
  return v;
}

const markerOf = (v: unknown): { kind: MarkerKind; ref: string } | null => {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o);
  if (keys.length !== 1) return null;
  const [k] = keys;
  if ((k === "$person" || k === "$agent" || k === "$team") && typeof o[k] === "string") return { kind: k.slice(1) as MarkerKind, ref: o[k] as string };
  return null;
};

export function markersIn(v: unknown, out: Array<{ kind: MarkerKind; ref: string }> = []): Array<{ kind: MarkerKind; ref: string }> {
  const m = markerOf(v);
  if (m) out.push(m);
  else if (Array.isArray(v)) v.forEach((x) => markersIn(x, out));
  else if (v && typeof v === "object") Object.values(v).forEach((x) => markersIn(x, out));
  return out;
}

/** `to` makes an id or another marker. */
export function mapMarkers(v: unknown, to: (kind: MarkerKind, ref: string) => unknown): unknown {
  const m = markerOf(v);
  if (m) return to(m.kind, m.ref);
  if (Array.isArray(v)) return v.map((x) => mapMarkers(x, to));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, mapMarkers(x, to)]));
  return v;
}
