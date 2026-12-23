import { LocalZone } from "@/packages/brand/react/LocalTime";

/**
 * Rows that each hold a time draw `<LocalTime zone={false} />`, with this once under them. `tz` when the
 * times are given a zone; `inline` says it in the times' own column head instead.
 */
export function TimesIn({ tz, inline = false }: { tz?: string; inline?: boolean }) {
  if (inline) {
    return (
      <span className="growth-times-in">
        , <LocalZone tz={tz} />
      </span>
    );
  }
  return (
    <p className="growth-muted">
      Times are in <LocalZone tz={tz} />.
    </p>
  );
}
