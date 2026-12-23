/**
 * One parser for the page, the route and `list_calls`, so a link, the list and the tool always agree. Pure. A week starts on Monday;
 * `from` and `to` are inclusive. Anything unknown is no filter, never an error.
 */
export const PERIODS = ["today", "yesterday", "week", "last-week", "month", "custom"] as const;
export type CallPeriod = typeof PERIODS[number];
export type CallDirection = "inbound" | "outbound";

export interface CallFilters {
  query?: string;
  period?: CallPeriod;
  from?: string;
  to?: string;
  direction?: CallDirection;
  outcome?: string;
  agent?: string;
  recording?: boolean;
  voicemail?: boolean;
  note?: boolean;
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const OUTCOME = /^[a-z][a-z0-9_-]{0,40}$/;
const USER_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function parseCallFilters(params: URLSearchParams): CallFilters {
  const f: CallFilters = {};
  const query = params.get("q") ?? params.get("query");
  if (query?.trim()) f.query = query.trim().slice(0, 100);
  const period = params.get("period") as CallPeriod | null;
  if (period && (PERIODS as readonly string[]).includes(period)) {
    if (period !== "custom") f.period = period;
    else {
      const from = params.get("from") ?? "", to = params.get("to") ?? "";
      if (ISO_DAY.test(from) && ISO_DAY.test(to)) Object.assign(f, { period, ...(from <= to ? { from, to } : { from: to, to: from }) });
    }
  }
  const direction = params.get("direction");
  if (direction === "inbound" || direction === "outbound") f.direction = direction;
  const outcome = params.get("outcome");
  if (outcome && OUTCOME.test(outcome)) f.outcome = outcome;
  const agent = params.get("agent");
  if (agent && USER_ID.test(agent)) f.agent = agent;
  for (const key of ["recording", "voicemail", "note"] as const) if (params.get(key) === "1" || params.get(key) === "true") f[key] = true;
  return f;
}

export function callFilterParams(f: CallFilters): Record<string, string | undefined> {
  return { q: f.query, period: f.period, from: f.period === "custom" ? f.from : undefined, to: f.period === "custom" ? f.to : undefined,
    direction: f.direction, outcome: f.outcome, agent: f.agent,
    recording: f.recording ? "1" : undefined, voicemail: f.voicemail ? "1" : undefined, note: f.note ? "1" : undefined };
}

export const isFiltered = (f: CallFilters) => Object.values(callFilterParams(f)).some(Boolean);
