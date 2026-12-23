import { EmptyState } from "@/packages/brand/react/feedback";
import { Loading, Skeleton } from "@/packages/brand/react/Skeleton";

/** Sits over the engine's host, which keeps its size. */
const BARS: Array<[number, number]> = [[4, 22], [14, 18], [26, 30], [8, 16], [38, 24], [52, 20], [30, 34], [60, 18]];

export function EngineWait({ kind }: { kind: "timeline" | "calendar" }) {
  return (
    <div className="sx-engine-wait" data-kind={kind}>
      <Loading label={kind === "timeline" ? "Loading the timeline" : "Loading the calendar"}>
        {kind === "timeline" ? (
          <div className="sx-engine-wait-rows">
            {BARS.map(([at, len], i) => (
              <div key={i} className="sx-engine-wait-row">
                <Skeleton width={i % 3 === 0 ? "60%" : "85%"} height={12} />
                <span className="sx-engine-wait-track"><Skeleton height={20} width={`${len}%`} style={{ marginLeft: `${at}%` }} /></span>
              </div>
            ))}
          </div>
        ) : (
          <div className="sx-engine-wait-grid">
            {Array.from({ length: 35 }, (_, i) => (
              <span key={i} className="sx-engine-wait-day">
                <Skeleton width={18} height={10} />
                {i % 4 === 1 && <Skeleton height={20} />}
              </span>
            ))}
          </div>
        )}
      </Loading>
    </div>
  );
}

/** What stands in the same place when the engine couldn't be loaded: a dropped connection left the skeleton up for good. */
export function EngineFailed({ what, onRetry }: { what: string; onRetry: () => void }) {
  return (
    <div className="sx-engine-wait sx-engine-failed">
      <EmptyState bare moment="error" title={`The ${what} didn't load`} hint="Check your connection, then try again."
        action={<button type="button" className="fx-btn fx-btn-sm" onClick={onRetry}>Try again</button>} />
    </div>
  );
}
