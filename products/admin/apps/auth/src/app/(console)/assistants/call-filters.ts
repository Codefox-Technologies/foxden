import { hrefWith, textParam } from "@codefox/shared/list/params.ts";
import { type AppId } from "@codefox/shared/contracts/events.ts";
import { consoleAppIds } from "@/lib/console-apps";
import { isToolCategory, type ToolCategory } from "@/lib/tool-categories";
import { PERIODS, isPeriod, type CallFilters, type Period } from "@/modules/mcp-events/insights";

export interface CallParams {
  period: Period;
  app?: AppId;
  person?: string;
  identityRef?: string;
  tool?: string;
  category?: ToolCategory;
  status?: "succeeded" | "failed" | "refused";
}

const DEFAULT_PERIOD: Period = "7d";

export const PERIOD_OPTIONS: readonly { value: Period; label: string }[] = [
  { value: "24h", label: "24 hours" },
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
];

export function readCallParams(raw: Record<string, string | string[] | undefined>): CallParams {
  const app = textParam(raw.app);
  const status = textParam(raw.status);
  const category = textParam(raw.category);
  const period = textParam(raw.period);
  const person = textParam(raw.person);
  return {
    period: isPeriod(period) ? period : DEFAULT_PERIOD,
    app: app && consoleAppIds().includes(app as AppId) ? (app as AppId) : undefined,
    person: person && person.length <= 128 ? person : undefined,
    identityRef: textParam(raw.identityRef),
    tool: textParam(raw.tool),
    category: isToolCategory(category) ? category : undefined,
    status: status === "succeeded" || status === "failed" || status === "refused" ? status : undefined,
  };
}

export const toFilters = (p: CallParams): CallFilters => ({ ...p, sinceHours: PERIODS[p.period] });

const PATH = "/assistants";

export function callsHref(p: CallParams, change: Partial<Record<keyof CallParams, string | undefined>> = {}): string {
  return hrefWith(PATH, pagerFilters({ ...p, ...change } as CallParams));
}

export function pagerFilters(p: CallParams): Record<string, string | undefined> {
  return { period: p.period === DEFAULT_PERIOD ? undefined : p.period, person: p.person, app: p.app, category: p.category, status: p.status, tool: p.tool, identityRef: p.identityRef };
}
