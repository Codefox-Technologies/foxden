import { csvCell, csvLine } from "@codefox/shared/files/csv.ts";
import type { DbOrTx } from "@/lib/db/client";
import { goalFigures, goalWhat, listGoals } from "./goals";
import { periodWords } from "./period";
import { FACET_WORDS, readCounts, type Filter } from "./query";
import { websiteAnswer, websiteBreakdown, type Breakdown, type BreakdownRow, type WebsiteQuestion } from "./website";
import { zipFiles } from "./zip";

const ROWS = 5_000;
const csv = (head: string, columns: readonly string[], rows: ReadonlyArray<readonly unknown[]>) => [head, csvLine(columns), ...rows.map((r) => csvLine(r))].join("\n") + "\n";

const filterLine = (filters: readonly Filter[]) =>
  filters.length ? filters.map((f) => `${FACET_WORDS[f.facet]} ${f.op.replace(/_/g, " ")} ${f.values.join(" or ")}`).join("; ") : "no filter";

export async function exportFiles(dbx: DbOrTx, q: WebsiteQuestion, now = new Date()): Promise<Array<{ name: string; text: string }>> {
  const a = await websiteAnswer(dbx, q, now);
  const counted = a.rows ? "the visits themselves (visitors told apart within a day)" : "anonymous counts";
  const head = (what: string) => csvCell(`# ${what}. ${periodWords(q.period)}, ${a.range.from} to ${a.range.to}. Filters: ${filterLine(q.filters)}. Counted from ${counted}.`);
  const files: Array<{ name: string; text: string }> = [];
  files.push({
    name: "by-day.csv",
    text: csv(
      head("Visits by day"),
      ["day", "visitors", "visits", "sign-ups"],
      a.byDay.map((d) => [d.day, a.base.estimate === "none" ? "" : d.visitors, d.visits, a.filtered ? "" : d.signups]),
    ),
  });
  const breakdown = async (by: Breakdown) => (await websiteBreakdown(dbx, q, by, ROWS, now)).rows;
  const rowsOf = (rows: readonly BreakdownRow[]) => rows.map((r) => [r.name, r.visitors ?? "", r.visits, r.count ?? "", r.bounceRatePercent ?? "", r.seconds ?? ""]);
  const columns = ["name", "visitors", "visits", "views or times", "bounce rate %", "seconds"];
  for (const [by, name, what] of [
    ["page", "pages.csv", "Pages"],
    ["entry", "entry-pages.csv", "Entry pages"],
    ["exit", "exit-pages.csv", "Exit pages"],
    ["channel", "sources-channel.csv", "Where visits came from, by channel"],
    ["source", "sources-source.csv", "Where visits came from, by source"],
    ["medium", "sources-medium.csv", "Where visits came from, by medium"],
    ["campaign", "sources-campaign.csv", "Where visits came from, by campaign"],
    ["content", "sources-content.csv", "Where visits came from, by content"],
    ["term", "sources-term.csv", "Where visits came from, by term"],
    ["referrer", "sources-referrer.csv", "Where visits came from, by referring site"],
    ["event", "actions.csv", "Actions"],
    ["device", "devices.csv", "Devices"],
  ] as const) {
    files.push({ name, text: csv(head(what), columns, rowsOf(await breakdown(by))) });
  }
  const next = await breakdown("next_page");
  files.push({ name: "next-pages.csv", text: csv(head("Next pages"), ["page", "next page", "times"], next.map((r) => [r.name, r.next ?? "", r.visits])) });
  // Counts alone: no filter reaches them.
  const ids = q.scope.kind === "site" ? [q.scope.siteId] : a.base.sites.map((s) => s.id);
  const landings = await readCounts<{ path: string; source: string; arrivals: number }>(dbx, "landing", ids, a.range, ["path", "source"], ["arrivals"]);
  files.push({
    name: "landings.csv",
    text: csv(csvCell(`# Landings by source. ${periodWords(q.period)}, ${a.range.from} to ${a.range.to}. No filter reaches them. Counted from anonymous counts.`), ["page", "source", "arrivals"], landings.sort((x, y) => y.arrivals - x.arrivals).slice(0, ROWS).map((r) => [r.path, r.source, r.arrivals])),
  });
  const props = await readCounts<{ name: string; key: string; value: string; events: number }>(dbx, "prop", ids, a.range, ["name", "key", "value"], ["events"]);
  files.push({
    name: "properties.csv",
    text: csv(csvCell(`# Actions' properties. ${periodWords(q.period)}, ${a.range.from} to ${a.range.to}. No filter reaches them. Counted from anonymous counts.`), ["action", "key", "value", "times"], props.sort((x, y) => y.events - x.events).slice(0, ROWS).map((r) => [r.name, r.key, r.value, r.events])),
  });
  const goals = await listGoals(dbx);
  const figures = await Promise.all(goals.map((g) => goalFigures(dbx, g, q, now, a.base)));
  files.push({
    name: "goals.csv",
    text: csv(
      head("Goals"),
      ["goal", "what makes it", "reached", "converting visitors", "conversion rate %", "per 100 visits", "value"],
      goals.map((g, i) => {
        const f = figures[i]!;
        return [g.name, goalWhat(g), f.completions, f.converting ?? "", f.ratePercent ?? "", f.per100Visits ?? "", f.value.map((v) => `${(v.minor / 100).toFixed(2)} ${v.currency}`).join("; ")];
      }),
    ),
  });
  return files;
}

export async function exportZip(dbx: DbOrTx, q: WebsiteQuestion, now = new Date()): Promise<{ name: string; zip: Buffer }> {
  const files = await exportFiles(dbx, q, now);
  return { name: `website-${now.toISOString().slice(0, 10)}.zip`, zip: zipFiles(files, now) };
}
