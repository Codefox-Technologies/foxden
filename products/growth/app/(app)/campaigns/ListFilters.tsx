"use client";

import { useEffect, useState, type ReactNode } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { FilterMenu, type FilterFacet } from "@/packages/brand/react/Filter";
import { SearchInput } from "@/packages/brand/react/inputs";
import { Count } from "@/packages/brand/react/ToolbarBand";
import { useDebounced } from "@/packages/brand/react/use-debounced";

export function ListFilters({
  facets,
  values,
  matching,
  search,
  actions,
  size,
}: {
  facets: FilterFacet[];
  values: Record<string, string>;
  /** Left out where the page's head already counts the list (Campaigns). */
  matching?: ReactNode;
  search?: { q: string; label: string; placeholder: string };
  actions?: ReactNode;
  size?: "default" | "sm";
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [query, setQuery] = useState(search?.q ?? "");
  const settled = useDebounced(query, 300);

  const replace = (next: Record<string, string>) => {
    const qs = new URLSearchParams(searchParams);
    qs.delete("cursor");
    qs.delete("at");
    for (const [name, value] of Object.entries(next)) {
      if (value) qs.set(name, value);
      else qs.delete(name);
    }
    const s = qs.toString();
    router.replace(s ? `${pathname}?${s}` : pathname, { scroll: false });
  };

  useEffect(() => {
    if (search && settled.trim() !== search.q) replace({ q: settled.trim() });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a settled change of the box moves the address
  }, [settled]);

  return (
    <>
      {search ? <SearchInput aria-label={search.label} placeholder={search.placeholder} value={query} onValueChange={setQuery} /> : null}
      <FilterMenu facets={facets} defaultValue={values} onValueChange={replace} size={size} />
      {/* Only a spacer: it takes what room is left and never pushes the count to a line of its own (a phone). */}
      <span className="fx-toolbar-grow growth-toolbar-spacer" />
      <span role="status">{matching ? <Count>{matching}</Count> : null}</span>
      {actions}
    </>
  );
}
