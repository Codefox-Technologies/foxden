import type { GraphModel } from "./model";

/**
 * The Path lens's pure half (§7.4): the route's answer (`GET /api/graph/path`) turned into what the
 * canvas lights and what the live region says. No DOM; `path.test.ts` holds it.
 */
export interface PathEnd {
  id: string;
  title: string;
}
export interface PathStep {
  /** The page the link is written in, and the page it names. */
  from: string;
  to: string;
  type: string | null;
}
export type PathAnswer =
  | { found: true; pages: PathEnd[]; hops: PathStep[]; maxSteps?: number }
  | { found: false; reason: "too-far" | "not-connected"; steps: number; maxSteps?: number };

export interface PathRow {
  page: PathEnd;
  /** How this page is reached from the previous one; null on the first row. */
  via: { word: "links to" | "linked from"; type: string | null } | null;
}

/** The chain as rows: each page after the first with whether the link runs on from the page before it or back to it. */
export function pathRows(answer: Extract<PathAnswer, { found: true }>): PathRow[] {
  return answer.pages.map((page, i) => {
    if (i === 0) return { page, via: null };
    const hop = answer.hops[i - 1];
    const prev = answer.pages[i - 1]!.id;
    const forward = !hop || hop.from === prev;
    return { page, via: { word: forward ? "links to" : "linked from", type: hop?.type ?? null } };
  });
}

/** What the canvas lights: the pages on the path and the merged pairs between consecutive ones, as 0/1 masks over `model`. */
export function pathMask(model: GraphModel, answer: PathAnswer | null | undefined): { nodes: Uint8Array; pairs: Uint8Array; order: number[] } {
  const nodes = new Uint8Array(model.n);
  const pairs = new Uint8Array(model.pairs.length);
  const order: number[] = [];
  if (!answer || !answer.found) return { nodes, pairs, order };
  const index = new Map<string, number>();
  model.payload.nodes.id.forEach((id, i) => index.set(id, i));
  for (const p of answer.pages) {
    const i = index.get(p.id);
    if (i === undefined) continue;
    nodes[i] = 1;
    order.push(i);
  }
  for (let k = 1; k < order.length; k++) {
    const a = Math.min(order[k - 1]!, order[k]!);
    const b = Math.max(order[k - 1]!, order[k]!);
    const pair = model.pairs.findIndex((q) => q.a === a && q.b === b);
    if (pair >= 0) pairs[pair] = 1;
  }
  return { nodes, pairs, order };
}

const plural = (n: number) => `${n} ${n === 1 ? "step" : "steps"}`;

/** The live-region sentence: "3 steps: A links to B, B linked from C ...". */
export function describePath(answer: PathAnswer, limit = 6): string {
  if (!answer.found) {
    return answer.reason === "not-connected" ? "These pages are not connected." : `No path within ${answer.maxSteps ?? answer.steps} steps.`;
  }
  if (!answer.hops.length) return "These are the same page.";
  const rows = pathRows(answer);
  const parts = rows.slice(1).map((r, i) => `${rows[i]!.page.title} ${r.via!.word}${r.via!.type ? ` (${r.via!.type})` : ""} ${r.page.title}`);
  const shown = parts.slice(0, limit);
  return `${plural(answer.hops.length)}: ${shown.join(", ")}${parts.length > limit ? `, and ${parts.length - limit} more` : ""}.`;
}
