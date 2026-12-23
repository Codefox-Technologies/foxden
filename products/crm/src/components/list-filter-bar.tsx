import type { ReactNode } from "react";
import { FilterForm } from "@/components/filter-form";
import { SearchInput } from "@/components/search-input";
import { useTranslations } from "next-intl";
import { buttonClass } from "@brand/react/controls";
import { ToolbarBand } from "@brand/react/ToolbarBand";

/**
 * The bar always carries `sort`/`dir`/`view` (see `FilterForm`), or a filter submit would hand you back
 * the table view and lose the sort.
 */
export function ListFilterBar({
  search,
  submitLabel,
  className = "mb-4",
  children,
  trailing,
  summary,
  carry = [],
}: {
  search?: { label: string; value?: string };
  /** Omit the submit button on a bar whose every field submits itself. Enter in the search box submits either way. */
  /** Pass `common.apply`, not "Filter": the FilterMenu beside it is already a button called Filter. */
  submitLabel?: string;
  className?: string;
  children?: ReactNode;
  /** Inside the form but outside the controls, so it never submits. */
  trailing?: ReactNode;
  summary?: ReactNode;
  /**
   * Extra query params to preserve. `sort`, `dir`, `view` and `calc` are always carried; a second filter bar
   * on the same page names the first bar's params here, so submitting one does not clear the other.
   */
  carry?: readonly string[];
}) {
  const t = useTranslations("common");
  return (
    <FilterForm
      carry={["sort", "dir", "view", "calc", ...carry]}
      className={className}
    >
      <ToolbarBand label={t("listToolbar")}>
        {search ? <SearchInput label={search.label} value={search.value} /> : null}
        {children}
        {submitLabel ? (
          <button type="submit" className={buttonClass({ variant: "primary" })}>
            {submitLabel}
          </button>
        ) : null}
        {trailing ? <div className="ms-auto flex flex-wrap items-center justify-end gap-2 max-sm:contents">{trailing}</div> : null}
      </ToolbarBand>
      {summary ? (
        <p className="mt-2 text-xs text-muted-foreground tabular-nums">{summary}</p>
      ) : null}
    </FilterForm>
  );
}
