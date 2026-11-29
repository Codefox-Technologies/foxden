/**
 * The graph by keyboard (design §7.4, and the screen's accessibility): a page has the focus, its
 * neighbours are a list to move along, and Enter steps to the one chosen, so anyone can walk the graph
 * the way an agent does through `related`. Pure: the screen keeps the state and says what this
 * returns in its live region. With the suite layer, a record is an item too (`recordItem`): a page's
 * neighbours include the records it links to, and a record's are the pages linking it.
 */
import { itemDegree, itemTitle, recordItem, recordOf, recordPlace, type GraphModel } from "./model";

export interface Neighbour {
  /** An item: a page's index, or a record's (`recordItem`). */
  node: number;
  /** `to`: the focused page links to it; `from`: it links to the focused page; `both`. */
  direction: "to" | "from" | "both";
  /** The typed links' names between the two, if any. */
  types: string[];
}

/** The focused item's neighbours among the shown pages and `records`, the best connected first. */
export function neighboursOf(model: GraphModel, i: number, shown: Uint8Array, records?: Uint8Array): Neighbour[] {
  const { types } = model.payload;
  const out = new Map<number, Neighbour>();
  const suite = model.suite;
  const r = recordOf(model, i);
  const names = (list: number[]) => list.map((t) => suite!.payload.types[t]!);
  if (r >= 0) {
    for (const k of suite!.incident[r]!) {
      const p = suite!.pairs[k]!;
      if (shown[p.page]) out.set(p.page, { node: p.page, direction: "from", types: names(p.types) });
    }
    return sortNeighbours(model, out);
  }
  if (suite && records)
    for (const k of suite.byPage.get(i) ?? []) {
      const p = suite.pairs[k]!;
      if (records[p.record]) out.set(recordItem(model, p.record), { node: recordItem(model, p.record), direction: "to", types: names(p.types) });
    }
  for (const k of model.incident[i]!) {
    const p = model.pairs[k]!;
    const other = p.a === i ? p.b : p.a;
    if (!shown[other]) continue;
    const direction = p.from === i ? "to" : "from";
    const was = out.get(other);
    const typed = p.types.map((t) => types[t]!);
    if (was) {
      if (was.direction !== direction) was.direction = "both";
      for (const n of typed) if (!was.types.includes(n)) was.types.push(n);
    } else out.set(other, { node: other, direction, types: typed });
  }
  return sortNeighbours(model, out);
}

const sortNeighbours = (model: GraphModel, found: Map<number, Neighbour>) =>
  [...found.values()].sort((a, b) => itemDegree(model, b.node) - itemDegree(model, a.node) || itemTitle(model, a.node).localeCompare(itemTitle(model, b.node)));

const WAY: Record<Neighbour["direction"], string> = { to: "linked to", from: "links here", both: "linked both ways" };

/** What the live region says when a page or a record takes the focus. */
export function describeFocus(model: GraphModel, i: number, shown: Uint8Array, records?: Uint8Array): string {
  const { nodes, spaces } = model.payload;
  const around = neighboursOf(model, i, shown, records);
  const r = recordOf(model, i);
  if (r >= 0) {
    const product = model.suite!.payload.apps[model.suite!.payload.records.app[r]!]!.name;
    const pages = around.length === 1 ? "Linked from 1 page." : `Linked from ${around.length} pages.`;
    const place = recordPlace(model, r);
    return `${itemTitle(model, i)}, ${place[0]!.toLowerCase()}${place.slice(1)}. ${pages} Arrow keys choose a page, Enter steps to it, O opens it in ${product}.`;
  }
  const out = around.filter((n) => n.direction !== "from").length;
  const into = around.filter((n) => n.direction !== "to").length;
  const links = around.length === 0 ? "No links." : `Links to ${out}, linked from ${into}.`;
  const hint = around.length ? " Arrow keys choose a neighbour, Enter steps to it, O opens the page." : " O opens the page.";
  return `${nodes.title[i]}, in ${spaces[nodes.space[i]!]!.name}. ${links}${hint}`;
}

/** What the live region says when the arrows choose a neighbour. */
export function describeNeighbour(model: GraphModel, n: Neighbour, index: number, count: number): string {
  const typed = n.types.length ? `, as ${n.types.join(", ")}` : "";
  const r = recordOf(model, n.node);
  const place = r >= 0 ? `, ${recordPlace(model, r).replace(/^A/, "a")}` : "";
  return `${index + 1} of ${count}: ${itemTitle(model, n.node)}${place}, ${WAY[n.direction]}${typed}.`;
}

/** Where the keyboard starts when nothing has the focus: the best connected shown page, else the first. */
export function startingPage(model: GraphModel, shown: Uint8Array): number | null {
  let best = -1;
  for (let i = 0; i < model.n; i++) {
    if (!shown[i] || model.payload.nodes.folder[i] === 1) continue;
    if (best < 0 || model.degree[i]! > model.degree[best]!) best = i;
  }
  return best < 0 ? null : best;
}

/** The neighbour the arrows land on: the first (or last, going back) when none is chosen yet, wrapping at the ends. */
export function stepCursor(cursor: number, step: 1 | -1, count: number): number {
  if (count <= 0) return -1;
  if (cursor < 0) return step > 0 ? 0 : count - 1;
  return (cursor + step + count) % count;
}
