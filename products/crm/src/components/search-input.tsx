"use client";

import { useEffect, useRef, useState } from "react";
import { useDebounced } from "@brand/react/use-debounced";
import { SearchInput as Box } from "@brand/react/inputs";
import { submitTyped } from "@/components/filter-form";

/**
 * Submits the form itself (`requestSubmit()`, through `submitTyped`) once the box has held still for
 * 180ms, rather than building its own URL, which would drop the bar's other fields and `carry`.
 * `data-fx-search` is what the suite's `/` shortcut focuses.
 */
export function SearchInput({ label, value }: { label: string; value?: string }) {
  const initial = value ?? "";
  const [query, setQuery] = useState(initial);
  const settled = useDebounced(query, 180);
  const ref = useRef<HTMLInputElement>(null);
  // What the URL currently holds: without this check every re-render of the list, and the mount itself,
  // would submit the bar again.
  const submitted = useRef(initial);

  useEffect(() => {
    if (settled !== query || settled === submitted.current) return;
    submitted.current = settled;
    const form = ref.current?.form;
    if (form) submitTyped(form);
  }, [settled, query]);

  // The server answered with a different `q`: a Back, or the Filter button.
  useEffect(() => {
    if (initial === submitted.current) return;
    submitted.current = initial;
    setQuery(initial);
  }, [initial]);

  return (
    <Box
      ref={ref}
      name="q"
      aria-label={label}
      value={query}
      onValueChange={setQuery}
      placeholder={label}
      className="min-w-0 flex-1 max-sm:basis-full sm:min-w-[15rem]"
    />
  );
}
