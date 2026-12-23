import { sql } from "drizzle-orm";
import { oncePerSnapshot, one, rows, type Tx } from "@/lib/db/tx";
import { DomainError } from "../errors";
import type { FieldOptions, FieldTypeKey, Id } from "../types";

/**
 * Which inputs each computed field reads, on which records, and in what settle order. Cached per
 * configuration revision.
 * An INPUT is (object type, name), where name is a field id or "title", "number", "$archived", "$parent",
 * "$time" (time entries), "$board" (the record moved boards).
 * HOW a change reaches the records holding the field:
 * self: the same record
 * linkFrom: records with an edge (from = them, to = changed record)
 * linkTo: records with an edge (from = changed record, to = them)
 * parent: the changed record's parent
 */
export type How = { k: "self" } | { k: "linkFrom"; edgeField: Id } | { k: "linkTo"; edgeField: Id } | { k: "parent" };

export interface CNode {
  fieldId: Id;
  typeId: Id;
  type: Extract<FieldTypeKey, "formula" | "lookup" | "rollup" | "ai">;
  options: FieldOptions;
  /** 0 for fields that read no computed field; else 1 + the highest rank read. Settle order. */
  rank: number;
  inputs: Array<{ typeId: Id; input: string; how: How }>;
  /** Which side of the edge this field's record is on. */
  edge: { field: Id; side: "from" | "to"; boards?: Id[] } | null;
  /** The link target or sub-record type. */
  srcType: Id | null;
  /**
   * Types whose records can appear in STORED source sets: what the definition reads now, plus
   * `priorSourceTypes`. Operand checks use this while any value may be stale, `naturalTypes` after.
   */
  sourceTypes: Id[];
  naturalTypes: Id[];
  /** Every computed field this one reads, transitively. */
  upstream: Id[];
}

export interface Graph {
  nodes: Map<Id, CNode>;
  byType: Map<Id, CNode[]>;
  /** `${typeId}:${input}` → the computed fields that read it, and how. */
  dependents: Map<string, Array<{ node: CNode; how: How }>>;
  /** Edge field id → computed fields that read across it. */
  linkEdges: Map<Id, Array<{ node: CNode; side: "from" | "to" }>>;
}

const cache = new Map<string, Graph>();
const EMPTY: Graph = { nodes: new Map(), byType: new Map(), dependents: new Map(), linkEdges: new Map() };

export const cycleError = () => new DomainError("validation", "That would make computed fields depend on each other in a loop.", { reason: "cycle" });

/**
 * Throws on a cycle. `fresh`: neither read from nor written to the cache, for a command comparing the
 * graph before and after its own field edits, which don't move the cache key.
 */
export function loadGraph(tx: Tx, workspaceId: Id, opts: { fresh?: boolean } = {}): Promise<Graph> {
  // A fresh graph is never shared.
  return opts.fresh ? readGraph(tx, workspaceId, opts) : oncePerSnapshot(tx, loadGraph, workspaceId, () => readGraph(tx, workspaceId, opts));
}

async function readGraph(tx: Tx, workspaceId: Id, opts: { fresh?: boolean }): Promise<Graph> {
  const w = await one<{ rev: string; x: string }>(tx, sql`SELECT config_revision::text AS rev, xmin::text AS x FROM workspace WHERE id = ${workspaceId}`);
  if (!w) return EMPTY;
  // xmin is in the key: a rolled-back revision bump must never be served later.
  const key = `${workspaceId}:${w.rev}:${w.x}`;
  const hit = opts.fresh ? undefined : cache.get(key);
  if (hit) return hit;
  const fields = await rows<{ id: Id; object_type_id: Id; type: CNode["type"]; options: FieldOptions }>(tx, sql`
    SELECT id, object_type_id, type, options FROM field
    WHERE workspace_id = ${workspaceId} AND dropped_at IS NULL AND archived_at IS NULL AND type IN ('formula','lookup','rollup','ai')`);
  const viaIds = [...new Set(fields.map((f) => f.options.via).filter((v): v is Id => !!v && v !== "children" && v !== "self"))];
  const links = viaIds.length ? await rows<{ id: Id; object_type_id: Id; options: FieldOptions }>(tx, sql`
    SELECT id, object_type_id, options FROM field WHERE id = ANY(ARRAY[${sql.join(viaIds.map((i) => sql`${i}`), sql`, `)}]::uuid[])`) : [];
  const g = buildGraph(fields.map((f) => ({ fieldId: f.id, typeId: f.object_type_id, type: f.type, options: f.options ?? {} })),
    new Map(links.map((l) => [l.id, { typeId: l.object_type_id, options: l.options ?? {} }])));
  if (opts.fresh) return g;
  cache.set(key, g);
  if (cache.size > 200) cache.delete(cache.keys().next().value!);
  return g;
}

export interface FieldMeta { fieldId: Id; typeId: Id; type: CNode["type"]; options: FieldOptions }

