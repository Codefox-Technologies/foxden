import { randomBytes } from "node:crypto";
import type { ActionT, AutomationDefinitionT } from "../contract";

/**
 * Every action is a node with a STABLE id minted when the version is created (never its position), so
 * checkpoints and effect ids keep meaning whatever a later version inserts around them. Bodies are one
 * level deep.
 */
export const INTERPRETER_VERSION = 1;

export interface PlanNode {
  id: string;
  action: ActionT;
  then?: PlanNode[];
  else?: PlanNode[];
  do?: PlanNode[];
  onTimeout?: PlanNode[];
}
export interface Plan { nodes: PlanNode[] }

const nodeId = () => randomBytes(5).toString("hex");

function node(action: ActionT): PlanNode {
  const n: PlanNode = { id: nodeId(), action };
  if (action.kind === "branch") { n.then = action.then.map((a) => node(a as ActionT)); n.else = action.else.map((a) => node(a as ActionT)); }
  if (action.kind === "for_each") n.do = action.do.map((a) => node(a as ActionT));
  if (action.kind === "wait_for") n.onTimeout = action.onTimeout.map((a) => node(a as ActionT));
  return n;
}

export function compilePlan(def: AutomationDefinitionT): Plan {
  return { nodes: def.actions.map(node) };
}

type Slot = "then" | "else" | "do" | "onTimeout";
interface Located { node: PlanNode; container: PlanNode[]; index: number; parent: { node: PlanNode; slot: Slot } | null }

export function locate(plan: Plan, id: string): Located | null {
  for (const [i, n] of plan.nodes.entries()) {
    if (n.id === id) return { node: n, container: plan.nodes, index: i, parent: null };
    for (const slot of ["then", "else", "do", "onTimeout"] as const) {
      const body = n[slot];
      const j = body?.findIndex((c) => c.id === id) ?? -1;
      if (body && j >= 0) return { node: body[j]!, container: body, index: j, parent: { node: n, slot } };
    }
  }
  return null;
}

export type Cursor = { nodeId: string; iteration: number } | { end: true };
export const END: Cursor = { end: true };
export const isEnd = (c: Cursor): c is { end: true } => "end" in c;

/**
 * The successor of a node that FINISHED. `forEachCount` is the snapshotted set size of an enclosing
 * for_each. After a wait_for's timeout branch the run ends: the main path assumes the event arrived.
 */
export function after(plan: Plan, id: string, iteration: number, forEachCount: (forEachNodeId: string) => number): Cursor {
  const at = locate(plan, id);
  if (!at) throw new Error(`node ${id} is not in this version`);
  const nextSibling = at.container[at.index + 1];
  if (!at.parent) return nextSibling ? { nodeId: nextSibling.id, iteration: 0 } : END;
  const { node: parent, slot } = at.parent;
  if (slot === "do") {
    if (nextSibling) return { nodeId: nextSibling.id, iteration };
    if (iteration + 1 < forEachCount(parent.id)) return { nodeId: at.container[0]!.id, iteration: iteration + 1 };
    return after(plan, parent.id, 0, forEachCount);
  }
  if (nextSibling) return { nodeId: nextSibling.id, iteration: 0 };
  if (slot === "onTimeout") return END;
  return after(plan, parent.id, 0, forEachCount);
}

export function enter(plan: Plan, flow: PlanNode, slot: Slot, forEachCount: (id: string) => number): Cursor {
  const first = flow[slot]?.[0];
  if (first && (slot !== "do" || forEachCount(flow.id) > 0)) return { nodeId: first.id, iteration: 0 };
  if (slot === "onTimeout") return END;
  return after(plan, flow.id, 0, forEachCount);
}

/** Its body actions may target `linked` = the current item. */
export function enclosingForEach(plan: Plan, id: string): PlanNode | null {
  const at = locate(plan, id);
  return at?.parent?.slot === "do" ? at.parent.node : null;
}
