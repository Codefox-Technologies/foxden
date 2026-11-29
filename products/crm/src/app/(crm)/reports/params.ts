import {
  businessDateString,
  businessDayBounds,
  businessWallClock,
} from "@/common/business-days";
import { MAIN_STEPS, type MainStep } from "@/modules/milestones/steps";
import { PERIOD_PRESETS } from "@/modules/reporting/report-query";
import { REPORT_TABS, type ReportTab } from "@/modules/settings/report-tabs";
import { dateLocale } from "@/common/date-format";

/**
 * The Reports page's URL state, in one place.
 *
 * The page has fifteen search params and four separate places that navigate:
 * the period switcher, the call range/scope pills, and three GET `<form>`s.
 * Each used to rebuild the "carry these along" list by hand, and each had
 * drifted — the period switcher linked to a bare `/reports?period=N` and threw
 * away every call filter, and the custom-date form dropped the You/Team scope
 * and both searches. Changing one filter silently reset the others.
 *
 * So the list lives here once, and both ways of navigating read it: links go
 * through {@link reportsHref}, forms render {@link hiddenParams} as their
 * hidden inputs. Adding another param is one line in `ReportParams`.
 */

/**
 * The page is one tab at a time, chosen by `?tab=`.
 *
 * Bastian: "a lot of scroll, a lot of server side filters that scrolls up again".
 * Both halves of that are the same problem — the report was ten viewport
 * heights tall, so every filter submit landed you at the top, a full page above
 * the list you were filtering. Splitting it means the calls filters and the
 * call list are both on screen when the page reloads, and there is nothing to
 * scroll back to.
 */
// The tabs themselves live in `modules/settings/report-tabs.ts`, beside the setting that hides them.
export { REPORT_TABS, type ReportTab };

/**
 * The tabs the bar shows when nothing is said: every one. Which of them a team
 * shows is the setting `report_tabs_off` (REP-11, Corwin), changed with
 * the pencil beside the tabs. Codefox hides Meetings (Bastian: "On
 * reports, this meeting page is not necessary"), Overview and Leads (Dorian,
 * the Overview's numbers again), written as its data by
 * migration 0160. A link to a hidden tab opens Reports' home.
 */
export const SHOWN_TABS: readonly ReportTab[] = REPORT_TABS;

/**
 * The dates every tab counts, the Overview's own (Bastian: "pick a
 * range once and keep it across the dashboard"): `overview-window.ts` reads
 * them, and its cookie remembers them on both pages. Calls had a range of its
 * own (`callRange`, `callFrom`, `callTo`) and the other tabs a 30/90/365-day
 * period; links made then still open on the dates they name.
 */
export const RANGES = [...PERIOD_PRESETS, "custom"] as const;

/**
 * The names the three pills had before every menu offered the engine's
 * periods (REP-14), which links and remembered dates still carry.
 */
export function rangeName(raw: unknown): unknown {
  return raw === "week" ? "this_week" : raw === "month" ? "this_month" : raw;
}

/**
 * The list behind a number: the Overview's drill-down (/overview/detail) in
 * the same dates, or undefined where it would show a different list. That
 * page shows members their own records only, so a team-wide number links for
 * an admin, and a rep's for that rep.
 */
export type Drill = (metric: string, extra?: Record<string, string | undefined>) => string | undefined;

/** What every tab is handed: the dates, as a [from, to) window, and the way into a number's list. */
export interface ReportScope {
  window: { from: Date; to: Date };
  drill: Drill;
  /** Which preset the dates are (the stretch before them is measured by it), and whose work, if one rep's. */
  range?: (typeof RANGES)[number];
  ownerId?: string;
}

/**
 * A window as people say it: "1 Oct to 13 Oct", one day as "13 Oct", and the
 * year once the dates leave this one. The window's end is exclusive, so its
 * last day is the one its last instant falls on.
 */
