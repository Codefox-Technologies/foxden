import type { ReactNode } from "react";
import { FilterForm } from "@/components/filter-form";
import { SearchInput } from "@/components/search-input";
import { useTranslations } from "next-intl";
import { buttonClass } from "@brand/react/controls";
import { ToolbarBand } from "@brand/react/ToolbarBand";

/**
 * The filter bar above every bucket list — search box, filter pills, and a
 * Filter button where a field does not submit itself — drawn once. Leads,
 * Partners, Partnership Leads, Companies, Tasks and Acquisition each spelled
 * it out in full, down to the same 90-character class string on every select,
 * and the copies were already disagreeing on margin and on whether the sort
 * survived a submit.
 *
 * The bar always carries `sort`/`dir`/`view` (see `FilterForm`); a list without
 * sortable headings simply has neither of the first two in its URL. `view` is
 * there because filtering from the cards view used to hand you back the table:
 * the bar rebuilt the query from its own fields, and the view is not one of
 * them.
 *
 * It wears no card. A bordered, padded box around three controls is a
 * container doing a job that proximity already does — and it put a second
 * full-width border directly above the table's own, so the list read as two
 * stacked objects rather than one thing and the handle that filters it. The
 * frame cost 26px of height to say something the gap says for free; the gap
 * is now the tighter of the two intervals on the page, which is what makes
 * the bar read as belonging to the table under it rather than to the page
 * heading above it.
 *
 * The controls row is the den library's toolbar band (canon 7.4): on the
 * product's panel under den canon v9, the whisper of the species every den
 * list screen wears above its table. Not a card: it is the table's own
 * handle, and the band says so with a ground rather than a frame.
 */
export function ListFilterBar({
  search,
  submitLabel,
  // 16px to the list: the gap between the bar and what it filters is the
  // tighter interval on the page, and it is one step of the 4px rhythm.
  className = "mb-4",
  children,
  trailing,
  summary,
  carry = [],
}: {
  /** The free-text box, submitted as `q`. Omitted on lists with no search. */
  search?: { label: string; value?: string };
  /**
   * The explicit submit button. Omit it on a bar whose every field submits
   * itself — the search box as you type, each filter pill on a choice —
   * where a Filter button is a control that does nothing. A bar with a
   * checkbox or a date input still needs one. Enter in the search box
   * submits either way: with no button it is the form's only text field,
   * which is what implicit submission asks for.
   */
  /**
   * The submit button's word, for a bar whose search box or checkboxes need
   * applying. Pass `common.apply`, not "Filter": the FilterMenu beside it is
   * already a button called Filter, and two buttons with one word doing two
   * different things is the first thing a new user clicks wrong.
   */
  submitLabel?: string;
  className?: string;
  children?: ReactNode;
  /**
   * Pushed to the far end of the bar — the view switch, an export link. It sits
   * inside the form but outside the controls, so it never submits and never
   * competes with the Filter button for the eye.
   */
  trailing?: ReactNode;
  /** What the filters matched — "23 of 312". Rendered under the controls. */
  summary?: ReactNode;
  /**
   * Extra query params to preserve that are not fields of this bar. `sort`,
   * `dir`, `view` and `calc` (the totals under a table, Corwin) are always carried; a second filter bar on the same page
   * (the runs bar under the campaigns bar) names the first bar's params here so
   * submitting one does not clear the other.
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
        {/* Wraps at phone width, so a list's Options and its view switch both stay on screen (Corwin); on a phone they join the filter row instead of each taking a line of their own. */}
        {trailing ? <div className="ms-auto flex flex-wrap items-center justify-end gap-2 max-sm:contents">{trailing}</div> : null}
      </ToolbarBand>
      {summary ? (
        <p className="mt-2 text-xs text-muted-foreground tabular-nums">{summary}</p>
      ) : null}
    </FilterForm>
  );
}
