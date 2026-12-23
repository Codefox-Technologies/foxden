import { stable } from "@/lib/campaigns/fingerprint";
import { conditionsOf, isActionKind, places, segmentIdsOf, type JourneyDefinition, type Step } from "./definition";
import { conditionWords, entryWords, goalWords, KIND_LABELS, stepWords, triggerWords, waitWords, type Names } from "./words";

const label = (s: Pick<Step, "label">): string => `“${s.label}”`;

/**
 * The longest run in order both ways: a step outside it is the one that moved, so moving one step past another names
 * only the one moved.
 */
function stayedInOrder(a: string[], b: string[]): Set<string> {
  const len = a.map(() => b.map(() => 0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) len[i]![j] = a[i] === b[j] ? 1 + (len[i + 1]?.[j + 1] ?? 0) : Math.max(len[i + 1]?.[j] ?? 0, len[i]![j + 1] ?? 0);
  const out = new Set<string>();
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (a[i] === b[j]) {
      out.add(a[i]!);
      i++;
      j++;
    } else if ((len[i + 1]?.[j] ?? 0) >= (len[i]![j + 1] ?? 0)) i++;
    else j++;
  }
  return out;
}

function layout(def: JourneyDefinition): Map<string, { parent: string | null; lane: string | null; list: string[] }> {
  const out = new Map<string, { parent: string | null; lane: string | null; list: string[] }>();
  for (const p of places(def)) out.set(p.step.id, { parent: p.parent?.step.id ?? null, lane: p.lane, list: p.list.map((s) => s.id) });
  return out;
}

/** `segmentRules` holds each named segment's rules as they are now. */
export function describeChanges(before: JourneyDefinition, after: JourneyDefinition, names: { before: Names; after: Names }, segmentRules: Map<string, unknown> = new Map()): string[] {
  const out: string[] = [];
  const was = new Map(places(before).map((p) => [p.step.id, p.step]));
  const now = new Map(places(after).map((p) => [p.step.id, p.step]));
  const wasAt = layout(before);
  const nowAt = layout(after);
  for (const [id, s] of now) if (!was.has(id)) out.push(`Adds ${label(s)} (${KIND_LABELS[s.kind].toLowerCase()}).`);
  for (const [id, s] of was) if (!now.has(id)) out.push(`Removes ${label(s)}.`);
  for (const [id, s] of now) {
    const old = was.get(id);
    if (!old) continue;
    const a = wasAt.get(id)!;
    const b = nowAt.get(id)!;
    const kept = (list: string[]) => list.filter((x) => was.has(x) && now.has(x));
    if (a.parent !== b.parent || a.lane !== b.lane || !stayedInOrder(kept(a.list), kept(b.list)).has(id)) out.push(`Moves ${label(s)}.`);
    if (old.kind !== s.kind) {
      out.push(`Changes ${label(old)} from ${KIND_LABELS[old.kind].toLowerCase()} to ${KIND_LABELS[s.kind].toLowerCase()}.`);
      continue;
    }
    if (old.label !== s.label) out.push(`Renames ${label(old)} to ${label(s)}.`);
    if (s.kind === "email" && old.kind === "email") {
      if (old.subject !== s.subject) out.push(`Changes the subject of ${label(s)} to “${s.subject}”.`);
      if (stable(old.document) !== stable(s.document)) out.push(`Changes the design of ${label(s)}.`);
      if (old.sender_id !== s.sender_id) out.push(`Changes who ${label(s)} comes from.`);
      if (Boolean(old.past_cap) !== Boolean(s.past_cap)) out.push(s.past_cap ? `${label(s)} goes even to people at the frequency cap.` : `${label(s)} waits for people at the frequency cap.`);
    }
    if (s.kind === "wait" && old.kind === "wait" && (stable(old.for) !== stable(s.for) || stable(old.until) !== stable(s.until))) {
      out.push(`Changes ${label(s)}: ${waitWords(s, names.after).toLowerCase().replace(/^wait/, "it waits")}.`);
    }
    if (s.kind === "branch" && old.kind === "branch" && stable(old.condition) !== stable(s.condition)) out.push(`Changes ${label(s)}: ${stepWords(s, names.after).toLowerCase()}.`);
    if (isActionKind(s.kind) && stable({ ...old, label: "" }) !== stable({ ...s, label: "" })) {
      out.push(`Changes ${label(s)}: ${stepWords(s, names.after).charAt(0).toLowerCase()}${stepWords(s, names.after).slice(1)}.`);
    }
    if (s.kind === "split" && old.kind === "split") {
      const [wasA, wasB] = old.lanes;
      const [nowA, nowB] = s.lanes;
      if (wasA.share !== nowA.share) out.push(`${label(s)}: ${nowA.label}'s share went from ${wasA.share}% to ${nowA.share}%, ${nowB.label}'s from ${wasB.share}% to ${nowB.share}%.`);
      for (const [was, now] of [[wasA, nowA], [wasB, nowB]] as const) if (was.label !== now.label) out.push(`${label(s)}: renames ${was.label} to ${now.label}.`);
    }
  }
  if (stable(before.trigger) !== stable(after.trigger)) out.push(`Changes who enters: ${triggerWords(after.trigger, names.after).toLowerCase()}.`);
  if (before.entry.daily_limit !== after.entry.daily_limit) out.push(`Changes the daily entry limit from ${before.entry.daily_limit.toLocaleString("en-GB")} to ${after.entry.daily_limit.toLocaleString("en-GB")}.`);
  if (before.entry.reentry !== after.entry.reentry || before.entry.reentry_after_days !== after.entry.reentry_after_days) out.push(`Changes who may go through again: ${entryWords(after)[1]!.toLowerCase()}`);
  if (stable(before.exit) !== stable(after.exit)) {
    const ways = [after.exit.on_goal && after.goal ? "on reaching the goal" : null, after.exit.on_stop_matching ? "when they no longer match" : null, after.exit.when ? `when ${conditionWords(after.exit.when, names.after)}` : null].filter(Boolean);
    out.push(ways.length ? `Changes when people leave: ${ways.join(", or ")}.` : "Changes when people leave: only at the end of the path.");
  }
  if (stable(before.goal) !== stable(after.goal)) out.push(after.goal ? `Changes the goal: ${goalWords(after, names.after)!.replace(/^Goal: /, "")}.` : "Removes the goal.");
  if (before.time_zone !== after.time_zone) out.push(`Changes the time zone from ${before.time_zone} to ${after.time_zone}.`);
  if (before.sender_id !== after.sender_id) out.push("Changes who the journey's emails come from.");
  const frozenBefore = new Map(conditionsOf(before).flatMap((c) => (c.condition.kind === "segment" && c.condition.frozen ? [[c.condition.segment_id, c.condition.frozen] as const] : [])));
  for (const id of segmentIdsOf(after)) {
    const f = frozenBefore.get(id);
    if (f && f.segment_kind === "dynamic" && segmentRules.has(id) && stable(segmentRules.get(id)) !== stable(f.rules)) out.push(`Takes the rules of the segment ${f.name} as they are now.`);
  }
  return out;
}