export function datesLabel(window: { from: Date; to: Date }, now: Date): string {
  const fromDate = businessDateString(window.from);
  const toDate = businessDateString(new Date(Math.max(window.from.getTime(), window.to.getTime() - 1)));
  const year = businessDateString(now).slice(0, 4);
  const withYear = [fromDate, toDate].some((date) => date.slice(0, 4) !== year);
  const day = (date: string) =>
    new Intl.DateTimeFormat(dateLocale(), { day: "numeric", month: "short", year: withYear ? "numeric" : undefined, timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));
  return fromDate === toDate ? day(fromDate) : `${day(fromDate)} to ${day(toDate)}`;
}

/**
 * What a meeting produced, as a filter — Arctic's summary carries decisions and
 * action items, and "did anything come out of it" is the question a manager
 * asks of a list of meetings. It is the nearest thing a meeting has to a call's
 * outcome: there is no disposition on a meeting, only what it left behind.
 */
export const MEET_OUTCOMES = ["actions", "none"] as const;
export type MeetOutcome = (typeof MEET_OUTCOMES)[number];

/** Meeting length: a slot nobody showed up to, a real call, a long session. */
export const MEET_LENGTHS = ["short", "medium", "long"] as const;
export type MeetLength = (typeof MEET_LENGTHS)[number];

/**
 * Parse a yyyy-mm-dd input as a business-day boundary; null if invalid.
 *
 * The real-date check is explicit because `businessWallClock` is arithmetic and
 * rolls over — "2026-02-30" would quietly become 2 March. That rollover is
 * wanted where it is used (`businessDayBounds` asks for day + 1 to get the
 * exclusive end), so the refusal belongs here, at the boundary where the string
 * came from a query parameter somebody could have typed.
 */
export function businessDay(value: unknown, endOfDay = false): Date | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [y, m, d] = value.split("-").map(Number);
  const probe = new Date(Date.UTC(y ?? 0, (m ?? 1) - 1, d ?? 1));
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== (m ?? 1) - 1 || probe.getUTCDate() !== d) {
    return null;
  }
  const base = businessWallClock(value, "00:00");
  if (Number.isNaN(base.getTime())) return null;
  return endOfDay ? businessDayBounds(base).end : base;
}

/** Every URL param the reports page reads, as it appears in the query string. */
export interface ReportParams {
  tab?: string;
  /** The dates, as the Overview names them; absent, the remembered ones apply. */
  range?: string;
  from?: string;
  to?: string;
  callOutcome?: string;
  callMine?: string;
  callRep?: string;
  callQ?: string;
  callDir?: string;
  callPage?: string;
  meetQ?: string;
  meetLinked?: string;
  meetPlatform?: string;
  meetOrganizer?: string;
  meetOutcome?: string;
  meetLength?: string;
  meetPage?: string;
  engPage?: string;
  funnelStep?: string;
  /** The Leads tab's matrix rows: lead source (absent) or region. */
  leadsBy?: string;
  /** The Sales cycle tab's list of closed opportunities: won or lost only, and through which step. */
  cycleOutcome?: string;
  cycleStep?: string;
}

/**
 * A `/reports` URL carrying the current filters, with `overrides` applied.
 *
 * An override of `undefined` clears that param — which is how a pill says
 * "back to the default" (`callRange: undefined` means "month"). Defaults are
 * left out of the query string entirely so the URL stays readable and the
 * default view has a clean `/reports`.
 */
export function reportsHref(
  current: ReportParams,
  overrides: Partial<ReportParams> = {},
): string {
  const merged = { ...current, ...overrides, ...pageResets(overrides) };
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(merged)) if (v) sp.set(k, v);

  // Overview is the default tab and so leaves `tab` out of the URL — but a URL
  // with no `tab` and a `call*`/`meet*` param left on it is read back as that
  // filter's tab (see `resolveTab`), which made Overview unreachable from a
  // filtered Calls tab. Naming Overview explicitly is the only case where a
  // default is worth spelling out, and only when something would misread it.
  if (!sp.has("tab") && [...sp.keys()].some((k) => k.startsWith("call") || k.startsWith("meet"))) {
    sp.set("tab", "overview");
  }

  const s = sp.toString();
  return s ? `/reports?${s}` : "/reports";
}

