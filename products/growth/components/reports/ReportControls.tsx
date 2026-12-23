"use client";

import { useRouter } from "next/navigation";
import { FilterMenu, type FilterFacet } from "@/packages/brand/react/Filter";
import { Picker } from "@/packages/brand/react/Picker";

/**
 * Each keeps the rest of the question in the address (`keep`), so a link to the page, and its export,
 * are the question.
 */

const PERIODS = [
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
  { value: "90d", label: "Last 90 days" },
  { value: "12m", label: "Last 12 months" },
  { value: "this_month", label: "This month" },
  { value: "last_month", label: "Last month" },
  { value: "today", label: "Today" },
];

export function ReportPeriod({ base, value, keep, own }: { base: string; value: string; keep: string; own: { value: string; label: string } | null }) {
  const router = useRouter();
  const options = own && !PERIODS.some((p) => p.value === own.value) ? [own, ...PERIODS] : PERIODS;
  return (
    <span className="growth-report-period">
      <Picker aria-label="Period" value={value} options={options} onValueChange={(p) => router.push(`${base}?${p.includes(":") ? `from=${p.split(":")[0]}&to=${p.split(":")[1]}` : `period=${encodeURIComponent(p)}`}${keep}`)} />
    </span>
  );
}

export function ReportFilters({ action, facets, value, keep }: { action: string; facets: readonly FilterFacet[]; value: Readonly<Record<string, string>>; keep: ReadonlyArray<readonly [string, string]> }) {
  return (
    <form method="get" action={action}>
      {keep.map(([name, v], i) => (
        <input key={`${name}-${i}`} type="hidden" name={name} value={v} />
      ))}
      <input type="hidden" name="fx" value="1" />
      <FilterMenu facets={facets} defaultValue={value} submitOnChange size="sm" />
    </form>
  );
}
