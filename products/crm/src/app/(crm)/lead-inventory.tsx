"use client";

import { progressionBreakdown, progressionTotal, STAGE_PART_WORDS, stageParts, type LeadProgressGroup } from "@/modules/leads/progression";
import { useState } from "react";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { FilterMenu, Segmented } from "@brand/react/Filter";
import { Button, Card } from "@brand/react/controls";
import { hrefWith } from "@codefox/shared/list/params";
import { inventoryBreakdown, LEAD_INVENTORY_STAGES, type LeadInventoryDimension, type LeadInventoryGroup } from "@/modules/leads/inventory";
import { STAGE_KEY } from "@/modules/leads/stage-roles";
import { useRecordWords } from "@/components/record-words";

const dimensions = [{ value: "stage", label: "Stage" }, { value: "source", label: "Source" }, { value: "region", label: "Region" }] as const;

/**
 * The Leads card, in one of two shapes, so what is cumulative stays apart from
 * what the dates hold (Bastian). With `toDate`: Leads to date, every
 * lead at every stage it has reached, the dates aside, beside how many stand
 * there now. With `period`: Lead progress, the leads with a step in the
 * Overview's dates, at every stage they reached there (cumulative) or at the
 * last one (distinct). Each bucket opens the leads behind its number. To date,
 * each stage says where its leads are now, in parts that add up to it and each
 * open their own leads (Bastian).
 */
