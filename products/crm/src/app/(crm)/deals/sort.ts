import type { SerializedDeal } from "./deal-row";

export const SORT_KEYS = ["company", "stage", "value", "expectedClose", "owner", "lastActivity", "createdAt", "updatedAt"] as const;
/** A built-in column, or one of the opportunity's own fields as `cf.<key>`. */
export type SortKey = (typeof SORT_KEYS)[number] | `cf.${string}`;
type DealSort = { key: SortKey; dir: "asc" | "desc" } | null;

/**
 * The table's sort as the address says it (`sort`, `dir`), so a saved view
 * keeps it (Corwin). Anything else, a key since removed included, is the
 * default: the stage order. A missing or odd `dir` ascends, as a first click does.
 */
export function dealSortParam(sort: string | null | undefined, dir: string | null | undefined): DealSort {
  if (!(SORT_KEYS as readonly string[]).includes(sort ?? "") && !/^cf\.[a-z][a-z0-9_]{0,39}$/.test(sort ?? "")) return null;
  return { key: sort as SortKey, dir: dir === "desc" ? "desc" : "asc" };
}

/**
 * Table sorting happens in the browser, not a server round trip like
 * SortableTh: the board already holds the whole (capped) result set
 * client-side. The sort itself lives in the address (`dealSortParam`). Its own
 * module so the comparator is testable without loading the board's server actions.
 */
export function sortDeals(
  deals: SerializedDeal[],
  sort: DealSort,
): SerializedDeal[] {
  const rows = [...deals];
  if (!sort) return rows.sort((a, b) => a.stagePosition - b.stagePosition);
  const flip = sort.dir === "asc" ? 1 : -1;
  if (sort.key.startsWith("cf.")) {
    const key = sort.key;
    return rows.sort((a, b) => {
      const [x, y] = [a.sorts?.[key] ?? null, b.sorts?.[key] ?? null];
      // A record holding nothing sinks in both directions.
      if ((x === null) !== (y === null)) return x === null ? 1 : -1;
      if (x === null || y === null) return 0;
      // Money blocks its currencies together and ranks within each, as the value column does.
      if (Array.isArray(x) && Array.isArray(y)) return x[0].localeCompare(y[0]) || flip * (x[1] - y[1]);
      if (typeof x === "number" && typeof y === "number") return flip * (x - y);
      return flip * String(x).localeCompare(String(y), "en", { sensitivity: "base" });
    });
  }
  if (sort.key === "company" || sort.key === "owner" || sort.key === "stage") {
    const text = (d: SerializedDeal) =>
      sort.key === "company" ? (d.companyName ?? d.title) : sort.key === "owner" ? d.ownerName : null;
    return rows.sort((a, b) => {
      if (sort.key === "stage") return flip * (a.stagePosition - b.stagePosition);
      const [x, y] = [text(a), text(b)];
      // Nobody's deals sink in both directions, like an unset value below.
      if (!x !== !y) return x ? -1 : 1;
      return flip * (x ?? "").localeCompare(y ?? "", "en", { sensitivity: "base" });
    });
  }
  const val = (d: SerializedDeal) =>
    sort.key === "value"
      ? Number(d.valueCentimes ?? 0)
      : Date.parse(
          (sort.key === "expectedClose"
            ? d.expectedClose
            : sort.key === "createdAt"
              ? d.createdAt
              : sort.key === "updatedAt"
                ? d.updatedAt
                : d.lastActivityAt) ?? "",
        ) || 0;
  return rows.sort((a, b) => {
    // Sorting by value ranks WITHIN a currency and blocks the currencies
    // together, the same rule the board's own per-currency totals follow. AED
    // and USD are ~3.67x apart and there is no rate here to convert with, so
    // comparing raw centimes would rank a 100,000 AED deal above a 30,000 USD
    // one that is worth four times more.
    if (sort.key === "value" && a.currency !== b.currency) {
      return a.currency.localeCompare(b.currency);
    }
    const [x, y] = [val(a), val(b)];
    // Unset values sink to the bottom in both directions — a deal with no close
    // date is not "soonest", and one with no value is not "smallest".
    if (!x !== !y) return x ? -1 : 1;
    return flip * (x - y);
  });
}
