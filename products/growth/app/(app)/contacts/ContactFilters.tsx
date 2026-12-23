"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { FilterMenu, type FilterFacet } from "@/packages/brand/react/Filter";
import { SearchInput } from "@/packages/brand/react/inputs";
import { Menu, MenuButton, MenuContent, MenuRadioGroup, MenuRadioItem } from "@/packages/brand/react/Popover";
import { Count } from "@/packages/brand/react/ToolbarBand";
import { useDebounced } from "@/packages/brand/react/use-debounced";

const SORTS = [
  ["newest", "Newest first"],
  ["oldest", "Oldest first"],
  ["updated", "Recently changed"],
  ["email", "Address, A to Z"],
  ["score", "Highest score first"],
] as const;

export function ContactFilters({
  q,
  values,
  facets,
  sort,
  matching,
}: {
  q: string;
  values: Record<string, string>;
  facets?: FilterFacet[];
  sort: string;
  /** How many the filters match, said only while some narrow the list (the tab already counts everyone). */
  matching?: string | null;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [query, setQuery] = useState(q);
  const settled = useDebounced(query, 300);

  const replace = (next: Record<string, string>) => {
    const qs = new URLSearchParams(searchParams);
    for (const k of ["after", "before", "at"]) qs.delete(k);
    for (const [name, value] of Object.entries(next)) {
      if (value) qs.set(name, value);
      else qs.delete(name);
    }
    const s = qs.toString();
    router.replace(s ? `${pathname}?${s}` : pathname);
  };

  useEffect(() => {
    if (settled.trim() !== q) replace({ q: settled.trim() });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a settled change of the box moves the address
  }, [settled]);

  return (
    <>
      <SearchInput aria-label="Search contacts" placeholder="Name, address or company" value={query} onValueChange={setQuery} />
      {facets?.length ? <FilterMenu facets={facets} defaultValue={values} onValueChange={replace} /> : null}
      <Menu>
        <MenuButton label="Sort" value={SORTS.find(([v]) => v === sort)?.[1] ?? SORTS[0][1]} size="sm" />
        <MenuContent>
          <MenuRadioGroup value={sort} onValueChange={(next) => replace({ sort: next === "newest" ? "" : next })}>
            {SORTS.map(([value, label]) => (
              <MenuRadioItem key={value} value={value}>
                {label}
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuContent>
      </Menu>
      <span role="status">{matching ? <Count>{matching}</Count> : null}</span>
    </>
  );
}
