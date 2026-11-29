"use client";

import { useRouter } from "next/navigation";
import { VISIBILITY_COPY, VISIBILITY_FIELD, VISIBILITY_ORDER } from "@codefox/shared/access";
import { FilterMenu, type FilterFacet } from "@/packages/brand/react/Filter";
import { STATUS_FILTER } from "@/components/dashboard/status";
import { listHref, type Kind } from "./list-href";

export interface OwnerOption {
  id: string;
  label: string;
  /** The person's display name (or email), which picks their face. */
  name: string;
}

/**
 * The documents list's filters, behind the suite's one Filter button: every
 * facet laid out as chips in one panel, and whatever narrows the list shown
 * beside the button as a token with its own ×.
 *
 * Owner is admin-only. An admin's list is every member's paper at once, which
 * answers "what is outstanding across the org" and nothing narrower — so the
 * menu carries the second question too: whose. Everyone gets the sharing
 * level: a member's own documents span all three rungs, and "which of mine are
 * private?" is a question they are more likely to ask than an admin is.
 *
 * The level labels come from `VISIBILITY_COPY`, not from this file: the words
 * here are the words in Arctic's meeting picker and in the Sharing settings
 * panel, because they are literally the same strings.
 *
 * Every choice lands in the URL (`listHref`, shared with the page), so a link
 * carries the exact view somebody means.
 */
export default function DocumentFilters({
  kind,
  includeTest,
  owners,
  owner,
  level,
  status,
  batch,
}: {
  kind: Kind;
  includeTest: boolean;
  /** The org's people, for an admin; omitted for a member, and so is the facet. */
  owners?: OwnerOption[];
  /** Selected owner id, or "" for everyone. */
  owner: string;
  /** Selected level, or "" for any. */
  level: string;
  /** Selected status, or "" for any; the figures band above sets the same value. */
  status: string;
  /** The bulk batch the list is narrowed to, kept while the other filters change. */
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
      name: "level",
      label: VISIBILITY_FIELD.columnLabel,
      anyLabel: VISIBILITY_FIELD.anyLevel,
      options: VISIBILITY_ORDER.map((l) => ({ value: l, label: VISIBILITY_COPY[l].label })),
    },
    // Status, the same filter the figures band presses (canon 7.1: one
    // filter, two ways in). Documents only: a template has no lifecycle.
    ...(kind === "document"
      ? [{ name: "status", label: "Status", anyLabel: "Any status", options: STATUS_FILTER.map((o) => ({ ...o })) }]
      : []),
    // Spec §8: test documents are out of the list unless asked for. The
    // switch used to be a pill of its own beside this button, in a second
    // control vocabulary; as a facet it is one more chip in the same panel,
    // and a token beside the button while it is on.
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
      defaultValue={{ owner, level, status, test: includeTest ? "1" : "" }}
      onValueChange={(next) =>
        router.push(listHref(kind, next.test === "1", next.owner ?? "", next.level ?? "", batch, next.status ?? ""), {
          scroll: false,
        })
      }
    />
  );
}
