import type { Refused } from "@/lib/access/manage";
import type { ContactFilter } from "../contacts";
import { readRules, type RuleCondition, type RuleGroup } from "./tree";
import { SEGMENT_REFUSE } from "./words";

/** `day` moved by `n` days, YYYY-MM-DD in UTC. */
function shift(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/**
 * Exactly the contacts the list shows. Added from alone is `after` the day before; to alone is `before` the day
 * after. A filter on a segment is refused: a segment is never built on another.
 */
export function rulesFromFilter(filter: ContactFilter): { rules: RuleGroup } | Refused {
  if (filter.segment) return { error: SEGMENT_REFUSE.onSegment };
  // An answer about ads is the paid area's to read when it sends, never a segment's rule.
  if (filter.ads) return { error: "A filter on the ads answer cannot be saved as a segment: an audience already sends only the people allowed ads." };
  const rules: RuleCondition[] = [];
  if (filter.q) rules.push({ field: "search", op: "contains", value: filter.q });
  if (filter.topic) {
    const { topicId, state, since } = filter.topic;
    rules.push(
      state === "none"
        ? { field: "topic", key: topicId, op: "never" }
        : { field: "topic", key: topicId, op: state, ...(since ? { value: since } : {}) },
    );
  }
  if (filter.tag) rules.push({ field: "tag", op: "has", value: filter.tag });
  if (filter.source) rules.push({ field: "source", op: "is", value: filter.source });
  if (filter.doNotMail !== undefined) rules.push({ field: "do_not_mail", op: filter.doNotMail ? "yes" : "no" });
  if (filter.addedFrom && filter.addedTo) rules.push({ field: "added", op: "between", value: { from: filter.addedFrom, to: filter.addedTo } });
  else if (filter.addedFrom) rules.push({ field: "added", op: "after", value: shift(filter.addedFrom, -1) });
  else if (filter.addedTo) rules.push({ field: "added", op: "before", value: shift(filter.addedTo, 1) });
  if (filter.archived) rules.push({ field: "archived", op: "yes" });
  if (filter.form) rules.push({ field: "form", key: filter.form, op: "signed_up" });
  if (filter.origin) rules.push({ field: "managed_in_fennec", op: filter.origin === "fennec" ? "yes" : "no" });
  const s = filter.score;
  if (s?.from !== undefined && s.to !== undefined) rules.push({ field: "score", key: "main", op: "between", value: { from: s.from, to: s.to } });
  else if (s?.from !== undefined) rules.push({ field: "score", key: "main", op: "at_least", value: s.from });
  else if (s?.to !== undefined) rules.push({ field: "score", key: "main", op: "at_most", value: s.to });
  if (filter.scoreBand) rules.push({ field: "score_band", op: "at_or_above", value: filter.scoreBand });
  // Through the one schema, so what the list carried that no rule may hold is said.
  return readRules({ match: "all", rules });
}
