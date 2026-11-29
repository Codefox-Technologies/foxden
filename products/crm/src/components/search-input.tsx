"use client";

import { useEffect, useRef, useState } from "react";
import { useDebounced } from "@brand/react/use-debounced";
import { SearchInput as Box } from "@brand/react/inputs";
import { submitTyped } from "@/components/filter-form";

/**
 * The free-text box in every list's filter bar, fetching as you type.
 *
 * It used to be a plain `<input name="q">` that did nothing until you found
 * the Filter button — so the list sat there contradicting what you had typed,
 * and the only feedback for a search was a button press somewhere to the
 * right. Typing now submits the bar itself once the box has held still for
 * 180ms (the house settle, `packages/brand/react/use-debounced.ts`).
 *
 * It submits the **form**, via `requestSubmit()`, rather than pushing a URL of
 * its own: the bar's selects, its `carry`ed `sort`/`dir` and its no-JavaScript
 * path are all `FilterForm`'s, and a box that built its own href would quietly
 * drop whichever of them it forgot. It submits through `submitTyped`, so
 * `FilterForm` replaces history rather than pushing, and a search does not
 * leave one history entry per keystroke behind it.
 *
 * `data-fx-search` is what the suite's `/` shortcut focuses
 * (`packages/brand/react/CommandPalette.tsx`); Fennec's lists were the one
 * place in the suite with a search box the key could not find.
 *
 * The box is the den library's (`SearchInput` in react/inputs.tsx): its icon,
 * its clear button and its `/` mark. What stays here is when it submits.
 */
export function SearchInput({ label, value }: { label: string; value?: string }) {
  const initial = value ?? "";
  const [query, setQuery] = useState(initial);
  const settled = useDebounced(query, 180);
  const ref = useRef<HTMLInputElement>(null);
  // What the URL currently holds. A submit is worth making only when the
  // settled text differs from it — otherwise every re-render of the list (and
  // the mount itself) would submit the bar again.
  const submitted = useRef(initial);

  useEffect(() => {
    if (settled !== query || settled === submitted.current) return;
    submitted.current = settled;
    const form = ref.current?.form;
    if (form) submitTyped(form);
  }, [settled, query]);

  // The server answered with a different `q` — a Back, or the Filter button.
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
      // A floor rather than an ellipsis: squeezed to ~211px at 768 the
      // placeholder read "Search name, email, compan", cut mid-word. Below it
      // the bar wraps, which is the behaviour that was wanted anyway.
      className="min-w-0 flex-1 max-sm:basis-full sm:min-w-[15rem]"
    />
  );
}