export function LeadInventory({ groups, total, labels, period, toDate, title: named, parts }: {
  /** Its Configure panel's (Corwin): a heading of its own, and the breakdowns offered, the first open. */
  title?: string;
  parts?: string[];
  groups: LeadProgressGroup[];
  total: number;
  labels: Record<LeadInventoryDimension, Record<string, string>>;
  period?: { params: Record<string, string | undefined>; mode: "cumulative" | "distinct" };
  toDate?: { params: Record<string, string | undefined>; now: LeadInventoryGroup[]; since: string | null; convertedPeople: number };
}) {
  const offered = parts?.length ? dimensions.filter((d) => parts.includes(d.value)).sort((a, b) => parts.indexOf(a.value) - parts.indexOf(b.value)) : [...dimensions];
  const [dimension, setDimension] = useState<LeadInventoryDimension>(offered[0]?.value ?? "stage");
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [expanded, setExpanded] = useState(false);
  const matching = progressionTotal(groups, filters);
  const breakdown = (value: LeadInventoryDimension) => progressionBreakdown(groups, filters, value);
  const counts = breakdown(dimension);
  const now = toDate && dimension !== "stage" ? inventoryBreakdown(toDate.now, filters, dimension) : null;
  const facets = dimensions.map(({ value, label }) => {
    const available = breakdown(value);
    const values = value === "stage" ? [...LEAD_INVENTORY_STAGES] : [...new Set(groups.map((g) => g[value]))].sort((a, b) => (labels[value][a] ?? a).localeCompare(labels[value][b] ?? b));
    return { name: value, label, options: values.map((key) => ({ value: key, label: labels[value][key] ?? key, hint: available.get(key) ?? 0 })) };
  });
  const rows = dimension === "stage" ? LEAD_INVENTORY_STAGES.map((key) => [key, counts.get(key) ?? 0] as const)
    : [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const shown = dimension === "stage" || expanded ? rows : rows.slice(0, 6);
  const breakdownTotal = dimension === "stage" ? matching : [...counts.values()].reduce((sum, count) => sum + count, 0);
  // Both open the leads behind the number: to date, or in the same dates.
  const listHref = (selected: Record<string, string | undefined>) =>
    hrefWith("/overview/detail", { ...(toDate ?? period)?.params, metric: toDate ? "leads_to_date" : "lead_stage", stage: selected.stage, part: selected.part, leadSource: selected.source, region: selected.region });
  // The instance's words for a lead and an opportunity (Corwin).
  const w = useRecordWords();
  const title = named ?? w(toDate ? "Leads to date" : "Lead progress");
  const id = toDate ? "leads-to-date-title" : "lead-progress-title";
  return <section aria-labelledby={id} data-viz="leads">
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 pb-3 pt-4">
        <div className="flex flex-wrap items-baseline gap-x-3">
          <h3 id={id} className="text-base font-semibold">{title}</h3>
          <span className="text-2xl font-semibold tracking-tight tabular-nums" data-metric={toDate ? "Leads to date" : "Leads in period"} aria-live="polite">{matching.toLocaleString("en-GB")}</span>
          <span className="text-xs text-muted-foreground">{Object.values(filters).some(Boolean) ? `of ${total.toLocaleString("en-GB")}` : toDate ? toDate.since ? `since ${toDate.since}` : "to date" : w("leads reached a stage in these dates")}</span>
        </div>
        <div className="flex flex-wrap items-center gap-3 max-sm:w-full max-sm:justify-between max-sm:gap-2">
          {offered.length > 1 && <Segmented label={toDate ? "Leads to date breakdown" : "Lead progress breakdown"} size="sm" value={dimension} options={offered} onValueChange={(value) => { setDimension(value as LeadInventoryDimension); setExpanded(false); }} />}
          <FilterMenu label={w("Filter leads")} size="sm" facets={facets} value={filters} onValueChange={setFilters} />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-x-5 gap-y-1 px-3 pb-2 md:grid-cols-3 md:gap-x-7" aria-label={`${title} by ${dimension}`}>
        {shown.map(([key, count]) => { const parts = toDate && dimension === "stage" ? stageParts(groups, filters, key) : [];
          return <div key={key} className="flex min-w-0 flex-col rounded-lg transition-colors hover:bg-[var(--fx-hover,var(--fx-accent-soft))]"><Link href={listHref({ ...filters, [dimension]: key })}
          title={`${w("Open the leads behind")} ${labels[dimension][key] ?? key}`}
          className={`block min-w-0 flex-1 rounded-lg px-2 py-2 text-left focus-visible:outline-2 focus-visible:outline-[var(--fx-accent)] ${count ? "" : "text-muted-foreground"}`}>
          <span className="flex min-h-5 items-center justify-between gap-3 text-sm"><span className="min-w-0 break-words">{labels[dimension][key] ?? key}</span>
            <span className="flex shrink-0 items-baseline gap-2">{now && <span className="text-xs text-muted-foreground tabular-nums" title={`${now.get(key) ?? 0} at this ${dimension} now`}>{(now.get(key) ?? 0).toLocaleString("en-GB")} now</span>}<strong className="text-base font-semibold tabular-nums">{count.toLocaleString("en-GB")}</strong></span></span>
          <span aria-hidden className="mt-2.5 block h-1 overflow-hidden rounded-full bg-secondary/70">
            <span className="block h-full rounded-full bg-[var(--viz-focus)]" style={{width:`${breakdownTotal ? count / breakdownTotal * 100 : 0}%`}} />
          </span>
        </Link>
        {/* Where the leads that reached the stage are now, adding up to its number, each part its own list. */}
        {parts.length > 0 && <p className="px-2 pb-1 text-xs text-muted-foreground">{parts.map(([part, n], i) => <span key={part}>{i ? " · " : ""}<Link href={listHref({ ...filters, stage: key, part })}
          className="tabular-nums hover:text-accent-700 focus-visible:outline-2 focus-visible:outline-[var(--fx-accent)]">{n.toLocaleString("en-GB")} {STAGE_PART_WORDS[part]}</Link></span>)}</p>}
        </div>; })}
        {rows.length === 0 && <p className="col-span-full py-3 text-sm text-muted-foreground">{w("No leads match these filters.")}</p>}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 pb-4 pt-2">
        <p className="text-xs text-muted-foreground" title={w("Individual lead records; test records are excluded.")}>{w(toDate ? `Each lead counted at every stage it has reached, so a meeting held was also booked. Under each stage, where those leads are now: went further, here now or dropped out (disqualified). Converted counts opportunities${convertedNote(toDate)}.` : period?.mode === "distinct" ? "Each lead counted once, at the last stage it reached in these dates. Converted counts opportunities." : "Each lead counted at every stage it reached in these dates. Converted counts opportunities.")}</p>
        <div className="flex items-center gap-4">
          {dimension !== "stage" && rows.length > 6 && <Button variant="ghost" size="xs" onClick={() => setExpanded(!expanded)}>{expanded ? "Show less" : `Show all ${rows.length}`}</Button>}
          <Link href={listHref(filters)} className="inline-flex items-center gap-1 text-xs font-medium text-accent-700">View {matching.toLocaleString("en-GB")} {w(matching === 1 ? "lead" : "leads")}<ArrowUpRight size={14} aria-hidden /></Link>
        </div>
      </div>
    </Card>
  </section>;
}

/** "7 people were converted into 6": said when a second person joined an opportunity, so "now" adds up. */
function convertedNote({ now, convertedPeople }: { now: LeadInventoryGroup[]; convertedPeople: number }) {
  const opportunities = now.filter((group) => group.stage === STAGE_KEY.converted).reduce((sum, group) => sum + group.count, 0);
  return convertedPeople > opportunities ? `: ${convertedPeople} people were converted into ${opportunities}` : "";
}
