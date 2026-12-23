/**
 * Pure and client-safe, over working-day indexes (./workdays.ts); nothing here decides access. A task
 * covers working days s..e inclusive: its start boundary is s and its finish boundary e + 1.
 * For P → D (D waits for P) with a lag L in working days (negative allowed):
 * fs: D starts no earlier than P finishes, plus L
 * ss: D starts no earlier than P starts, plus L
 * ff: D finishes no earlier than P finishes, plus L
 * sf: D finishes no earlier than P starts, plus L
 */
export const DEP_TYPES = ["fs", "ss", "ff", "sf"] as const;
export type DepType = (typeof DEP_TYPES)[number];
export const isDepType = (v: unknown): v is DepType => typeof v === "string" && (DEP_TYPES as readonly string[]).includes(v);
/** In working days either way. */
export const LAG_MAX = 999;

export const DEP_TYPE_NAMES: Record<DepType, string> = {
  fs: "Finish to start", ss: "Start to start", ff: "Finish to finish", sf: "Start to finish",
};

export interface Span { s: number; e: number }
export interface Task extends Span {
  id: string;
  /** The board's "fixed dates" tick box: keeps its dates when a predecessor moves. */
  pinned?: boolean;
  /** False: the person may not change its dates, so it is never moved, and says so. */
  movable?: boolean;
  parent?: string | null;
}
export interface Dep { pred: string; succ: string; type: DepType; lag: number }

const usesStart = (t: DepType) => t === "ss" || t === "sf";
const boundsStart = (t: DepType) => t === "fs" || t === "ss";
/** Its start, or its finish. */
const anchor = (t: DepType, p: Span) => (usesStart(t) ? p.s : p.e + 1);

/** For a dependant of this length (e - s). */
export function earliestStart(d: Dep, pred: Span, length: number): number {
  const at = anchor(d.type, pred) + d.lag;
  return boundsStart(d.type) ? at : at - 1 - length;
}
/** In working days; negative: broken by that many. */
export function slackOf(d: Dep, pred: Span, succ: Span): number {
  return succ.s - earliestStart(d, pred, succ.e - succ.s);
}

export type SkipReason = "pinned" | "no_access";
export interface CascadeResult {
  /** The moved one first, then by id. */
  moves: Array<{ id: string; from: Span; to: Span }>;
  /** They keep their dates, and why. */
  skipped: Array<{ id: string; reason: SkipReason }>;
}
export class CascadeRefused extends Error {
  constructor(readonly reason: "parent_smaller" | "loop" | "too_many", readonly ids: string[] = []) { super(reason); }
}

/**
 * Every dependant shifts by the same working days as the boundary its dependency reads (the gap is kept),
 * keeps its length, and is never placed earlier than any predecessor allows. With several moved
 * predecessors it takes the latest shift. A pinned task, or one the person can't change, stops the shift
 * there. A parent that moves takes its children with it, and one a child moves past grows to cover it.
 * `limit` caps how many tasks may move.
 */
