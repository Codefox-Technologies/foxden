import { composeEmail, type EmailBlock } from "@codefox/shared/email/compose.ts";
import { unsubscribeHeaders } from "@codefox/shared/email/envelope.ts";
import { LINK_FALLBACK, resolveEmailBrand } from "@codefox/shared/email/shell.ts";
import { contentEmailBrand } from "@/lib/design/palette";
import { moneyList, type MoneyLike } from "@/lib/revenue/money";
import { RIDE_WORDS } from "@/lib/reports/words";
import { REPORT_WORDS } from "./words";

/**
 * A Results mail's words, with why the reader gets it, the stop link and the one-click unsubscribe headers. Revenue
 * is in it only for a member who may see revenue; an outside address never gets it, and is never offered a way into
 * Growth.
 */

type Row = { label: string; value: number | string };
export interface ReportFigures {
  site: string;
  period: string;
  traffic: { visitors: number | null; visits: number; pageViews: number; bounceRatePercent: number | null; seconds: number | null; visitsChange: number | null } | null;
  pages: Row[] | null;
  sources: { channels: Row[]; campaigns: Row[] } | null;
  countries: Row[] | null;
  goals: Array<{ name: string; reached: number; per100: number | null; value: MoneyLike[] }> | null;
  revenue: { touched: MoneyLike[]; byChannel: Array<{ name: string; credited: MoneyLike[] }> } | null;
}

export interface ReportMailInput {
  company: string;
  accent: string | null;
  logoUrl: string | null;
  name: string;
  figures: ReportFigures;
  /** Whether this reader's variant holds revenue (a member who may see it; never an outside address). */
  revenue: boolean;
  when: string;
  addedBy: string;
  /** Growth's page for a member, the mail's shared link for an outside address, or none. */
  button: { url: string; label: string } | null;
  stopUrl: string;
  reports?: ReadonlyArray<{ name: string; rows: ReadonlyArray<readonly [string, string]>; total: string | null; csvUrl: string }>;
  reportNotes?: readonly string[];
}

const n = (v: number) => v.toLocaleString("en-GB");
const shown = (v: number | string) => (typeof v === "number" ? n(v) : v);
const total = (rows: readonly Row[]) => rows.reduce((s, r) => s + (typeof r.value === "number" ? r.value : 0), 0);
const share = (v: number | string, all: number) => (typeof v === "number" && all ? `, ${Math.round((v / all) * 100)}%` : "");
const length = (s: number) => (s >= 60 ? `${Math.floor(s / 60)} min ${Math.round(s % 60)} s` : `${Math.round(s)} s`);
const changeWords = (pct: number | null) => (pct === null ? "" : pct === 0 ? ", the same as the period before" : `, ${pct > 0 ? "up" : "down"} ${Math.abs(pct)}%`);

export function summaryLine(f: ReportFigures): string {
  const parts: string[] = [];
  if (f.traffic) {
    const t = f.traffic;
    parts.push(t.visitors !== null ? `${n(t.visitors)} visitors made ${n(t.visits)} visits${changeWords(t.visitsChange)}` : `${n(t.visits)} visits${changeWords(t.visitsChange)}`);
  }
  const goal = f.goals?.find((g) => g.reached > 0);
  if (goal) parts.push(`${goal.name} reached ${n(goal.reached)}${goal.per100 !== null ? `, ${goal.per100.toLocaleString("en-GB")} per 100 visits` : ""}`);
  return parts.length ? `${parts.join("; ")}.` : `The figures of ${f.site} for the ${f.period}.`;
}

export function reportMail(input: ReportMailInput): { subject: string; html: string; text: string; headers: Record<string, string> } {
  const f = input.figures;
  const body: EmailBlock[] = [summaryLine(f)];
  if (f.traffic) {
    const t = f.traffic;
    body.push({ heading: "Traffic" });
    body.push({
      rows: [
        ...(t.visitors !== null ? ([["Visitors", n(t.visitors)]] as const) : []),
        ["Visits", `${n(t.visits)}${changeWords(t.visitsChange)}`],
        ["Page views", n(t.pageViews)],
        ...(t.bounceRatePercent !== null ? ([["Bounce rate", `${t.bounceRatePercent.toLocaleString("en-GB")}%`]] as const) : []),
        ...(t.seconds !== null ? ([["Visit length", length(t.seconds)]] as const) : []),
      ],
    });
  }
  const top = (title: string, rows: readonly Row[], unit: string) => {
    if (!rows.length) return;
    const all = total(rows);
    body.push({ heading: title });
    body.push({ rows: rows.slice(0, 5).map((r) => [r.label, `${shown(r.value)} ${unit}${share(r.value, all)}`] as const) });
  };
  if (f.pages) top("Top pages", f.pages, "visits");
  if (f.sources) {
    top("Sources", f.sources.channels, "visits");
    top("Campaigns", f.sources.campaigns, "visits");
  }
  if (f.countries) {
    top("Countries", f.countries, "visitors");
    if (f.countries.length) body.push({ note: REPORT_WORDS.geo });
  }
  if (f.goals?.length) {
    body.push({ heading: "Actions" });
    body.push({
      rows: f.goals.map((g) => [g.name, `${n(g.reached)}${g.per100 !== null ? `, ${g.per100.toLocaleString("en-GB")} per 100 visits` : ""}${g.value.length ? `, worth ${moneyList(g.value)}` : ""}`] as const),
    });
  }
  if (input.revenue && f.revenue) {
    body.push({ heading: "Revenue" });
    body.push({
      rows: [["Won revenue marketing touched", moneyList(f.revenue.touched)], ...f.revenue.byChannel.filter((c) => c.credited.length).slice(0, 5).map((c) => [c.name, moneyList(c.credited)] as const)],
    });
    body.push({ note: REPORT_WORDS.revenueAside });
  }
  for (const r of input.reports ?? []) {
    body.push({ heading: r.name });
    body.push({ rows: [...r.rows, [RIDE_WORDS.csv, RIDE_WORDS.csvLink, r.csvUrl]] });
    if (r.total) body.push({ note: r.total });
  }
  for (const note of input.reportNotes ?? []) body.push({ note });
  const { html, text } = composeEmail({
    brand: resolveEmailBrand({ name: input.company, accent: input.accent, logoUrl: input.logoUrl }, contentEmailBrand(input.company)),
    preheader: summaryLine(f),
    title: `${f.site}, ${f.period}`,
    body,
    ...(input.button ? { action: { url: input.button.url, label: input.button.label, fallbackLabel: LINK_FALLBACK } } : {}),
    footer: [REPORT_WORDS.why(input.when, input.addedBy), { label: REPORT_WORDS.stop, url: input.stopUrl }],
  });
  return { subject: `${input.name}: ${f.site}, ${f.period}`, html, text, headers: unsubscribeHeaders(input.stopUrl, { oneClick: true }) };
}

/** No person named. */
export function reportPostLines(name: string, f: ReportFigures): { summary: string; lines: string[] } {
  const lines = [summaryLine(f)];
  for (const r of (f.pages ?? []).slice(0, 3)) lines.push(`${r.label}: ${shown(r.value)} visits`);
  for (const r of (f.sources?.channels ?? []).slice(0, 3)) lines.push(`${r.label}: ${shown(r.value)} visits`);
  return { summary: `${name}: ${f.site}, ${f.period}`, lines };
}