/**
 * The page params an override invalidates.
 *
 * `reportsHref` carries along everything it was not told to clear, which is
 * what a filter chip wants for the other filters and never wants for the page
 * index: pick an outcome while on page 4 and you land on page 4 of a one-page
 * result — an empty list, and no pager rendered to walk back with. So changing
 * anything that narrows a list sends that list back to page 1. An override
 * that names the page itself is the pager, and is left alone.
 *
 * The dates count as narrowing every list, since the call and meeting lists
 * page over them; the engagement list does not, where it is merely harmless.
 * Switching tab closes the Leads tab's open funnel list and the Sales cycle
 * tab's narrowed list, which no other tab reads.
 */
function pageResets(overrides: Partial<ReportParams>): Partial<ReportParams> {
  const keys = Object.keys(overrides);
  const dates = ["range", "from", "to"];
  const narrows = (prefix: string) =>
    keys.some((k) => dates.includes(k) || (k.startsWith(prefix) && k !== `${prefix}Page`));
  const out: Partial<ReportParams> = {};
  if (!("callPage" in overrides) && narrows("call")) out.callPage = undefined;
  if (!("meetPage" in overrides) && narrows("meet")) out.meetPage = undefined;
  if (!("engPage" in overrides) && narrows("eng")) out.engPage = undefined;
  if ("tab" in overrides && !("funnelStep" in overrides)) out.funnelStep = undefined;
  if ("tab" in overrides && !("cycleStep" in overrides || "cycleOutcome" in overrides)) {
    out.cycleStep = undefined;
    out.cycleOutcome = undefined;
  }
  return out;
}

/** How many pages `total` rows make — at least one, even when there are none. */
export function pageCount(total: number, pageSize: number): number {
  return Math.max(1, Math.ceil(total / pageSize));
}

/**
 * `page`, or the last page that has rows when it is past the end.
 *
 * Nothing stops a page index outliving the result set it was counted against —
 * a filter narrows the list, a shorter period is picked, or the number was
 * typed into the URL. The list then comes back empty and says so, which is a
 * lie about the data. A tab compares and redirects:
 *
 *     const at = clampPage(callPage, callTotal, pageSize);
 *     if (at !== callPage) redirect(reportsHref(current, { callPage: at > 1 ? String(at) : undefined }));
 */
export function clampPage(page: number, total: number, pageSize: number): number {
  return Math.min(page, pageCount(total, pageSize));
}

/**
 * A `buildHref` for {@link PagerLinks} over one of the two list params.
 *
 * The pager's own default href copies the raw query string and sets the param,
 * which would start emitting `?callPage=1` and carrying stale params forward.
 * This spells the URL the way the rest of the page does, so page 1 is the
 * absence of the param.
 */
export function pagerHref(
  current: ReportParams,
  param: "callPage" | "meetPage",
): (page: number) => string {
  return (p) => {
    const value = p > 1 ? String(p) : undefined;
    return reportsHref(current, param === "callPage" ? { callPage: value } : { meetPage: value });
  };
}

/**
 * The name/value pairs a GET `<form>` must render as hidden inputs so the rest
 * of the page's filters survive the submit.
 *
 * `drop` is for the params the form itself owns or invalidates: a search box
 * renders its own `<input name="callQ">`, and a new search must land on page 1
 * rather than on whatever page the previous one reached.
 */
export function hiddenParams(
  current: ReportParams,
  drop: ReadonlyArray<keyof ReportParams> = [],
): Array<[string, string]> {
  const skip = new Set<string>(drop);
  return Object.entries(current).filter(
    (e): e is [string, string] => Boolean(e[1]) && !skip.has(e[0]),
  );
}

