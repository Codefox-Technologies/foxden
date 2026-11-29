import { Target } from "lucide-react";
import { formatCentimes } from "@/common/money";
import type { TargetProgress } from "@/modules/reporting/service";
import { formatDate } from "@/components/ui";
import { lastDayOf } from "../targets";
import { Clock, Meter, OutLink, Panel } from "../viz";
import { pctLabel } from "./format";

/** The team's target for the period: how far along it is, per currency it is set in. */
export function TeamTargetPanel({ targets }: { targets: TargetProgress }) {
  return (
    <Panel
      icon={Target}
      title="Team target"
      aside={
        // The date's spaces are break opportunities, as its hyphens were when
        // it printed in ISO.
        <Clock>
          {targets.period} to <span className="whitespace-nowrap">{formatDate(lastDayOf(targets.periodEnd))}</span>
        </Clock>
      }
    >
      {targets.team ? (
        // One per currency: each is measured only against deals billed in it.
        <div className="space-y-6">
          {targets.teamByCurrency.map((t) => {
            const met = (t.attainmentPct ?? 0) >= 100;
            return (
              <div key={t.currency} className="space-y-2">
                <p className={met ? "text-3xl font-semibold tracking-tight tabular-nums text-success-700" : "text-3xl font-semibold tracking-tight tabular-nums"}>
                  {pctLabel(t.attainmentPct)}
                </p>
                <Meter pct={t.attainmentPct} met={met} label={`${pctLabel(t.attainmentPct)}\n${t.currency} target`} />
                <p className="text-sm text-muted-foreground">
                  <strong className="font-semibold text-foreground tabular-nums">{formatCentimes(t.closedCentimes, t.currency)}</strong> of{" "}
                  {formatCentimes(t.targetCentimes, t.currency)}
                </p>
                <dl className="grid grid-cols-2 gap-2 border-t border-border pt-3 text-sm">
                  <div>
                    <dt className="text-xs text-muted-foreground">Remaining</dt>
                    <dd className="tabular-nums">{formatCentimes(t.remainingCentimes, t.currency)}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">Pipeline coverage</dt>
                    <dd className="tabular-nums">{pctLabel(t.pipelineCoveragePct)}</dd>
                  </div>
                </dl>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="space-y-2 text-sm text-muted-foreground">
          <p>No team target set for this period.</p>
          <OutLink href="/settings/targets">Set one</OutLink>
        </div>
      )}
    </Panel>
  );
}
