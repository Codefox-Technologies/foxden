import type { SendingLimits } from "@/lib/campaigns/limits";
import { dayNumber, wholeWeeksBetween } from "@/lib/outbound/ramp";

/**
 * A campaign domain's slow start: the daily limit starts at `DOMAIN_RAMP_START` and doubles each healthy week up to
 * the workspace's daily limit. Mailbox providers judge a new domain by how its volume grows: one that goes from
 * nothing to thousands in a day looks like a spammer's, however good the mail.
 */

export const DOMAIN_RAMP_START = 200;

/** A day is judged only once this many messages went from the domain that day: before that, a few bounces are noise. */
export const BAD_DAY_SAMPLE = 50;

/** The day `n` days after `day`, `YYYY-MM-DD`. */
export const dayAfter = (day: string, n = 1): string => new Date((dayNumber(day) + n) * 86_400_000).toISOString().slice(0, 10);

export interface RampDay {
  day: string;
  bad: boolean;
}

/**
 * The healthy weeks since `startedOn` that ended before `day`: the doublings the domain has earned. A healthy week is
 * one in which the domain sent campaign mail and had no bad day: a week it sent nothing proves nothing. `startedOn`
 * null is week 0. `days` are the days it sent.
 */
export function domainRampWeeks(startedOn: string | null, day: string, days: readonly RampDay[]): number {
  if (!startedOn) return 0;
  const weeks = wholeWeeksBetween(startedOn, day);
  const start = dayNumber(startedOn);
  const weekOf = (d: string) => Math.floor((dayNumber(d) - start) / 7);
  const sent = new Set(days.map((d) => weekOf(d.day)));
  const bad = new Set(days.filter((d) => d.bad).map((d) => weekOf(d.day)));
  let healthy = 0;
  for (let w = 0; w < weeks; w++) if (sent.has(w) && !bad.has(w)) healthy++;
  return healthy;
}

export interface RampDomain {
  rampOff: boolean;
  /** The first UTC day it sent with the slow start on, or null before then. */
  startedOn: string | null;
}

/** The domain's own daily limit on `day`: null when the slow start is off; else the start doubled each healthy week (`days`, the days it sent), never above the workspace's. */
export function domainCapFor(domain: RampDomain, day: string, days: readonly RampDay[], workspaceLimit: number): number | null {
  if (domain.rampOff) return null;
  return Math.min(workspaceLimit, DOMAIN_RAMP_START * 2 ** domainRampWeeks(domain.startedOn, day, days));
}

/**
 * The caps of the `days` days after `day`, as they would be if every week from now goes well. The send itself goes on
 * each of those days, so every week counts from the first day it goes (today, or tomorrow when `sendsToday` is
 * false).
 */
export function futureDomainCaps(domain: RampDomain, day: string, sentDays: readonly RampDay[], workspaceLimit: number, days: number, sendsToday = true): number[] {
  const first = sendsToday ? day : dayAfter(day);
  const started = { rampOff: domain.rampOff, startedOn: domain.startedOn ?? first };
  // One sending day in each week from the first day's on: enough to count each of them as sent.
  const ahead = Array.from({ length: Math.ceil(days / 7) + 1 }, (_, w) => ({ day: dayAfter(first, w * 7), bad: false }));
  const planned = [...sentDays, ...ahead];
  return Array.from({ length: days }, (_, i) => domainCapFor(started, dayAfter(day, i + 1), planned, workspaceLimit) ?? workspaceLimit);
}

/** No plan names more days than this; what is left after it is counted on its last day. */
const PLAN_DAYS_MAX = 60;

/**
 * Spread `n` messages over days: `todayLeft` today, then each following day's cap (the last cap again once
 * `futureCaps` runs out). Their sum is `n`.
 */
export function rampPlan(n: number, todayLeft: number, futureCaps: readonly number[]): number[] {
  let rest = Math.max(0, Math.floor(n));
  const first = Math.min(rest, Math.max(0, todayLeft));
  const plan = [first];
  rest -= first;
  for (let i = 0; rest > 0; i++) {
    const cap = Math.max(0, futureCaps[Math.min(i, futureCaps.length - 1)] ?? 0);
    if (cap === 0 || plan.length >= PLAN_DAYS_MAX) {
      plan[plan.length - 1]! += rest;
      break;
    }
    const day = Math.min(rest, cap);
    plan.push(day);
    rest -= day;
  }
  return plan;
}

export interface DomainDayStats {
  handed: number;
  hardBounces: number;
  complaints: number;
}

/**
 * A bad day: once `BAD_DAY_SAMPLE` messages went, hard bounces past the workspace's bounce line or complaints past
 * its complaint line (`overThreshold` in `lib/campaigns/limits.ts`).
 */
export function isBadDay(day: DomainDayStats, limits: Pick<SendingLimits, "bounceBp" | "complaintBp">): boolean {
  if (day.handed < BAD_DAY_SAMPLE) return false;
  return day.hardBounces * 10_000 > limits.bounceBp * day.handed || day.complaints * 10_000 > limits.complaintBp * day.handed;
}
