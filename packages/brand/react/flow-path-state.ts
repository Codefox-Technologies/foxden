/**
 * Where each node of a flow sits, and what a key does to it. A node may split into two lanes that join again below
 * it, and lanes nest. Down enters a split's first lane, and past a lane's end goes on below the split; Left and
 * Right cross between lanes at the same depth. Dependency-free.
 */

export interface FlowShapeNode {
  id: string;
  lanes?: readonly [FlowShapeLane, FlowShapeLane];
}

export interface FlowShapeLane {
  id: string;
  nodes: readonly FlowShapeNode[];
}

interface Spot {
  node: FlowShapeNode;
  list: readonly FlowShapeNode[];
  index: number;
  /** The node whose lane holds this one, or null on the main path. */
  parent: Spot | null;
  /** Which of the parent's lanes: 0 the first, 1 the second. */
  lane: 0 | 1 | null;
}

/** Every node's place, in reading order (a node, its first lane, its second lane, then what follows it). */
export function spotsOf(nodes: readonly FlowShapeNode[]): Spot[] {
  const out: Spot[] = [];
  const walk = (list: readonly FlowShapeNode[], parent: Spot | null, lane: 0 | 1 | null) => {
    list.forEach((node, index) => {
      const spot: Spot = { node, list, index, parent, lane };
      out.push(spot);
      if (node.lanes) {
        walk(node.lanes[0].nodes, spot, 0);
        walk(node.lanes[1].nodes, spot, 1);
      }
    });
  };
  walk(nodes, null, null);
  return out;
}

const find = (nodes: readonly FlowShapeNode[], id: string): Spot | null => spotsOf(nodes).find((s) => s.node.id === id) ?? null;

/** The node after a whole node (its lanes included): the next in its list, else the one after its parent, up the path. */
function after(spot: Spot): string | null {
  const next = spot.list[spot.index + 1];
  if (next) return next.id;
  return spot.parent ? after(spot.parent) : null;
}

/** The last node drawn inside a node (its lanes' last, deepest first), or the node itself. */
function deepestLast(node: FlowShapeNode): string {
  if (!node.lanes) return node.id;
  const [a, b] = node.lanes;
  const lane = b.nodes.length ? b : a.nodes.length ? a : null;
  return lane ? deepestLast(lane.nodes[lane.nodes.length - 1]!) : node.id;
}

/** Down along the path: into a split's first lane (its second when the first is empty), else on. */
export function down(nodes: readonly FlowShapeNode[], id: string): string | null {
  const spot = find(nodes, id);
  if (!spot) return null;
  const lanes = spot.node.lanes;
  if (lanes) {
    const into = lanes[0].nodes[0] ?? lanes[1].nodes[0];
    if (into) return into.id;
  }
  return after(spot);
}

/** Up along the path: back out of a lane to its split, or into the end of the split before. */
export function up(nodes: readonly FlowShapeNode[], id: string): string | null {
  const spot = find(nodes, id);
  if (!spot) return null;
  if (spot.index > 0) return deepestLast(spot.list[spot.index - 1]!);
  return spot.parent ? spot.parent.node.id : null;
}

/** Across to the other lane at the same depth: Right (1) to the second, Left (-1) to the first. */
export function across(nodes: readonly FlowShapeNode[], id: string, dir: 1 | -1): string | null {
  const spot = find(nodes, id);
  if (!spot?.parent || spot.lane === null) return null;
  const target: 0 | 1 = dir === 1 ? 1 : 0;
  if (target === spot.lane) return null;
  const other = spot.parent.node.lanes![target].nodes;
  if (!other.length) return null;
  return other[Math.min(spot.index, other.length - 1)]!.id;
}

export const firstNode = (nodes: readonly FlowShapeNode[]): string | null => nodes[0]?.id ?? null;
export const lastNode = (nodes: readonly FlowShapeNode[]): string | null => (nodes.length ? deepestLast(nodes[nodes.length - 1]!) : null);

/** Whether a node can move by one within its own list (never out of its lane). */
export function canMove(nodes: readonly FlowShapeNode[], id: string, by: -1 | 1): boolean {
  const spot = find(nodes, id);
  if (!spot) return false;
  const to = spot.index + by;
  return to >= 0 && to < spot.list.length;
}

/** The lane holding a node (its id), or null on the main path; and its place there. */
export function placeOf(nodes: readonly FlowShapeNode[], id: string): { laneId: string | null; index: number } | null {
  const spot = find(nodes, id);
  if (!spot) return null;
  return { laneId: spot.parent && spot.lane !== null ? spot.parent.node.lanes![spot.lane].id : null, index: spot.index };
}

export type FlowAction = { kind: "focus"; to: string } | { kind: "select" } | { kind: "move"; by: -1 | 1 } | { kind: "remove" };

interface KeyLike {
  key: string;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
}

/** What a key does to the node holding the keyboard, or null for a key the path does not take. */
export function flowKey(nodes: readonly FlowShapeNode[], id: string, e: KeyLike, editable: boolean): FlowAction | null {
  if (e.isComposing || e.ctrlKey || e.metaKey) return null;
  if (e.altKey) {
    if (e.shiftKey || !editable) return null;
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      const by = e.key === "ArrowUp" ? -1 : 1;
      return canMove(nodes, id, by) ? { kind: "move", by } : null;
    }
    return null;
  }
  const focus = (to: string | null): FlowAction | null => (to && to !== id ? { kind: "focus", to } : null);
  switch (e.key) {
    case "ArrowDown":
      return focus(down(nodes, id));
    case "ArrowUp":
      return focus(up(nodes, id));
    case "ArrowRight":
      return focus(across(nodes, id, 1));
    case "ArrowLeft":
      return focus(across(nodes, id, -1));
    case "Home":
      return focus(firstNode(nodes));
    case "End":
      return focus(lastNode(nodes));
    case "Enter":
    case " ":
      return { kind: "select" };
    case "Delete":
    case "Backspace":
      return editable && !e.shiftKey ? { kind: "remove" } : null;
    default:
      return null;
  }
}
