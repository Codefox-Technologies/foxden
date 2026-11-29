import type { ReactNode } from "react";
import { ColumnsProvider } from "@/components/list-options";
import { TotalsProvider } from "@/components/column-totals";
import type { ArrangedColumn, ColumnFilter } from "@/modules/settings/column-choice";
import type { ListName } from "@/modules/settings/columns";
import type { TotalKind, TotalResult } from "@/modules/totals/calc";

/**
 * Around a list's table, the two providers every Fennec list wraps it in: the
 * columns its header menus act on and, where the list totals, the row under it.
 * Without `totals` it is the columns alone (Partners, Partner leads).
 */
export function ListShell({
  list,
  columns,
  filters,
  admin,
  customize = `/settings/customize/${list}`,
  totals,
  children,
}: {
  list: ListName;
  columns: ArrangedColumn[];
  filters?: Readonly<Record<string, ColumnFilter>>;
  admin: boolean;
  customize?: string;
  totals?: { columns: readonly { key: string; kind: TotalKind }[]; results: readonly TotalResult[] };
  children: ReactNode;
}) {
  const table = totals ? (
    <TotalsProvider value={{ kinds: Object.fromEntries(totals.columns.map((c) => [c.key, c.kind])), results: totals.results }}>{children}</TotalsProvider>
  ) : (
    children
  );
  return <ColumnsProvider value={{ list, columns, filters, admin, customize }}>{table}</ColumnsProvider>;
}
