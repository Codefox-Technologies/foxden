import { starterDocument } from "@/lib/design/starters";
import { emailSteps, findStep, lanesOf, newStepId, withLanes, type Condition, type JourneyDefinition, type LaneKey, type SplitStep, type Step, type StepKind } from "./definition";

/**
 * Each returns a new definition: the editor's undo keeps the old. A lane is named `<step id>:yes`, `:no`, `:a` or
 * `:b`, as FlowPath names it. Client-safe.
 */

export type Lane = { branchId: string; side: LaneKey } | null;

/** A lane's id as FlowPath has it, back to its step and side; null for the main path. */
export function laneOf(laneId: string | null): Lane {
  const m = laneId ? /^(.+):(yes|no|a|b)$/.exec(laneId) : null;
  return m ? { branchId: m[1]!, side: m[2] as LaneKey } : null;
}

const same = (a: Lane, b: Lane) => (a === null ? b === null : b !== null && a.branchId === b.branchId && a.side === b.side);

/** Every list of steps, the main path's first, through `f`, which returns the same array when it changes nothing. */
function mapLists(steps: Step[], f: (list: Step[], lane: Lane) => Step[], lane: Lane = null): Step[] {
  const mapped = f(steps, lane);
  let changed = mapped !== steps;
  const out = mapped.map((s) => {
    const lanes = lanesOf(s);
    if (!lanes.length) return s;
    const next = withLanes(s, lanes.map(([side, list]) => mapLists(list, f, { branchId: s.id, side })));
    if (next !== s) changed = true;
    return next;
  });
  return changed ? out : steps;
}

const withSteps = (def: JourneyDefinition, steps: Step[]): JourneyDefinition => (steps === def.steps ? def : { ...def, steps });

export function insertStep(def: JourneyDefinition, lane: Lane, index: number, step: Step): JourneyDefinition {
  return withSteps(def, mapLists(def.steps, (list, here) => (same(here, lane) ? [...list.slice(0, index), step, ...list.slice(index)] : list)));
}

export function removeStep(def: JourneyDefinition, id: string): JourneyDefinition {
  return withSteps(def, mapLists(def.steps, (list) => (list.some((s) => s.id === id) ? list.filter((s) => s.id !== id) : list)));
}

export function moveStep(def: JourneyDefinition, id: string, by: -1 | 1): JourneyDefinition {
  return withSteps(
    def,
    mapLists(def.steps, (list) => {
      const at = list.findIndex((s) => s.id === id);
      const to = at + by;
      if (at < 0 || to < 0 || to >= list.length) return list;
      const next = [...list];
      [next[at], next[to]] = [next[to]!, next[at]!];
      return next;
    }),
  );
}

export function replaceStep(def: JourneyDefinition, id: string, step: Step): JourneyDefinition {
  return withSteps(def, mapLists(def.steps, (list) => (list.some((s) => s.id === id) ? list.map((s) => (s.id === id ? step : s)) : list)));
}

const clickedAny: Condition = { kind: "email", step_id: null, did: "clicked", link_position: null };

export type SplitShape = "two" | "keep_out";

export function newStep(kind: StepKind, def: JourneyDefinition, opts: { split?: SplitShape } = {}): Step {
  const id = newStepId();
  switch (kind) {
    case "split":
      return opts.split === "keep_out"
        ? {
            id,
            kind,
            label: "Split",
            lanes: [
              { key: "a", label: "Path A", share: 90, steps: [] },
              { key: "b", label: "Kept out", share: 10, steps: [{ id: newStepId(), kind: "end", label: "No emails" }] },
            ],
          }
        : {
            id,
            kind,
            label: "Split",
            lanes: [
              { key: "a", label: "Path A", share: 50, steps: [] },
              { key: "b", label: "Path B", share: 50, steps: [] },
            ],
          };
    case "email":
      return { id, kind, label: `Email ${emailSteps(def).length + 1}`, subject: "", document: starterDocument("letter")!, sender_id: null };
    case "wait":
      return { id, kind, label: "Wait", for: { amount: 1, unit: "days" }, until: null };
    case "wait_for":
      return { id, kind, label: "Wait until", until: { kind: "activity", match: { kind: "page_view", site_id: null, path: { op: "starts_with", text: "/" } } }, within: { amount: 3, unit: "days" }, yes: [], no: [] };
    case "branch":
      return { id, kind, label: "If / else", condition: clickedAny, yes: [], no: [] };
    case "tag":
      return { id, kind, label: "Tag", tags: [], remove: false };
    case "topic_off":
      return { id, kind, label: "Take off a topic", topic_ids: def.topic_id ? [def.topic_id] : [] };
    case "topic_on":
      return { id, kind, label: "Put on a topic", topic_ids: [] };
    case "field":
      return { id, kind, label: "Set a field", attribute_key: "", set: { to: "today" } };
    case "notify":
      return { id, kind, label: "Tell a member", member_ids: [], note: "" };
    case "fennec_task":
      return { id, kind, label: "Task in Fennec", title: "Call {first_name} about {journey}", body: "", due_business_days: 1, assign: { to: "deal_owner" } };
    case "webhook":
      return { id, kind, label: "Webhook", destination_id: null, send: ["email", "name"], attribute_keys: [] };
    case "outreach":
      return { id, kind, label: "Add to outreach", sequence_id: null, reason: "" };
    case "end":
      return { id, kind, label: "End" };
  }
}

/**
 * The email steps a save already holds go without their designs, so the editor never writes back a design the email
 * page changed meanwhile.
 */
export function stripDocuments(def: JourneyDefinition, saved: ReadonlySet<string>): JourneyDefinition {
  const strip = (steps: Step[]): Step[] =>
    steps.map((s) => {
      if (s.kind === "email") return saved.has(s.id) ? ({ ...s, document: null } as unknown as Step) : s;
      return withLanes(s, lanesOf(s).map(([, list]) => strip(list)));
    });
  return { ...def, steps: strip(def.steps) };
}

export function keepPath(def: JourneyDefinition, splitId: string, key: "a" | "b"): JourneyDefinition {
  const split = findStep(def, splitId);
  if (!split || split.kind !== "split") return def;
  const kept = (split as SplitStep).lanes[key === "a" ? 0 : 1].steps;
  return withSteps(def, mapLists(def.steps, (list) => (list.some((s) => s.id === splitId) ? list.flatMap((s) => (s.id === splitId ? kept : [s])) : list)));
}
