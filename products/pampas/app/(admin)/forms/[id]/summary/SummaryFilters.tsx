"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { FilterMenu, Segmented } from "@/packages/brand/react/Filter";
import type { ResponseFilter } from "@/lib/responses/filter";

interface RecipientOption {
  id: string;
  label: string;
}

/**
 * The Summary page's response filters: status as a segmented control with
 * its counts (all, or the suspected spam; deleted responses are not
 * summarised, the Responses list keeps them), verification and
 * recipient as facets of one Filter menu. §9 vocabulary: "email-verified", never
 * "identity-verified". Every change rides the page's searchParams.
 */
export function SummaryFilters({
  value,
  recipients,
  counts,
}: {
  value: ResponseFilter;
  recipients: RecipientOption[];
  counts: { all: number; spam: number };
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const replaceParams = (next: Record<string, string>) => {
    const qs = new URLSearchParams(searchParams);
    for (const [name, nextValue] of Object.entries(next)) {
      if (nextValue && !(name === "filter" && nextValue === "all")) qs.set(name, nextValue);
      else qs.delete(name);
    }
    const query = qs.toString();
    router.replace(query ? `${pathname}?${query}` : pathname);
  };

  // Bare controls: the page sets them in its ToolbarBand.
  return (
    <>
      <Segmented
        label="Status"
        size="sm"
        value={value.filter}
        onValueChange={(next) => replaceParams({ filter: next })}
        options={[
          { value: "all", label: "All", hint: counts.all },
          { value: "spam", label: "Suspected spam", hint: counts.spam },
        ]}
      />
      <FilterMenu
        size="sm"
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
          ...(recipients.length > 0
            ? [
                {
                  name: "recipient",
                  label: "Recipient",
                  anyLabel: "All",
                  options: recipients.map((recipient) => ({ value: recipient.id, label: recipient.label, avatar: true })),
                },
              ]
            : []),
        ]}
        defaultValue={{ verified: value.verified ?? "", recipient: value.recipientId ?? "" }}
        // `next` holds only the facets drawn, so an absent recipient facet
        // leaves `recipient` alone.
        onValueChange={replaceParams}
      />
    </>
  );
}
