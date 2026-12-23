"use client";

import { useRouter } from "next/navigation";
import { FilterMenu, type FilterFacet } from "@/packages/brand/react/Filter";
import { listHref, type Kind } from "./list-href";

export interface OwnerOption {
  id: string;
  label: string;
  name: string;
}

export default function DocumentFilters({
  kind,
  includeTest,
  owners,
  owner,
  status,
  batch,
}: {
  kind: Kind;
  includeTest: boolean;
  owners?: OwnerOption[];
  /** Selected owner id, or "" for everyone. */
  owner: string;
  /** The chosen status tab, or "" for all: kept while the filters change. */
  status: string;
  batch: string;
}) {
  const router = useRouter();

  const facets: FilterFacet[] = [
    ...(owners
      ? [
          {
            name: "owner",
            label: "Owner",
            anyLabel: "Everyone",
            options: owners.map((o) => ({ value: o.id, label: o.label, avatar: o.name })),
          },
        ]
      : []),
    {
      name: "test",
      label: "Test documents",
      anyLabel: "Hidden",
      options: [{ value: "1", label: "Shown" }],
    },
  ];

  return (
    <FilterMenu
      facets={facets}
      // Uncontrolled, following the URL as it changes: a second chip pressed
      // before the first navigation lands still builds on the first.
      defaultValue={{ owner, test: includeTest ? "1" : "" }}
      onValueChange={(next) =>
        router.push(listHref(kind, { test: next.test === "1", owner: next.owner, batch, status }), { scroll: false })
      }
    />
  );
}
