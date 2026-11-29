import type { PersonSummary } from "./search";
import type { Meeting } from "./types";

/**
 * What survives of the schedule buckets: the Show menu (All / Upcoming / Done /
 * Today / This week) is gone, the schedule page reads as one ascending list
 * (lib/schedule.ts). `isUpcoming` stays because the MCP `list_meetings` tool's
 * status filter shares its exact meaning with the web, and the People view
 * still groups by domain.
 */

function startOfDay(d: Date): Date {
  const s = new Date(d);
  s.setHours(0, 0, 0, 0);
  return s;
}

/** Whole calendar days from `now`'s day to `iso`'s day (negative = past). */
function dayDiff(iso: string, now: Date): number {
  const ms = startOfDay(new Date(iso)).getTime() - startOfDay(now).getTime();
  return Math.round(ms / 86_400_000);
}

/** Is this meeting's start still ahead of us (or a today-import awaiting dispatch)? */
function isPending(m: Meeting, now: Date): boolean {
  if (new Date(m.startedAt) > now) return true;
  // A today-dated import whose start just passed (dispatch sweep pending) is
  // still schedule, not history — same "due" window relFuture renders.
  return m.status === "upcoming" && dayDiff(m.startedAt, now) === 0;
}

/**
 * The web's old "Upcoming" chip, and list_meetings' status='upcoming': is
 * this call still coming? Not yet started, from today onward. Stale
 * never-joined imports from past days are history, not schedule, and neither
 * is a cancelled call.
 */
export function isUpcoming(m: Meeting, now: Date): boolean {
  if (m.status === "cancelled") return false;
  const diff = dayDiff(m.startedAt, now);
  return diff > 0 || (diff === 0 && isPending(m, now));
}

export interface PeopleGroup {
  /** Lowercased email domain; "—" for an address without one. */
  domain: string;
  /** True when anyone in the group is an org member — those groups sort first. */
  isOrgMember: boolean;
  people: PersonSummary[];
}

/**
 * Groups the People view by email domain. Own-org domains first, then the
 * domains you meet most, alphabetical on a tie so the order never jitters
 * between reloads. Input order is preserved inside a group (the API already
 * sorts by meeting count).
 */
export function groupPeopleByDomain(people: PersonSummary[]): PeopleGroup[] {
  const byDomain = new Map<string, PeopleGroup>();
  for (const p of people) {
    const domain = p.email.split("@")[1]?.toLowerCase() || "—";
    const group = byDomain.get(domain) ?? { domain, isOrgMember: false, people: [] };
    group.isOrgMember ||= p.isOrgMember;
    group.people.push(p);
    byDomain.set(domain, group);
  }
  return [...byDomain.values()].sort(
    (a, b) =>
      Number(b.isOrgMember) - Number(a.isOrgMember) ||
      b.people.length - a.people.length ||
      a.domain.localeCompare(b.domain),
  );
}
