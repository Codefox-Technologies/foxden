import { Children, cloneElement, isValidElement, type ComponentProps, type CSSProperties, type ReactElement, type ReactNode } from "react";
import { ColumnHead } from "./list-options";

/**
 * The columns a person chose on a list (Corwin, modules/settings/column-choice.ts),
 * applied to a table that keeps its JSX as it was: each cell names its
 * column(s) in `data-col` ("company,location" where one cell holds two), and
 * the row puts them in the person's order. Not a client component, so a
 * server page's rows and a client table's rows go through the same one.
 */

const colsOf = (cell: ReactNode): string[] | null => {
  const named = isValidElement<{ "data-col"?: string }>(cell) ? cell.props["data-col"] : undefined;
  return typeof named === "string" ? named.split(",") : null;
};

/**
 * `children` in `order`. A cell goes where the first column it names is; one
 * whose columns are not in `order` keeps its place after the named ones;
 * cells naming no column (the checkbox, the name) never move.
 */
export function arrangeCells(children: ReactNode, order: readonly string[]): ReactNode[] {
  const cells = Children.toArray(children);
  const rank = (cols: string[]) => Math.min(...cols.map((c) => (order.includes(c) ? order.indexOf(c) : order.length)));
  const slots = cells.flatMap((cell, i) => (colsOf(cell) ? [i] : []));
  const sorted = slots.map((i) => cells[i]!).sort((a, b) => rank(colsOf(a)!) - rank(colsOf(b)!));
  const out = [...cells];
  slots.forEach((slot, n) => {
    out[slot] = sorted[n]!;
  });
  return out;
}

/**
 * A table row in the person's column order. In the head (`head`), each
 * heading naming a column also gets its ⋯ menu, its drag and its resizing
 * edge (Corwin), which act on the `ColumnsProvider` around the table,
 * and the width the person dragged it to (`widths`, by its first column), set
 * here so the page is drawn at that width from the server. `end` is a last
 * cell: the admin's "+".
 */
export function OrderedRow({
  order,
  head = false,
  widths = {},
  end,
  children,
  ...row
}: ComponentProps<"tr"> & { order: readonly string[]; head?: boolean; widths?: Readonly<Record<string, number>>; end?: ReactNode }) {
  const cells = arrangeCells(children, order).map((cell) => {
    const cols = head ? colsOf(cell) : null;
    if (!cols) return cell;
    const width = widths[cols[0]!];
    return cloneElement(cell as ReactElement<{ menu?: ReactNode; style?: CSSProperties }>, {
      menu: <ColumnHead keys={cols} />,
      ...(width ? { style: { width } } : {}),
    });
  });
  return (
    <tr {...row}>
      {cells}
      {end}
    </tr>
  );
}
