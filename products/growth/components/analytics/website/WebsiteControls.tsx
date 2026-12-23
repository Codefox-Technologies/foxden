"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, buttonClass } from "@/packages/brand/react/controls";
import { DateRangePicker } from "@/packages/brand/react/DateField";
import { FilterMenu, type FilterFacet } from "@/packages/brand/react/Filter";
import { Picker } from "@/packages/brand/react/Picker";
import { Popover, PopoverContent, PopoverTrigger } from "@/packages/brand/react/Popover";
import { daySpanWords } from "@/lib/time/words";

/** Each keeps the rest of the question in the address, so a link to the page is the question. */

export function WebsiteSitePicker({ options, value, keep, base = "/results/website" }: { options: ReadonlyArray<{ value: string; label: string }>; value: string; keep: string; base?: string }) {
  const router = useRouter();
  return <Picker aria-label="Choose a site" value={value} search={options.length > 7} options={[...options]} onValueChange={(site) => router.push(`${base}?site=${encodeURIComponent(site)}${keep}`)} />;
}

export function WebsiteRange({ from, to, today, keep, chosen }: { from: string; to: string; today: string; keep: string; chosen: boolean }) {
  const router = useRouter();
  const [range, setRange] = useState<{ from?: string; to?: string }>({ from, to });
  return (
    <Popover>
      <PopoverTrigger className={buttonClass({ variant: chosen ? "primary" : "secondary", size: "sm" })}>{chosen ? daySpanWords(from, to) : "Other dates"}</PopoverTrigger>
      <PopoverContent aria-label="Two days of your own">
        <div className="growth-web-range">
          <DateRangePicker label="Two days of your own" size="sm" max={today} today={today} timeZone="UTC" value={range} onValueChange={setRange} />
          <Button size="sm" variant="primary" disabled={!range.from || !range.to} onClick={() => router.push(`/results/website?from=${range.from}&to=${range.to}${keep}`)}>
            Show
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function WebsiteFilters({ facets, value, keep }: { facets: readonly FilterFacet[]; value: Readonly<Record<string, string>>; keep: ReadonlyArray<readonly [string, string]> }) {
  return (
    <form method="get" action="/results/website" className="growth-web-filters">
      {keep.map(([name, v], i) => (
        <input key={`${name}-${i}`} type="hidden" name={name} value={v} />
      ))}
      <FilterMenu facets={facets} defaultValue={value} submitOnChange size="sm" />
    </form>
  );
}
