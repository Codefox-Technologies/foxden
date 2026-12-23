import type { ReactNode } from "react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { CalendarClock, DoorOpen, Filter, Route, Users } from "lucide-react";
import type { SalesData } from "@/modules/dashboards/builtins";
import { db } from "@/db/client";
import { stepLabels } from "@/modules/milestones/pipeline-steps";
import { RATES, type SalesRow } from "@/modules/dashboards/sales-cycle";
import { Badge, Table, Td, Th } from "@/components/ui";
import { FluidTrend } from "@brand/react/FluidCharts";
import { monthLabel } from "@codefox/shared/charts/geometry";
import { formatRate } from "@/lib/utils";
import type { VizFamily } from "@/common/tones";
import { Aside, Metric, MetricCard, Panel, RecordLinks, ValueBars } from "../viz";

/** A breakdown line's key: the number it splits, by what, and the value. */
const BREAKDOWN = /^([a-z_]+):(reason|stage):(.*)$/s;

/** "1 Sep" for a day or a week, "Sep 26" for a month (the kit's month words, not Intl's). */
export function stepLabel(from: string, bucket: "day" | "week" | "month"): string {
  const month = monthLabel(from.slice(0, 7));
  return bucket === "month" ? month : `${Number(from.slice(8))} ${month.slice(0, 3)}`;
}

/** Takes a row's key or the drill key its list is opened by ("step:discovery_sat", "now:yet_to_sit"). */
async function salesLabeller(): Promise<(key: string) => string> {
  // A pipeline's own milestone step is data, and so are its words.
  const [t, tl, steps] = await Promise.all([getTranslations("dashboards"), getTranslations("leads"), stepLabels(db)]);
  const word = (step: string) => steps.get(step) ?? (t.has(`salesCycle.numbers.${step}`) ? t(`salesCycle.numbers.${step}`) : null);
  return (key) => {
    const bare = key.replace(/^(step|route|now):/, "");
    const line = BREAKDOWN.exec(bare);
    if (!line) return word(bare) ?? bare;
    const [, of, by, value] = line as unknown as [string, string, "reason" | "stage", string];
    const shown =
      value === "unspecified" || value === "none"
        ? t(`salesCycle.${value}`)
        : by === "reason" && of === "dropped_out" && tl.has(`disqualifyReasons.${value}`)
          ? tl(`disqualifyReasons.${value}`)
          : by === "stage"
            ? (word(value) ?? value)
            : value;
    return t("salesCycle.byLine", { by: t(`salesCycle.by.${by}`), value: shown });
  };
}

export async function salesListTitle(title: string, key: string, step?: { from: string; to: string }): Promise<string> {
  const t = await getTranslations("dashboards");
  const number = (await salesLabeller())(key);
  if (!step) return t("salesCycle.listTitle", { title, number });
  const days =
    step.from === step.to
      ? stepLabel(step.from, "day")
      : t("salesCycle.stepDays", { from: stepLabel(step.from, "day"), to: stepLabel(step.to, "day") });
  return t("salesCycle.listTitle", { title, number: t("salesCycle.listStep", { number, days }) });
}

const ICONS = {
  sales_funnel: Filter,
  route_steps: Route,
  ways_out: DoorOpen,
  booked_to_sat: Filter,
  meeting_activity: Users,
  meetings_now: CalendarClock,
} as const;

const FAMILY: Partial<Record<string, VizFamily>> = { booked_to_sat: "meetings", meeting_activity: "meetings", meetings_now: "meetings" };

/**
 * Every count opens the list behind it, with exactly as many rows; a rate opens the list it counts.
 * `clock` says the dates it reads: the dashboard's, its own period, or now.
 */
