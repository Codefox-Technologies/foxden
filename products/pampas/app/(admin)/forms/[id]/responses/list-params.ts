import { enumParam, hrefWith, textParam } from "@codefox/shared/list/params.ts";
import type { ResponseListNarrow } from "@/lib/responses/admin";
import type { ResponseFilter } from "@/lib/responses/filter";

export type ListSearchParams = Partial<Record<"filter" | "verified" | "recipient" | "q" | "from" | "to" | "page", string>>;

const day = (raw: unknown) => {
  const value = textParam(raw);
  return value && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) ? value : undefined;
};

/**
 * The responses list's URL state, read once for the list and once for a
 * response's own page, so Previous/Next walk the same rows in the same order.
 */
export function readListParams(sp: ListSearchParams): { filter: ResponseFilter; narrow: ResponseListNarrow; page: number } {
  const page = Number(textParam(sp.page));
  // A range typed back to front means the same days: read it the right way round rather than match nothing.
  let [from, to] = [day(sp.from), day(sp.to)];
  if (from && to && from > to) [from, to] = [to, from];
  return {
    filter: {
      filter: enumParam(sp.filter, ["spam", "deleted"] as const, "all" as const),
      verified: enumParam(sp.verified, ["yes", "no"] as const),
      recipientId: textParam(sp.recipient),
    },
    narrow: { q: textParam(sp.q)?.trim() || undefined, from, to },
    page: Number.isInteger(page) && page > 1 ? page : 1,
  };
}

/** `path` carrying the list's filters (not its page), so a response opened from the list knows where it sits. */
export function withListParams(path: string, { filter, narrow }: { filter: ResponseFilter; narrow: ResponseListNarrow }, page?: number): string {
  return hrefWith(path, {
    filter: filter.filter === "all" ? undefined : filter.filter,
    verified: filter.verified,
    recipient: filter.recipientId,
    q: narrow.q,
    from: narrow.from,
    to: narrow.to,
    page: page && page > 1 ? page : undefined,
  });
}

/**
 * The submitted-between pair after one end of it changes, written back as a pair: a To
 * earlier than From (or the reverse) swaps the two, the way readListParams reads them,
 * instead of leaving the other end to whatever the URL held. "" clears that end.
 */
/**
 * Whether a date input's value is settled enough to filter by. A keyboard user typing a year passes through
 * 0002, 0020, 0202 before 2026; filtering (and swapping the range) on those would wreck it. Empty clears.
 */
export function isSettledDay(value: string): boolean {
  return value === "" || (/^\d{4}-\d{2}-\d{2}$/.test(value) && Number(value.slice(0, 4)) >= 1000);
}

export function nextDayRange(narrow: Pick<ResponseListNarrow, "from" | "to">, end: "from" | "to", value: string): { from: string; to: string } {
  let { from = "", to = "" } = narrow;
  if (end === "from") from = value; else to = value;
  if (from && to && from > to) [from, to] = [to, from];
  return { from, to };
}