export function planCascade(tasks: Task[], deps: Dep[], id: string, to: Span, limit = 500): CascadeResult {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const moved = byId.get(id);
  if (!moved) return { moves: [], skipped: [] };
  const into = new Map<string, Dep[]>(), out = new Map<string, Dep[]>(), kids = new Map<string, Task[]>();
  for (const d of deps) {
    if (!byId.has(d.pred) || !byId.has(d.succ) || d.pred === d.succ) continue;
    (into.get(d.succ) ?? into.set(d.succ, []).get(d.succ)!).push(d);
    (out.get(d.pred) ?? out.set(d.pred, []).get(d.pred)!).push(d);
  }
  for (const t of tasks) if (t.parent && byId.has(t.parent)) (kids.get(t.parent) ?? kids.set(t.parent, []).get(t.parent)!).push(t);

  const cur = new Map<string, Span>();
  const at = (t: string): Span => cur.get(t) ?? byId.get(t)!;
  const shiftOf = (t: string) => { const c = cur.get(t); const o = byId.get(t)!; return c ? { ds: c.s - o.s, de: c.e - o.e } : { ds: 0, de: 0 }; };
  const skipped = new Map<string, SkipReason>();

  // It may move as a whole: its children come with it.
  const children = kids.get(id) ?? [];
  if (children.length && to.e - to.s !== moved.e - moved.s) {
    const lo = Math.min(...children.map((c) => c.s)), hi = Math.max(...children.map((c) => c.e));
    if (to.s > lo || to.e < hi) throw new CascadeRefused("parent_smaller", [id]);
  }
  cur.set(id, { s: to.s, e: to.e });
  // Before it grew to cover a child: what its children follow.
  const intent = new Map<string, number>();
  if (to.e - to.s === moved.e - moved.s) intent.set(id, to.s - moved.s);

  const queue: string[] = [id];
  const queued = new Set<string>([id]);
  const push = (t: string) => { if (!queued.has(t)) { queued.add(t); queue.push(t); } };
  let steps = 0;
  const budget = 50 * tasks.length + 1000;

  /** Never earlier than any predecessor allows. */
  const evaluate = (t: string): { span: Span; own: number } => {
    const task = byId.get(t)!;
    const len = task.e - task.s;
    let shift: number | null = null;
    for (const d of into.get(t) ?? []) {
      if (!cur.has(d.pred)) continue;
      const { ds, de } = shiftOf(d.pred);
      const s = usesStart(d.type) ? ds : de;
      shift = shift === null ? s : Math.max(shift, s);
    }
    const p = task.parent && cur.has(task.parent) ? intent.get(task.parent) : undefined;
    if (p) shift = shift === null ? p : Math.max(shift, p);
    let s = task.s + (shift ?? 0);
    for (const d of into.get(t) ?? []) s = Math.max(s, earliestStart(d, at(d.pred), len));
    const own = s - task.s;
    let span: Span = { s, e: s + len };
    // Where they will stand: moved ones where they went, fixed ones where they are, the rest following this
    // parent's own shift.
    for (const c of kids.get(t) ?? []) {
      const x = cur.get(c.id) ?? (c.pinned || c.movable === false ? c : { s: c.s + own, e: c.e + own });
      span = { s: Math.min(span.s, x.s), e: Math.max(span.e, x.e) };
    }
    return { span, own };
  };

  while (queue.length) {
    if (++steps > budget) throw new CascadeRefused("loop");
    const x = queue.shift()!;
    queued.delete(x);
    const task = byId.get(x)!;
    const next = new Set<string>([...(out.get(x) ?? []).map((d) => d.succ), ...(kids.get(x) ?? []).map((c) => c.id)]);
    if (task.parent && byId.has(task.parent)) next.add(task.parent);
    for (const t of next) {
      if (t === id) continue;
      const { span, own } = evaluate(t);
      const now = at(t);
      if (span.s === now.s && span.e === now.e) { skipped.delete(t); continue; }
      const tt = byId.get(t)!;
      if (tt.pinned || tt.movable === false) { skipped.set(t, tt.pinned ? "pinned" : "no_access"); continue; }
      cur.set(t, span);
      intent.set(t, own);
      skipped.delete(t);
      push(t);
    }
  }

  const moves = [...cur.entries()]
    .filter(([t, span]) => { const o = byId.get(t)!; return t === id || o.s !== span.s || o.e !== span.e; })
    .map(([t, span]) => ({ id: t, from: { s: byId.get(t)!.s, e: byId.get(t)!.e }, to: span }))
    .sort((a, b) => (a.id === id ? -1 : b.id === id ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (moves.length > limit) throw new CascadeRefused("too_many");
  return { moves, skipped: [...skipped.entries()].map(([t, reason]) => ({ id: t, reason })).sort((a, b) => (a.id < b.id ? -1 : 1)) };
}

/**
 * Tasks with no slack: the latest finish that pushes no dependant or the board's last day, less its
 * finish. A dependency between two critical tasks that leaves no room is critical too. Edges in a loop are
 * left out.
 */
export function criticalPath(tasks: Task[], deps: Dep[]): { tasks: string[]; deps: Array<{ pred: string; succ: string }> } {
  if (!tasks.length) return { tasks: [], deps: [] };
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const edges = deps.filter((d) => byId.has(d.pred) && byId.has(d.succ) && d.pred !== d.succ);
  const out = new Map<string, Dep[]>();
  const indeg = new Map<string, number>(tasks.map((t) => [t.id, 0]));
  for (const d of edges) { (out.get(d.pred) ?? out.set(d.pred, []).get(d.pred)!).push(d); indeg.set(d.succ, indeg.get(d.succ)! + 1); }
  // Kahn's order; whatever a loop holds back is left out.
  const order: string[] = [];
  const ready = tasks.filter((t) => indeg.get(t.id) === 0).map((t) => t.id);
  while (ready.length) {
    const x = ready.pop()!;
    order.push(x);
    for (const d of out.get(x) ?? []) { const n = indeg.get(d.succ)! - 1; indeg.set(d.succ, n); if (n === 0) ready.push(d.succ); }
  }
  const inOrder = new Set(order);
  const end = Math.max(...tasks.map((t) => t.e + 1));
  const lateFinish = new Map<string, number>();
  for (const x of [...order].reverse()) {
    const t = byId.get(x)!;
    const len = t.e - t.s + 1;
    let lf = end;
    for (const d of out.get(x) ?? []) {
      if (!inOrder.has(d.succ)) continue;
      const sLf = lateFinish.get(d.succ)!;
      const succ = byId.get(d.succ)!;
      // How late the dependant's bounded boundary may be, then how late ours may be.
      const bound = (boundsStart(d.type) ? sLf - (succ.e - succ.s + 1) : sLf) - d.lag;
      lf = Math.min(lf, usesStart(d.type) ? bound + len : bound);
    }
    lateFinish.set(x, lf);
  }
  const critical = new Set(order.filter((x) => lateFinish.get(x)! - (byId.get(x)!.e + 1) <= 0));
  return {
    tasks: tasks.filter((t) => critical.has(t.id)).map((t) => t.id),
    deps: edges.filter((d) => critical.has(d.pred) && critical.has(d.succ) && slackOf(d, byId.get(d.pred)!, byId.get(d.succ)!) <= 0)
      .map((d) => ({ pred: d.pred, succ: d.succ })),
  };
}
