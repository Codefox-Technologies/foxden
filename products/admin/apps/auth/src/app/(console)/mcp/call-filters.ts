import { hrefWith, textParam } from "@codefox/shared/list/params.ts";
import { type AppId } from "@codefox/shared/contracts/events.ts";
import { CONSOLE_APP_IDS } from "@/lib/console-apps";
import { isToolCategory, type ToolCategory } from "@/lib/tool-categories";
import { PERIODS, isPeriod, type CallFilters, type Period } from "@/modules/mcp-events/insights";

/** The filters the Assistants pages share, as they ride in the address. */
export interface CallParams {
  period: Period;
  app?: AppId;
  person?: string;
  identityRef?: string;
  tool?: string;
  category?: ToolCategory;
  status?: "succeeded" | "failed" | "refused";
}

export const DEFAULT_PERIOD: Period = "7d";

export const PERIOD_OPTIONS: readonly { value: Period; label: string; words: string }[] = [
  { value: "24h", label: "24 hours", words: "in the last 24 hours" },
  { value: "7d", label: "7 days", words: "in the last 7 days" },
  { value: "30d", label: "30 days", words: "in the last 30 days" },
];

export const periodWords = (period: Period) => PERIOD_OPTIONS.find((option) => option.value === period)!.words;

export function readCallParams(raw: Record<string, string | string[] | undefined>): CallParams {
  const app = textParam(raw.app);
  const status = textParam(raw.status);
  const category = textParam(raw.category);
  const period = textParam(raw.period);
  const person = textParam(raw.person);
  return {
    period: isPeriod(period) ? period : DEFAULT_PERIOD,
    app: app && CONSOLE_APP_IDS.includes(app as AppId) ? (app as AppId) : undefined,
    person: person && person.length <= 128 ? person : undefined,
    identityRef: textParam(raw.identityRef),
    tool: textParam(raw.tool),
    category: isToolCategory(category) ? category : undefined,
    status: status === "succeeded" || status === "failed" || status === "refused" ? status : undefined,
  };
}

export const toFilters = (p: CallParams): CallFilters => ({ ...p, sinceHours: PERIODS[p.period] });

/** The address of a page under these filters, with some changed (`undefined` drops one). */
export function callsHref(path: string, p: CallParams, change: Partial<Record<keyof CallParams, string | undefined>> = {}, extra: Record<string, string | undefined> = {}): string {
  const next = { ...p, ...change };
  return hrefWith(path, {
    period: next.period === DEFAULT_PERIOD ? undefined : next.period,
    person: next.person,
    app: next.app,
    category: next.category,
    status: next.status,
    tool: next.tool,
    identityRef: next.identityRef,
    ...extra,
  });
}

/** The filters as strings, for the pager to carry from page to page. */
export function pagerFilters(p: CallParams): Record<string, string | undefined> {
  return { period: p.period === DEFAULT_PERIOD ? undefined : p.period, person: p.person, app: p.app, category: p.category, status: p.status, tool: p.tool, identityRef: p.identityRef };
}
