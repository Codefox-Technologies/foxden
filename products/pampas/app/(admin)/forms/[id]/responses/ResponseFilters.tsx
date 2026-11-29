"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { FilterMenu, Segmented } from "@/packages/brand/react/Filter";
import { Input, SearchInput } from "@/packages/brand/react/inputs";
import { useDebounced } from "@/packages/brand/react/use-debounced";
import type { ResponseListNarrow } from "@/lib/responses/admin";
import type { ResponseCounts } from "@/lib/responses/reads";
import type { ResponseFilter } from "@/lib/responses/filter";
import { isSettledDay, nextDayRange } from "./list-params";

/**
 * The responses list's toolbar controls: the three views as a segmented
 * control with their counts, verification as a facet of the Filter menu, a
 * search over the answers, and a submitted-between pair of dates. Every
 * change rides the page's searchParams and starts again at page 1. The list honours a `recipient`
 * param but has never offered it as a control, so it is carried, not drawn.
 * §9 vocabulary: "email-verified", never "identity-verified".
 */
/** `matching`: how many rows the search and dates leave in the current view, when either is set. */
export function ResponseFilters({ value, narrow, counts, matching }: { value: ResponseFilter; narrow: ResponseListNarrow; counts: ResponseCounts; matching?: number }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [query, setQuery] = useState(narrow.q ?? "");
  const settled = useDebounced(query, 300);

  const replaceParams = (next: Record<string, string>) => {
    const qs = new URLSearchParams(searchParams);
    qs.delete("page");
    for (const [name, nextValue] of Object.entries(next)) {
      if (nextValue && !(name === "filter" && nextValue === "all")) qs.set(name, nextValue);
      else qs.delete(name);
    }
    const query = qs.toString();
    router.replace(query ? `${pathname}?${query}` : pathname);
  };

  const hint = (view: ResponseFilter["filter"], count: number) => matching !== undefined && view === value.filter ? `${matching} of ${count}` : count;

  useEffect(() => {
    if (settled.trim() !== (narrow.q ?? "")) replaceParams({ q: settled.trim() });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a settled change of the box moves the URL
  }, [settled]);

  return (
    <>
      <SearchInput aria-label="Search answers" placeholder="Search answers" value={query} onValueChange={setQuery} />
      <Segmented
        label="Status"
        value={value.filter}
        onValueChange={(next) => replaceParams({ filter: next })}
        options={[
          { value: "all", label: "All", hint: hint("all", counts.total) },
          { value: "spam", label: "Suspected spam", hint: hint("spam", counts.spam) },
          { value: "deleted", label: "Deleted", hint: hint("deleted", counts.deleted) },
        ]}
      />
      <FilterMenu
        facets={[
          {
            name: "verified",
            label: "Verified",
            anyLabel: "All",
            options: [
              { value: "yes", label: "Email-verified" },
              { value: "no", label: "Not verified" },
            ],
          },
        ]}
        defaultValue={{ verified: value.verified ?? "" }}
        onValueChange={replaceParams}
      />
      {/* one group, so the pair wraps together and never leaves "to" alone on a row */}
      <span className="flex flex-none items-center gap-2 whitespace-nowrap text-sm">
        <label className="flex items-center gap-1">
          From
          <Input type="date" size="sm" value={narrow.from ?? ""} onValueChange={(next) => { if (isSettledDay(next)) replaceParams(nextDayRange(narrow, "from", next)); }} />
        </label>
        <label className="flex items-center gap-1">
          To
          <Input type="date" size="sm" value={narrow.to ?? ""} onValueChange={(next) => { if (isSettledDay(next)) replaceParams(nextDayRange(narrow, "to", next)); }} />
        </label>
      </span>
    </>
  );
}
