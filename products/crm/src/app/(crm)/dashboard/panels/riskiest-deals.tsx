import type { ReactNode } from "react";
import Link from "next/link";
import { ShieldAlert } from "lucide-react";
import { formatCentimes } from "@/common/money";
import type { RiskyDeal } from "@/modules/reporting/service";
import { Badge, Table, Td, Th, cx, formatDate, type BadgeTone } from "@/components/ui";
import { EmptyState } from "@brand/react/feedback";
import { Aside, Panel } from "../viz";

const DAY_MS = 86_400_000;

// Snap a Claude close-probability to a 5-point band for display, so run-to-run
// sampling wobble (an LLM signal, not a measurement) doesn't read as "movement".
const bandPct = (p: number): number => Math.round(p / 5) * 5;

const RISK_TONE: Record<string, BadgeTone> = { high: "serious", medium: "warning", low: "good" };
const riskTone = (risk: string): BadgeTone => RISK_TONE[risk] ?? "neutral";

/**
 * How far Claude moved the close date, in days. Both dates already ride along
 * on the risk row, so the slip sits beside the deal it describes instead of
 * costing a second query and a second panel.
 */
const slipDays = (d: RiskyDeal): number | null =>
  d.expectedClose && d.predictedClose
    ? Math.round((Date.parse(d.predictedClose) - Date.parse(d.expectedClose)) / DAY_MS)
    : null;

/** The open deals the AI rates riskiest, with why. An AI panel: the page draws it only while AI is on. */
export function RiskiestDealsPanel({ risky, className, clock }: { risky: RiskyDeal[]; className?: string; clock?: ReactNode }) {
  return (
    <Panel
      icon={ShieldAlert}
      title="Highest-risk open deals"
      className={className}
      aside={
        <Aside>
          {clock}
          {risky.length > 0 ? <span>the {risky.length} riskiest scored deals</span> : null}
        </Aside>
      }
    >
      {risky.length === 0 ? (
        <EmptyState
          bare
          title="No AI predictions yet"
          hint="They generate as deals are created and updated."
        />
      ) : (
        <Table className="fx-table-stack">
          <thead>
            <tr>
              <Th>Risk</Th>
              <Th>Deal</Th>
              <Th className="text-right">Value</Th>
              <Th className="text-right">AI</Th>
              {/* The slip used to be a second panel under a second query,
                  against dates this row was already carrying. */}
              <Th className="text-right">Close slip</Th>
              <Th>Why, and what to do</Th>
            </tr>
          </thead>
          <tbody>
            {risky.map((d) => {
              const slip = slipDays(d);
              return (
                <tr key={d.dealId}>
                  <Td className="fx-cell-end">
                    <Badge tone={riskTone(d.riskLevel)} className="capitalize">
                      {d.riskLevel}
                    </Badge>
                  </Td>
                  <Td className="fx-cell-primary min-w-40 font-medium">
                    <Link href={`/deals/${d.dealId}`} className="row-link hover:underline">
                      {d.title}
                    </Link>
                  </Td>
                  <Td className="text-right whitespace-nowrap tabular-nums" data-label="Value">
                    {d.valueCentimes ? formatCentimes(d.valueCentimes, d.currency) : "—"}
                  </Td>
                  <Td className="text-right tabular-nums" data-label="AI">{bandPct(d.closeProbability)}%</Td>
                  <Td className="text-right" data-label="Close slip">
                    <span
                      className={cx(
                        "tabular-nums font-medium",
                        slip === null || slip === 0
                          ? "text-muted-foreground"
                          : slip > 0
                            ? "text-danger-700"
                            : "text-success-700",
                      )}
                      title={
                        slip === null
                          ? undefined
                          : `Rep expects ${formatDate(d.expectedClose)}, AI predicts ${formatDate(d.predictedClose)}`
                      }
                    >
                      {slip === null ? "—" : slip > 0 ? `+${slip}d` : `${slip}d`}
                    </span>
                  </Td>
                  <Td className="text-xs">
                    {d.topRiskFactors.length > 0 ? (
                      // Every factor, not just the first: the array had
                      // three in it and the table showed one.
                      <span className="flex flex-wrap gap-1">
                        {d.topRiskFactors.map((factor) => (
                          <Badge key={factor} tone="neutral">
                            {factor}
                          </Badge>
                        ))}
                      </span>
                    ) : null}
                    {d.recommendedAction ? (
                      <span className="mt-1 block text-foreground/70">→ {d.recommendedAction}</span>
                    ) : null}
                    {d.topRiskFactors.length === 0 && !d.recommendedAction ? (
                      <span className="text-muted-foreground">—</span>
                    ) : null}
                  </Td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      )}
    </Panel>
  );
}
