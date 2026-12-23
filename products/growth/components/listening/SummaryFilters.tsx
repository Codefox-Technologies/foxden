"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { FilterMenu, type FilterFacet } from "@/packages/brand/react/Filter";

/** In the address, so the page stays a server page and a filtered view can be shared or reloaded. */
export function SummaryFilters({ facets, values, restart = false }: { facets: FilterFacet[]; values: Record<string, string>; /** A paged list starts again on its first page. */ restart?: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  return (
    <FilterMenu
      facets={facets}
      defaultValue={values}
      size="sm"
      align="end"
      onValueChange={(next) => {
        const qs = new URLSearchParams(params);
        if (restart) {
          qs.delete("cursor");
          qs.delete("at");
        }
        for (const [name, value] of Object.entries(next)) {
          if (value) qs.set(name, value);
          else qs.delete(name);
        }
        const s = qs.toString();
        router.replace(s ? `${pathname}?${s}` : pathname, { scroll: false });
      }}
    />
  );
}
