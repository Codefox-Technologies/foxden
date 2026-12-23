import type { RegionRule, RuleKind } from "./schema";

/**
 * Tightening: any tool may make it, at once; loosening: a manager on the screen only. A change with any looser part
 * is loosening.
 * `role_relevant` and `published_relevant` allow different people, so a move between the two loosens for someone. New
 * words for a carried line count as loosening: they are a person's to write. The rule's words, its sources and its
 * stated days to stop change nothing about sending. Pure.
 */

export type Direction = "tighter" | "looser";
export interface RuleChange {
  direction: Direction | "same";
  parts: Array<{ part: string; direction: Direction }>;
}

const RANK: Readonly<Record<RuleKind, number>> = { opt_out: 0, role_relevant: 1, published_relevant: 1, ask_once: 2, consent: 3, never: 4 };

function kindChange(was: RuleKind, now: RuleKind): Direction | null {
  if (was === now) return null;
  if (RANK[was] === RANK[now]) return "looser";
  return RANK[now] > RANK[was] ? "tighter" : "looser";
}

const flagChange = (was: boolean, now: boolean): Direction | null => (was === now ? null : now ? "tighter" : "looser");

function wordsChange(was: string | null, now: string | null): Direction | null {
  if (was === now) return null;
  if (was === null) return "tighter";
  return "looser";
}

function monthsChange(was: number | null, now: number | null): Direction | null {
  if (was === now) return null;
  if (was === null) return "tighter";
  if (now === null) return "looser";
  return now < was ? "tighter" : "looser";
}

export function classifyChange(was: RegionRule, now: RegionRule): RuleChange {
  const e0 = was.electronic;
  const e1 = now.electronic;
  const c0 = was.must_carry;
  const c1 = now.must_carry;
  const found: Array<[string, Direction | null]> = [
    ["cold_named", kindChange(e0.cold_named, e1.cold_named)],
    ["cold_role", kindChange(e0.cold_role, e1.cold_role)],
    ["cold_individual", kindChange(e0.cold_individual, e1.cold_individual)],
    ["unknown_subscriber", e0.unknown_subscriber === e1.unknown_subscriber ? null : e1.unknown_subscriber === "as_individual" ? "tighter" : "looser"],
    ["customer", e0.customer === e1.customer ? null : e1.customer === "not_allowed" ? "tighter" : "looser"],
    ["enquired_months", monthsChange(e0.enquired_months, e1.enquired_months)],
    ["tracking", was.tracking === now.tracking ? null : now.tracking === "never" ? "tighter" : "looser"],
    ["postal_address", flagChange(c0.postal_address, c1.postal_address)],
    ["contact_details", flagChange(c0.contact_details, c1.contact_details)],
    ["source_line", flagChange(c0.source_line, c1.source_line)],
    ["objection_line", flagChange(c0.objection_line, c1.objection_line)],
    ["privacy_link", flagChange(c0.privacy_link, c1.privacy_link)],
    ["ad_notice", wordsChange(c0.ad_notice, c1.ad_notice)],
    ["consent_ask", wordsChange(c0.consent_ask, c1.consent_ask)],
  ];
  const parts = found.filter((p): p is [string, Direction] => p[1] !== null).map(([part, direction]) => ({ part, direction }));
  const direction = parts.length === 0 ? "same" : parts.some((p) => p.direction === "looser") ? "looser" : "tighter";
  return { direction, parts };
}