/**
 * The reports page's URL state, parsed once.
 *
 * Every tab needs some of this and none of them should re-derive it. The
 * window itself is `overviewWindow`'s, from `dates` and the remembered range.
 */
export interface ParsedReportParams {
  tab: ReportTab;
  /**
   * The dates this URL names, for `overviewWindow` to read beside the
   * remembered ones: empty when it names none. A link from before the one
   * range (`callRange`, `callFrom`, `callTo`) names its dates here too.
   */
  dates: { range?: string; from?: string; to?: string };
  callOutcome?: string;
  callMine: boolean;
  /**
   * A specific rep's user id, unvalidated — the parser has no user list. The
   * calls tab checks it against the roster it fetches anyway and drops anything
   * that is not a real id, so a stranger cannot probe for one from the URL.
   */
  callRep: string;
  callQ: string;
  callDir?: string;
  callPage: number;
  meetQ: string;
  /** true = matched to a contact, false = not, undefined = both. */
  meetLinked: boolean | undefined;
  meetPlatform: string;
  /** The organizer's email — the Meetings tab's owner filter. */
  meetOrganizer: string;
  meetOutcome?: MeetOutcome;
  meetLength?: MeetLength;
  meetPage: number;
  /** The engagement leaderboard's page. Its rows come from the 90-day rollup
   *  rather than the selected dates, so only its own facets really narrow it —
   *  but it shares `narrows()` with the other two pagers, which treat a change
   *  of dates as narrowing everything. Resetting to page one there is a harmless
   *  false positive, not a claim that the dates moved these rows. */
  engPage: number;
  /** The Leads tab's company funnel step whose companies are listed under it, when one was clicked. */
  funnelStep?: MainStep;
  leadsBy?: "region";
  /** The Sales cycle list's outcome, and its step (a key the tab checks against its steps). */
  cycleOutcome?: "won" | "lost";
  cycleStep?: string;
  /** The same state as a URL bag, for {@link reportsHref} / {@link hiddenParams}. */
  current: ReportParams;
}

/** Cap on free-text search, so a pasted essay cannot become a LIKE pattern. */
const QUERY_CAP = 120;

const str = (v: unknown, cap = QUERY_CAP): string =>
  typeof v === "string" ? v.slice(0, cap) : "";

/**
 * A page index: a whole number, at least 1, and finite.
 *
 * `?callPage=1.5` used to reach Postgres as `OFFSET 12.5`, which it refuses as
 * a bigint — taking out the whole tab, tiles and all, not just the list. The
 * floor is for that; the ceiling is for `?callPage=1e999`, which floors to
 * Infinity and fails the same parse. A million pages of anything is already
 * further than the data goes.
 */
const page = (v: unknown): number =>
  Math.min(Math.max(1, Math.floor(Number(v ?? 1) || 1)), 1e6);

/**
 * A yyyy-mm-dd param, or "" — junk never survives.
 *
 * This value goes back out in a date input's `defaultValue` and in the GET
 * forms' hidden inputs, so validating on the way in keeps anything unparseable
 * from being echoed back at the page.
 */
const dateStr = (v: unknown): string =>
  typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : "";

/**
 * Which tab to show, inferring one when the URL does not say.
 *
 * Links made before tabs existed carry call or meeting filters and no `tab`, and
 * so does anything a person bookmarked — landing them on Overview would look
 * like the filter had been ignored. So a `call*` param means calls and a `meet*`
 * param means meetings, and an explicit `?tab=` always wins — among the tabs
 * this instance shows. One it does not show is Overview, whether it was named
 * or inferred.
 */