export async function SalesCyclePanel({
  data,
  title,
  recordsHref,
  clock,
}: {
  data: SalesData;
  title: string;
  recordsHref?: (pick: { key?: string | null; bucket?: string }) => string;
  clock?: ReactNode;
}) {
  const t = await getTranslations("dashboards");
  const label = await salesLabeller();
  const kind = t(`salesCycle.kinds.${data.kind}`);
  const isRate = (row: SalesRow) => RATES.includes(row.key);
  const number = (row: SalesRow, value = row.value) =>
    value === null ? "—" : isRate(row) ? formatRate(value) : value.toLocaleString("en-GB");
  // Against the period before: a count by how many, a rate by points.
  const change = (row: SalesRow) =>
    row.previous == null || row.value === null
      ? null
      : isRate(row)
        ? Math.round((row.value - row.previous) * 100)
        : row.value - row.previous;
  const href = (row: SalesRow) => recordsHref?.({ key: row.drill });
  const beside = (row: SalesRow) =>
    row.of
      ? t("salesCycle.of", row.of)
      : row.conversion != null
        ? formatRate(row.conversion)
        : row.share != null
          ? t("salesCycle.ofOpportunities", { share: formatRate(row.share) })
          : null;
  const compared = data.compare
    ? data.compare.earlierData
      ? t("againstPrevious")
      : t("salesCycle.noEarlierData")
    : data.notCompared
      ? t("salesCycle.notCompared")
      : null;
  // A Funnel number says which companies it counts, so two with different groups never quietly disagree.
  const group = data.startStep ? t("salesCycle.groupOf", { step: label(data.startStep) }) : null;
  const top = data.rows.filter((row) => !BREAKDOWN.test(row.key));
  const kindBadge = data.kind === "now" && clock ? null : <Badge tone="neutral">{kind}</Badge>;
  const family = FAMILY[data.builtin];

  if (data.viz === "number") {
    const row = data.rows.find((r) => r.key === data.number) ?? top[0]!;
    // The show rate leaves Not recorded meetings out, so their number is said beside it.
    const unrecorded = row.key === "show_rate" ? data.rows.find((r) => r.key === "not_recorded") : undefined;
    const hint = [beside(row), unrecorded ? t("salesCycle.notRecordedBeside", { count: unrecorded.value ?? 0 }) : null, group, compared]
      .filter(Boolean)
      .join(" · ");
    return (
      <MetricCard family={family}>
        <Metric
          label={t("salesCycle.labelWithKind", { title, kind })}
          icon={ICONS[data.builtin as keyof typeof ICONS] ?? Filter}
          value={number(row)}
          hint={hint || undefined}
          {...(row.previous !== undefined ? { delta: { value: change(row), suffix: isRate(row) ? t("salesCycle.points") : "" } } : {})}
          href={href(row)}
          aside={clock}
        />
      </MetricCard>
    );
  }

  let body;
  let links: Array<{ key: string; text: string; href: string }> = [];
  if (data.viz === "funnel") {
    body = (
      <ValueBars
        rows={top.map((row) => {
          const delta = row.previous !== undefined ? change(row) : undefined;
          return {
            key: row.key,
            label: label(row.key),
            value: row.value ?? 0,
            valueLabel: number(row),
            meta:
              [
                row.conversion != null ? t("salesCycle.fromStepAbove", { rate: formatRate(row.conversion) }) : null,
                delta == null ? null : t("salesCycle.changeBefore", { change: delta > 0 ? `+${delta}` : String(delta) }),
              ]
                .filter(Boolean)
                .join(" · ") || undefined,
            href: href(row),
            tip: `${number(row)}\n${label(row.key)}`,
          };
        })}
      />
    );
  } else if (data.viz === "line") {
    const row = data.rows.find((r) => r.key === data.number) ?? top[0]!;
    const bucket = data.points?.bucket ?? "week";
    const points = data.points?.values ?? [];
    body = (
      <FluidTrend
        label={title}
        integer={!isRate(row)}
        format={(value) => (isRate(row) ? formatRate(value) : value.toLocaleString("en-GB"))}
        // A step with nothing to divide has no rate: left off the line rather than drawn as 0%.
        points={points.flatMap((p) => (p.value === null ? [] : [{ label: stepLabel(p.from, bucket), value: p.value }]))}
      />
    );
    links = recordsHref
      ? points.map((p) => ({
          key: p.from,
          text: `${stepLabel(p.from, bucket)}: ${number(row, p.value)}`,
          href: recordsHref({ key: row.drill, bucket: p.from }),
        }))
      : [];
  } else if (data.viz === "bar") {
    const counts = top.filter((row) => !isRate(row));
    const rates = top.filter(isRate);
    body = (
      <>
        <ValueBars
          rows={counts.map((row) => {
            const extra = beside(row);
            return {
              key: row.key,
              label: label(row.key),
              value: row.value ?? 0,
              valueLabel: extra ? t("salesCycle.withBeside", { value: number(row), beside: extra }) : number(row),
              href: href(row),
              tip: `${number(row)}\n${label(row.key)}`,
            };
          })}
        />
        {rates.map((row) => {
          const text = (
            <>
              {label(row.key)}: <span className="font-semibold text-foreground tabular-nums">{number(row)}</span>
              {row.of ? ` (${t("salesCycle.of", row.of)})` : null}
            </>
          );
          const link = href(row);
          return (
            <p key={row.key} className="mt-3 text-xs text-muted-foreground">
              {link ? (
                <Link href={link} className="hover:text-accent-700 hover:underline">
                  {text}
                </Link>
              ) : (
                text
              )}
            </p>
          );
        })}
      </>
    );
  } else {
    body = (
      <Table>
        <thead>
          <tr>
            <Th>{t("salesCycle.number")}</Th>
            <Th className="text-right">{t("tableValue")}</Th>
            {data.compare ? <Th className="text-right">{t("salesCycle.before")}</Th> : null}
          </tr>
        </thead>
        <tbody>
          {data.rows.map((row) => {
            const extra = beside(row);
            const link = href(row);
            return (
              <tr key={row.key}>
                <Td className={BREAKDOWN.test(row.key) ? "pl-8 text-muted-foreground" : undefined}>
                  {link ? (
                    <Link href={link} className="hover:text-accent-700 hover:underline">
                      {label(row.key)}
                    </Link>
                  ) : (
                    label(row.key)
                  )}
                </Td>
                <Td className="text-right tabular-nums">
                  {number(row)}
                  {extra ? <span className="ml-1.5 text-xs text-muted-foreground">{extra}</span> : null}
                </Td>
                {data.compare ? (
                  <Td className="text-right tabular-nums text-muted-foreground">
                    {row.previous === undefined ? "" : number(row, row.previous)}
                  </Td>
                ) : null}
              </tr>
            );
          })}
        </tbody>
      </Table>
    );
  }

  return (
    <Panel
      icon={ICONS[data.builtin as keyof typeof ICONS] ?? Filter}
      title={title}
      family={family}
      aside={
        <Aside>
          {clock}
          {compared ? <span>{compared}</span> : null}
          {kindBadge}
        </Aside>
      }
    >
      {group ? <p className="-mt-1 mb-4 text-xs text-muted-foreground">{group}</p> : null}
      {body}
      <RecordLinks label={t("openRecords")} links={links} />
    </Panel>
  );
}
