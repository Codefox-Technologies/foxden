import type { ReactNode } from "react";
import Link from "next/link";
import { CalendarCheck, CalendarPlus, Filter, Handshake, PhoneCall, Send, Trophy, Users, Wallet } from "lucide-react";
import type { OutreachPipeline, OutreachPipelineRow } from "@/modules/reporting/outreach-pipeline";
import { Table, Td, Th } from "@/components/ui";
import { moneyLine } from "./format";
import { Aside, Metric, Panel, ValueBars } from "../viz";

/**
 * What the outreach led to (Bastian): the Overview's touches and
 * meetings, then the opportunities created within the team's credit window
 * (`outreach_credit_days`, default 30) of a touch and what
 * they are worth, as figures, as a funnel, or as a table by rep or lead source.
 */

const pct = (rate: number | null) => (rate === null ? "—" : `${Math.round(rate * 100)}%`);
const count = (n: number) => n.toLocaleString("en-GB");

/** The one line every view carries, so nobody reads the opportunities as all of them. */
function Rule({ data }: { data: OutreachPipeline }) {
  return (
    <p className="text-xs text-muted-foreground">
      {`Opportunities created within ${data.attributionDays} days of a touch. Touches and meetings are the Overview's.`}
    </p>
  );
}

function head(data: OutreachPipeline, clock: ReactNode) {
  return (
    <Aside>
      {clock}
      <span>{data.counted.map((c) => (c === "linkedin" ? "LinkedIn" : c)).join(" and ")}</span>
    </Aside>
  );
}

export function OutreachPipelinePanel({ data, title, clock }: { data: OutreachPipeline; title: string; clock?: ReactNode }) {
  const r = data.total;
  const figures = [
    { label: "Touches", icon: Send, value: count(r.touches) },
    { label: "People reached", icon: Users, value: count(r.peopleReached) },
    { label: "Connected", icon: PhoneCall, value: count(r.connected), hint: `${pct(r.calls ? r.connected / r.calls : null)} of ${count(r.calls)} outreach calls` },
    { label: "Meetings booked", icon: CalendarPlus, value: count(r.meetingsBooked), hint: "from outreach" },
    { label: "Meetings held", icon: CalendarCheck, value: count(r.meetingsHeld) },
    { label: "Opportunities created", icon: Handshake, value: count(r.opportunities) },
    { label: "Pipeline", icon: Wallet, value: moneyLine(r.pipeline) },
    { label: "Won", icon: Trophy, value: moneyLine(r.wonValue), hint: `${count(r.won)} won so far`, tone: "good" as const },
  ];
  return (
    <Panel icon={Send} title={title} aside={head(data, clock)} bodyClassName="">
      <div className="grid grid-cols-2 sm:grid-cols-4 [&>*]:border-b [&>*]:border-border">
        {figures.map((f) => (
          <Metric key={f.label} label={f.label} icon={f.icon} value={f.value} hint={f.hint} tone={f.tone} />
        ))}
      </div>
      {data.opportunityList.length > 0 ? (
        <ul className="divide-y divide-border px-5 py-2 text-sm">
          {data.opportunityList.map((o) => (
            <li key={o.dealId} className="flex flex-wrap items-baseline justify-between gap-x-3 py-1.5">
              <Link href={`/deals/${o.dealId}`} className="min-w-0 truncate hover:text-accent-700 hover:underline">
                {o.title}
              </Link>
              <span className="text-xs text-muted-foreground tabular-nums">
                {moneyLine([{ currency: o.currency, valueCentimes: o.valueCentimes }])} · {o.status}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="px-5 py-3">
        <Rule data={data} />
      </div>
    </Panel>
  );
}

export function OutreachFunnelPanel({ data, title, clock }: { data: OutreachPipeline; title: string; clock?: ReactNode }) {
  return (
    <Panel icon={Filter} title={title} aside={head(data, clock)}>
      <ValueBars
        rows={data.funnel.map((step, i) => ({
          key: step.key,
          label: step.label,
          value: step.count,
          valueLabel: count(step.count),
          meta: i === 0 ? undefined : `${pct(step.rate)} of ${data.funnel[i - 1]!.label.toLowerCase()}`,
          tip: `${count(step.count)}\n${step.label}`,
        }))}
      />
      <div className="mt-4">
        <Rule data={data} />
      </div>
    </Panel>
  );
}

const COLUMNS: Array<[keyof OutreachPipelineRow, string]> = [
  ["touches", "Touches"],
  ["peopleReached", "People reached"],
  ["connected", "Connected"],
  ["meetingsBooked", "Booked"],
  ["meetingsHeld", "Held"],
  ["opportunities", "Opportunities"],
];

export function OutreachTablePanel({ data, title, clock }: { data: OutreachPipeline; title: string; clock?: ReactNode }) {
  const rows = data.groups ?? [];
  const line = (r: OutreachPipelineRow, strong = false) => (
    <tr key={r.key ?? "total"} className={strong ? "font-semibold" : undefined}>
      <Td>{r.label}</Td>
      {COLUMNS.map(([key]) => (
        <Td key={key} className="text-right tabular-nums">
          {count(r[key] as number)}
        </Td>
      ))}
      <Td className="text-right tabular-nums">{pct(r.calls ? r.connected / r.calls : null)}</Td>
      <Td className="text-right tabular-nums">{pct(r.touches ? r.meetingsBooked / r.touches : null)}</Td>
      <Td className="text-right tabular-nums whitespace-nowrap">{moneyLine(r.pipeline)}</Td>
      <Td className="text-right tabular-nums whitespace-nowrap">{moneyLine(r.wonValue)}</Td>
    </tr>
  );
  return (
    <Panel icon={Users} title={title} aside={head(data, clock)} bodyClassName="">
      {rows.length === 0 ? (
        <p className="px-5 py-4 text-sm text-muted-foreground">No outreach in these dates.</p>
      ) : (
        <Table>
          <thead>
            <tr>
              <Th>{data.groupBy === "rep" ? "Rep" : "Lead source"}</Th>
              {COLUMNS.map(([key, label]) => (
                <Th key={key} className="text-right">
                  {label}
                </Th>
              ))}
              <Th className="text-right">Connect rate</Th>
              <Th className="text-right">Booked per touch</Th>
              <Th className="text-right">Pipeline</Th>
              <Th className="text-right">Won</Th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => line(r))}
            {line(data.total, true)}
          </tbody>
        </Table>
      )}
      <div className="px-5 py-3">
        <Rule data={data} />
      </div>
    </Panel>
  );
}