function resolveTab(
  raw: Record<string, string | string[] | undefined>,
  tabs: readonly ReportTab[],
): ReportTab {
  if (tabs.includes(raw.tab as never)) return raw.tab as ReportTab;
  const named = Object.keys(raw).filter((k) => raw[k]);
  if (named.some((k) => k.startsWith("call"))) return "calls";
  if (named.some((k) => k.startsWith("meet")) && tabs.includes("meetings")) return "meetings";
  return "overview";
}

export function parseReportParams(
  raw: Record<string, string | string[] | undefined>,
  validOutcomes: readonly string[],
  /** The tabs this instance shows. */
  tabs: readonly ReportTab[] = SHOWN_TABS,
): ParsedReportParams {
  const tab = resolveTab(raw, tabs);
  const legacy = raw.range === undefined && raw.callRange !== undefined;
  const range = RANGES.find((r) => r === rangeName(legacy ? raw.callRange : raw.range));
  const custom = range === "custom";
  const dates = {
    range,
    from: custom ? dateStr(legacy ? raw.callFrom : raw.from) || undefined : undefined,
    to: custom ? dateStr(legacy ? raw.callTo : raw.to) || undefined : undefined,
  };
  const callOutcome = validOutcomes.includes(raw.callOutcome as string)
    ? (raw.callOutcome as string)
    : undefined;

  const callMine = raw.callMine === "1";
  const callRep = str(raw.callRep, 40);
  const callQ = str(raw.callQ);
  const callDir =
    raw.callDir === "inbound" || raw.callDir === "outbound" ? raw.callDir : undefined;
  const callPage = page(raw.callPage);
  const meetQ = str(raw.meetQ);
  const meetLinked =
    raw.meetLinked === "1" ? true : raw.meetLinked === "0" ? false : undefined;
  const meetPlatform = str(raw.meetPlatform, 40);
  // An email, so 254 is the real ceiling; an unknown one narrows to nothing
  // rather than being refused, the same way an unknown platform does.
  const meetOrganizer = str(raw.meetOrganizer, 254);
  const meetOutcome = MEET_OUTCOMES.includes(raw.meetOutcome as never)
    ? (raw.meetOutcome as MeetOutcome)
    : undefined;
  const meetLength = MEET_LENGTHS.includes(raw.meetLength as never)
    ? (raw.meetLength as MeetLength)
    : undefined;
  const meetPage = page(raw.meetPage);
  const engPage = page(raw.engPage);
  const funnelStep = MAIN_STEPS.includes(raw.funnelStep as never) ? (raw.funnelStep as MainStep) : undefined;
  const leadsBy = raw.leadsBy === "region" ? ("region" as const) : undefined;
  const cycleOutcome = raw.cycleOutcome === "won" || raw.cycleOutcome === "lost" ? raw.cycleOutcome : undefined;
  const cycleStep = str(raw.cycleStep, 60) || undefined;

  return {
    tab,
    dates,
    callOutcome,
    callMine,
    callRep,
    callQ,
    callDir,
    callPage,
    meetQ,
    meetLinked,
    meetPlatform,
    meetOrganizer,
    meetOutcome,
    meetLength,
    meetPage,
    engPage,
    funnelStep,
    leadsBy,
    cycleOutcome,
    cycleStep,
    current: {
      tab: tab === "overview" ? undefined : tab,
      ...dates,
      callOutcome,
      callMine: callMine ? "1" : undefined,
      callRep: callRep || undefined,
      callQ: callQ || undefined,
      callDir,
      callPage: callPage > 1 ? String(callPage) : undefined,
      meetQ: meetQ || undefined,
      meetLinked: meetLinked === undefined ? undefined : meetLinked ? "1" : "0",
      meetPlatform: meetPlatform || undefined,
      meetOrganizer: meetOrganizer || undefined,
      meetOutcome,
      meetLength,
      meetPage: meetPage > 1 ? String(meetPage) : undefined,
      engPage: engPage > 1 ? String(engPage) : undefined,
      funnelStep,
      leadsBy,
      cycleOutcome,
      cycleStep,
    },
  };
}
