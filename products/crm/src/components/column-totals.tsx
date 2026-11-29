"use client";

import { createContext, useContext, type ComponentProps, type ReactNode } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Check } from "lucide-react";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@brand/react/Popover";
import { formatCentimes } from "@/common/money";
import { cx, formatDate } from "@/components/ui";
import { CALC_LABELS, CALC_PARAM, calcsFor, parseCalcParam, serializeCalcs, type Calc, type TotalKind, type TotalResult } from "@/modules/totals/calc";

/**
 * The row of totals under a list (Corwin, Twenty's "Calculate"): each
 * cell a small menu of what to work out for its column, the answer under it.
 * The choice is the address's `calc`, so a saved view keeps it; the page
 * works the numbers out on the server over the whole filtered list and hands
 * them over here, Opportunities over the rows it already holds.
 */

type Totals = {
  /** Every column the list can total, with its kind. */
  kinds: Record<string, TotalKind>;
  results: readonly TotalResult[];
  /** Change the address without a server round trip: the table works its own totals out (Opportunities). */
  shallow?: boolean;
};

const TotalsContext = createContext<Totals | null>(null);

export function TotalsProvider({ value, children }: { value: Totals; children: ReactNode }) {
  return <TotalsContext.Provider value={value}>{children}</TotalsContext.Provider>;
}

/** An answer as the footer prints it: counts and sums grouped in thousands, dates DD/MM/YYYY, money one line per currency. */
export function totalText(result: TotalResult): string[] {
  if (result.currencies) return result.currencies.length ? result.currencies.map((c) => formatCentimes(c.value, c.currency)) : ["—"];
  const v = result.value;
  if (v === null) return ["—"];
  if (result.calc === "percentEmpty") return [`${v}%`];
  if (result.calc === "earliest" || result.calc === "latest") return [formatDate(v)];
  return [Number(v).toLocaleString("en-GB", { maximumFractionDigits: 2 })];
}

/**
 * One footer cell, under a heading that holds `columns` (Leads pairs Company
 * with Region). Each column with a calculation says it and its answer; with
 * none, "Calculate" shows on hover, as Twenty does.
 */
export function TotalsCell({ columns, className, ...td }: { columns: readonly { key: string; label: string }[] } & ComponentProps<"td">) {
  const ctx = useContext(TotalsContext);
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  if (!ctx) return <td className={className} {...td} />;
  const cols = columns.filter((c) => ctx.kinds[c.key]);
  if (!cols.length) return <td className={className} {...td} />;
  const chosen = parseCalcParam(params.get(CALC_PARAM));
  const choose = (key: string, calc: Calc | null) => {
    const next = { ...chosen };
    if (calc) next[key] = calc;
    else delete next[key];
    const query = new URLSearchParams(params.toString());
    const text = serializeCalcs(next);
    if (text) query.set(CALC_PARAM, text);
    else query.delete(CALC_PARAM);
    const href = query.toString() ? `${pathname}?${query}` : pathname;
    if (ctx.shallow) window.history.replaceState(null, "", href);
    else router.replace(href, { scroll: false });
  };
  const answers = cols.flatMap((c) => {
    const result = ctx.results.find((r) => r.column === c.key && r.calc === chosen[c.key]);
    return result ? [{ col: c, result }] : [];
  });

  return (
    <td className={cx("fx-total-cell", className)} {...td}>
      <Menu>
        <MenuTrigger className="fx-total" aria-label={`Calculate ${cols.map((c) => c.label).join(" and ")}`} data-chosen={answers.length ? "" : undefined}>
          {answers.length ? (
            answers.map(({ col, result }) => {
              // Money is one line per currency under its label, each whole in a narrow column (Corwin).
              const stacked = Boolean(result.currencies);
              return (
                <span key={col.key} className="block truncate">
                  <span className={cx("text-muted-foreground", stacked && "block")}>{cols.length > 1 ? `${col.label} ` : ""}{CALC_LABELS[result.calc]}</span>{" "}
                  {totalText(result).map((line, i) => (
                    <span key={i} title={line} className={cx("font-medium text-foreground tabular-nums", (i > 0 || stacked) && "block truncate")}>{line}</span>
                  ))}
                </span>
              );
            })
          ) : (
            <span className="fx-total-hint">Calculate</span>
          )}
        </MenuTrigger>
        <MenuContent align="start" className="min-w-44">
          {cols.map((c) => (
            <div key={c.key} role="group" aria-label={c.label}>
              {cols.length > 1 ? <p className="px-3 pt-2 pb-1 text-xs font-medium text-muted-foreground">{c.label}</p> : null}
              <MenuItem onSelect={() => choose(c.key, null)}>
                <Tick on={!chosen[c.key]} />
                None
              </MenuItem>
              {calcsFor(ctx.kinds[c.key]!).map((calc) => (
                <MenuItem key={calc} onSelect={() => choose(c.key, calc)}>
                  <Tick on={chosen[c.key] === calc} />
                  {CALC_LABELS[calc]}
                  {ctx.kinds[c.key] === "money" && MONEY_CALCS.includes(calc) ? (
                    <span className="ml-auto text-xs text-muted-foreground">per currency</span>
                  ) : null}
                </MenuItem>
              ))}
            </div>
          ))}
        </MenuContent>
      </Menu>
    </td>
  );
}

const MONEY_CALCS: readonly Calc[] = ["sum", "average", "min", "max"];

function Tick({ on }: { on: boolean }) {
  return <Check size={15} aria-hidden className={on ? "" : "invisible"} />;
}
