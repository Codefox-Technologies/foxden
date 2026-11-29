import { EmptyState } from "@brand/react/feedback";
import { formatMicroUsd } from "@/app/(console)/usage/format";
import type { UsageByDayRow } from "@/modules/llm/queries";

/**
 * Daily AI spend as a bar per day, a quiet day drawn as a gap: the estate's on `/usage`, one person's on
 * `/profile/usage`. Give it `fillDailySeries(...)`, never the raw rows, so the gaps are real days.
 */
export function SpendTrend({ series }: { series: UsageByDayRow[] }) {
  const peak = series.reduce((max, day) => Math.max(max, day.costMicroUsd), 0);
  const total = series.reduce((sum, day) => sum + day.costMicroUsd, 0);
  const first = series[0]?.day;
  const last = series.at(-1)?.day;

  if (peak === 0) {
    return <EmptyState bare>No priced spend in this window.</EmptyState>;
  }

  return (
    <div className="px-4 py-5">
      <div
        role="img"
        aria-label={`Daily spend from ${first} to ${last}: ${formatMicroUsd(total)} in total, peaking at ${formatMicroUsd(peak)} in one day.`}
        className="flex h-24 items-end gap-px border-b border-line-strong"
      >
        {series.map((day) => (
          <div
            key={day.day}
            title={`${day.day}, ${formatMicroUsd(day.costMicroUsd)}, ${day.calls.toLocaleString()} calls`}
            className="min-w-0 flex-1 rounded-t-xs bg-brand"
            style={{
              height: day.costMicroUsd > 0 ? `${Math.max(2, (day.costMicroUsd / peak) * 100)}%` : 0,
            }}
          />
        ))}
      </div>
      <div className="nums mt-2 flex justify-between text-xs text-faint-fg">
        <span>{first}</span>
        <span>peak {formatMicroUsd(peak)} in a day</span>
        <span>{last}</span>
      </div>
    </div>
  );
}
