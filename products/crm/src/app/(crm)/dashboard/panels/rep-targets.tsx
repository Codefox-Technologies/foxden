import Link from "next/link";
import { Users } from "lucide-react";
import { formatCentimes } from "@/common/money";
import type { TargetProgress } from "@/modules/reporting/service";
import { Pager, Table, Td, Th, cx, formatDate } from "@/components/ui";
import { EmptyState } from "@brand/react/feedback";
import { Person } from "@brand/react/Avatar";
import { personHue } from "@/common/person-hue";
import { byAttainment, lastDayOf } from "../targets";
import { Aside, Clock, Meter, Panel } from "../viz";
import { pctLabel } from "./format";

// Ten reps is a screenful; an instance with thirty of them used to render all
// thirty inside a card that says nothing about which page you are on.
const REP_PAGE_SIZE = 10;

/**
 * Every rep target for the period, furthest behind first, ten to a page.
 * `page` is the `?repPage=` the reader asked for; a page past the end shows the
 * last one.
 */
export function RepTargetsPanel({
  targets,
  page,
  pagerPath,
  className,
}: {
  targets: TargetProgress;
  page: number;
  /** The page the panel is drawn on, which Older and Newer stay on. */
  pagerPath: string;
  className?: string;
}) {
  const repRows = [...targets.reps].sort(byAttainment);
  const lastRepPage = Math.max(1, Math.ceil(repRows.length / REP_PAGE_SIZE));
  const repPage = Math.min(Math.max(1, page || 1), lastRepPage);
  const repSlice = repRows.slice((repPage - 1) * REP_PAGE_SIZE, repPage * REP_PAGE_SIZE);
  return (
    <Panel
      icon={Users}
      title="Representative targets"
      className={className}
      aside={
        <Aside>
          <Clock>
            {targets.period} to <span className="whitespace-nowrap">{formatDate(lastDayOf(targets.periodEnd))}</span>
          </Clock>
          <span>furthest behind first</span>
        </Aside>
      }
    >
      {/* No targets: the message on its own. It used to sit in a colSpan
          row under six empty headings, which on a phone was a table
          header over a clipped sentence. */}
      {repRows.length === 0 ? (
        <EmptyState
          bare
          title="No rep targets set for this period"
          hint="A rep with a target appears here with their attainment and coverage."
          action={
            <Link
              href="/settings/targets"
              className="text-sm font-medium text-accent-700 hover:text-accent-800"
            >
              Set rep targets
            </Link>
          }
        />
      ) : (
        <Table className="fx-table-stack">
          <thead>
            <tr>
              <Th>Rep</Th>
              <Th className="text-right">Target</Th>
              <Th className="text-right">Closed</Th>
              <Th className="text-right">Attainment</Th>
              <Th className="text-right fx-col-optional">Open</Th>
              <Th className="text-right fx-col-optional">Coverage</Th>
            </tr>
          </thead>
          <tbody>
            {repSlice.map((r) => (
              <tr key={`${r.ownerId}|${r.currency}`}>
                <Td className="fx-cell-primary font-medium">{r.name ? <Person name={r.name} hue={personHue(r.ownerId)} person={r.ownerId} /> : r.ownerId}</Td>
                <Td className="text-right tabular-nums" data-label="Target">{formatCentimes(r.targetCentimes, r.currency)}</Td>
                <Td className="text-right tabular-nums" data-label="Closed">{formatCentimes(r.closedCentimes, r.currency)}</Td>
                <Td className="fx-cell-end text-right">
                  <span
                    className={cx(
                      "tabular-nums font-semibold",
                      (r.attainmentPct ?? 0) >= 100 && "text-success-700",
                    )}
                  >
                    {pctLabel(r.attainmentPct, 1)}
                  </span>
                  {/* The bar is capped at the rail; the number past it is not,
                      so a rep at 140% reads 140% under a full bar. */}
                  <span className="mt-1 block">
                    <Meter
                      pct={r.attainmentPct}
                      met={(r.attainmentPct ?? 0) >= 100}
                      label={`${pctLabel(r.attainmentPct, 1)}\n${r.name ?? r.ownerId}`}
                    />
                  </span>
                </Td>
                <Td className="text-right tabular-nums fx-col-optional">{formatCentimes(r.openPipelineCentimes, r.currency)}</Td>
                <Td className="text-right tabular-nums fx-col-optional">{pctLabel(r.pipelineCoveragePct)}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {repRows.length > REP_PAGE_SIZE ? (
        <div className="mt-3">
          <Pager
            path={pagerPath}
            param="repPage"
            page={repPage}
            pageSize={REP_PAGE_SIZE}
            total={repRows.length}
            shown={repSlice.length}
          />
        </div>
      ) : null}
    </Panel>
  );
}