/** Throws `cycleError` on a loop. */
export function buildGraph(fields: FieldMeta[], links: Map<Id, { typeId: Id; options: FieldOptions }>): Graph {
  const nodes = new Map<Id, CNode>();
  for (const f of fields) {
    const o = f.options;
    const inputs: CNode["inputs"] = [];
    let edge: CNode["edge"] = null;
    let srcType: Id | null = null;
    if (f.type === "formula") {
      for (const ref of refsOf(o)) inputs.push({ typeId: f.typeId, input: ref, how: { k: "self" } });
    } else if (f.type === "ai") {
      // Its own record only, like a formula.
      for (const ref of aiInputsOf(o)) inputs.push({ typeId: f.typeId, input: ref, how: { k: "self" } });
    } else if (o.via === "self") {
      inputs.push({ typeId: f.typeId, input: "$time", how: { k: "self" } });
    } else if (o.via === "children") {
      srcType = o.childType ?? null;
      if (srcType) for (const i of [o.sourceField, "$archived", "$parent"]) if (i) inputs.push({ typeId: srcType, input: i, how: { k: "parent" } });
    } else if (o.via) {
      const v = links.get(o.via);
      if (v) {
        srcType = o.sourceType ?? v.options.targetObjectTypeId ?? null;
        const inverse = v.options.inverseOf;
        edge = inverse ? { field: inverse, side: "to" } : { field: o.via, side: "from" };
        if (v.options.targetBoardIds) edge.boards = v.options.targetBoardIds;
        const how: How = inverse ? { k: "linkTo", edgeField: inverse } : { k: "linkFrom", edgeField: o.via };
        if (srcType) for (const i of [o.sourceField, "$archived", edge.boards && "$board"]) if (i) inputs.push({ typeId: srcType, input: i, how });
      }
    }
    nodes.set(f.fieldId, {
      fieldId: f.fieldId, typeId: f.typeId, type: f.type, options: o, rank: -1, inputs, edge, srcType,
      sourceTypes: [...new Set([...(srcType ? [srcType] : []), ...(o.priorSourceTypes ?? [])])], naturalTypes: srcType ? [srcType] : [], upstream: [],
    });
  }

  // A grey node reached again is a cycle.
  const state = new Map<Id, "grey" | "black">();
  const visit = (n: CNode): void => {
    const s = state.get(n.fieldId);
    if (s === "black") return;
    if (s === "grey") throw cycleError();
    state.set(n.fieldId, "grey");
    let rank = 0;
    const types = new Set(n.sourceTypes);
    const natural = new Set(n.naturalTypes);
    const upstream = new Set<Id>();
    for (const i of n.inputs) {
      const up = nodes.get(i.input);
      if (!up) continue;
      visit(up);
      rank = Math.max(rank, up.rank + 1);
      for (const t of up.sourceTypes) types.add(t);
      for (const t of up.naturalTypes) natural.add(t);
      upstream.add(up.fieldId);
      for (const u of up.upstream) upstream.add(u);
    }
    n.rank = rank;
    n.sourceTypes = [...types].sort();
    n.naturalTypes = [...natural].sort();
    n.upstream = [...upstream];
    state.set(n.fieldId, "black");
  };
  for (const n of nodes.values()) visit(n);

  const g: Graph = { nodes, byType: new Map(), dependents: new Map(), linkEdges: new Map() };
  for (const n of nodes.values()) {
    g.byType.set(n.typeId, [...(g.byType.get(n.typeId) ?? []), n]);
    for (const i of n.inputs) {
      const k = `${i.typeId}:${i.input}`;
      g.dependents.set(k, [...(g.dependents.get(k) ?? []), { node: n, how: i.how }]);
    }
    if (n.edge) g.linkEdges.set(n.edge.field, [...(g.linkEdges.get(n.edge.field) ?? []), { node: n, side: n.edge.side }]);
  }
  for (const list of g.byType.values()) list.sort((a, b) => a.rank - b.rank);
  return g;
}

/** Field ids, "title", and "$board" for a suggest-assignee column. */
export function aiInputsOf(o: FieldOptions): string[] {
  const ai = o.ai;
  if (!ai) return [];
  return [...new Set([...ai.inputs, ...(ai.task === "suggest_assignee" ? ["$board"] : [])])];
}

/** A formula's references: field ids and record attributes. */
export function refsOf(o: FieldOptions): string[] {
  const out = new Set<string>();
  const walk = (n: unknown): void => {
    if (!n || typeof n !== "object") return;
    const x = n as { k?: string; f?: string; a?: unknown; b?: unknown; args?: unknown[] };
    if (x.k === "ref" && typeof x.f === "string") out.add(x.f);
    walk(x.a);
    walk(x.b);
    for (const a of x.args ?? []) walk(a);
  };
  walk(o.expr);
  return [...out];
}
