import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowRightLeft, ArrowUpRight, CirclePlus, TrendingDown, Trophy } from "lucide-react";
import { hrefWith } from "@codefox/shared/list/params";
import { formatCentimes } from "@/common/money";
import { Card } from "@/components/ui";
import { Figure, Tiles } from "@brand/react/Figures";
import type { SalesOverview } from "@/modules/reporting/sales-overview";
import type { CurrencyTotal } from "@/modules/reporting/service";
import { recordWords } from "@/lib/record-words";

const money = (values: Array<{ currency: string; value: string }>) => values.length
  ? values.map((v) => formatCentimes(v.value, v.currency)).join(" · ") : "0";

const drillLink = (params: Record<string, string | undefined>, metric: string, pipeline?: string, stage?: string) =>
  hrefWith("/overview/detail", { ...params, metric, pipeline, stage });

/**
 * Where the pipeline stands now: open opportunities by stage, with their values. The dates do not apply.
 * `open` is the total from the report engine (the Total open pipeline widget); weighted and commission are calculations.
 */
/**
 * `commissionEdit`: an admin's pencil for the percentage (expected_commission_pct; Anselm), passed for admins only.
 * With no rate set (a fresh install; Corwin) the commission is left out, and an admin sees it empty with its pencil.
 * `title` and `parts` are the card's Configure panel's (Corwin): the three values and the stages, shown and in order.
 */
export async function PipelineNow({ data, drillParams = {}, open, commissionEdit, title = "Qualified pipeline", parts = ["weighted", "total", "commission", "stages"] }: { data: SalesOverview; drillParams?: Record<string, string | undefined>; open?: CurrencyTotal[]; commissionEdit?: ReactNode; title?: string; parts?: string[] }) {
  const drillHref = (metric: string, pipeline?: string, stage?: string) => drillLink(drillParams, metric, pipeline, stage);
  // The instance's word for an opportunity (Corwin).
  const w = await recordWords();
  const values = ([
    ["Total pipeline value", "total", w("Full value of open opportunities")],
    ["Weighted pipeline value", "weighted", w("Deal value × its stage weight")],
    ...(data.commissionPct !== null ? [["Expected commission", "commission", `${data.commissionPct}% of weighted pipeline, estimate`] as const]
      : commissionEdit ? [["Expected commission", "commission", "Set a rate to estimate it from the weighted pipeline"] as const] : []),
  ] as const).filter(([, key]) => parts.includes(key)).sort((a, b) => parts.indexOf(a[1]) - parts.indexOf(b[1]));
  // Every value in one currency order, the weighted one's (Meridian: Total read GBP first, Weighted EUR first).
  const order = data.totals.map((v) => v.currency);
  const rank = (currency: string) => (order.includes(currency) ? order.indexOf(currency) : order.length);
  const openInOrder = open ? [...open].sort((a, b) => rank(a.currency) - rank(b.currency)) : undefined;
  const stagesFirst = parts.includes("stages") && values.length > 0 && parts.indexOf("stages") < parts.indexOf(values[0]![1]);
  const stages = parts.includes("stages") ? data.pipelines.map((pipeline) => <Card key={pipeline.id} className={stagesFirst ? "mb-4 overflow-hidden" : "mt-4 overflow-hidden"}>
      <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-4">
        <h3 className="text-sm font-semibold">{pipeline.name}</h3>
        <Link className="inline-flex items-center gap-1 text-xs font-medium text-accent-700" href={hrefWith("/deals", { pipeline: pipeline.slug, owner: data.ownerId ?? undefined, status: "open" })}>Open pipeline<ArrowUpRight size={14} aria-hidden /></Link>
      </div>
      <div className="grid grid-cols-1 divide-y divide-border sm:grid-cols-2 lg:flex lg:divide-x lg:divide-y-0">
        {pipeline.stages.map((stage) => <Link key={stage.id} className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] gap-x-4 px-5 py-4 hover:bg-secondary/30 lg:block" href={drillHref("pipeline",pipeline.slug,stage.slug)}>
          <p className="text-sm font-medium lg:min-h-10">{stage.name}</p>
          <div className="flex items-baseline gap-2 lg:mt-2"><strong className="text-2xl tabular-nums">{stage.count}</strong><span className="text-xs text-muted-foreground">open</span></div>
          <p className="col-start-2 mt-2 text-sm tabular-nums">{money(stage.values.map((v) => ({ currency: v.currency, value: v.total })))}</p>
          <div className="col-start-1 row-start-2 mt-2 lg:mt-3">
            <p className="text-xs text-muted-foreground">{stage.probability === null ? "Weight not set" : `${stage.probability}% weight`}</p>
            {stage.probability !== null && <div aria-hidden className="mt-2 h-1 overflow-hidden rounded-full bg-secondary/70"><div className="h-full rounded-full bg-[var(--viz-focus)]" style={{ width: `${stage.probability}%` }} /></div>}
          </div>
        </Link>)}
      </div>
    </Card>) : null;
  return <section aria-labelledby="pipeline-title">
    <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
      <h3 id="pipeline-title" className="text-lg font-semibold">{title}</h3>
      <span className="text-xs text-muted-foreground">{w("Open opportunities now")}</span>
    </div>
    {stagesFirst ? stages : null}
    {/* The den library's tiles (canon 7.2): the first value in this card's order is the lead box,
        leading by size; the weighted value no longer borrows the accent's fill, which is the
        primary button's and never a figure's (canon 6). A figure says its amount per currency. */}
    {values.length > 0 && <Tiles label={title}>
      {values.map(([label, key, hint], index) => {
        const amounts = key === "total" && openInOrder
          ? (openInOrder.length ? openInOrder.map((v) => ({ currency: v.currency, value: v.valueCentimes })) : [])
          : data.totals.map((v) => ({ currency: v.currency, value: v[key as "weighted" | "commission"] ?? "0" }));
        const unset = key === "commission" && data.commissionPct === null;
        return <Figure key={key} lead={index === 0} name={label} detail={hint}
          // The commission keeps the admin's pencil, so it is a plain tile: a button cannot sit inside a link.
          href={key === "commission" && commissionEdit ? undefined : drillHref("pipeline")}
          foot={key === "commission" ? commissionEdit : undefined}
          value={<span data-metric={label} className="contents">{unset ? "Not set" : amounts.length ? amounts.map((v) => <span key={v.currency} className="block">{formatCentimes(v.value, v.currency)}</span>) : "0"}</span>} />;
      })}
    </Tiles>}
    {data.unweighted > 0 && <p className="mt-3 text-sm text-warning-700">{data.unweighted} {w("open opportunities")} have no stage weight. They are excluded from the weighted value{data.commissionPct === null ? "" : " and commission estimate"}.</p>}
    {stagesFirst ? null : stages}
  </section>;
}

/**
 * What the pipeline did in the dates (Bastian: "what moved, what fell
 * off, what was added"), counted in opportunities: one each, however many
 * people were converted into it. Each number opens its opportunities.
 *
 * Fell off says which stages they fell from and always shows it opens
 * (Bastian: "we should be able to click into it and see exactly where
 * the opportunities fell off (at which stage in the pipeline)").
 */
export async function PipelineMovement({ data, drillParams = {}, title = "Pipeline movement", parts = ["added", "moved", "won", "lost", "stages", "nda"] }: { data: SalesOverview; drillParams?: Record<string, string | undefined>; title?: string; parts?: string[] }) {
  const drillHref = (metric: string, pipeline?: string, stage?: string) => drillLink(drillParams, metric, pipeline, stage);
  const distinct = data.mode === "distinct";
  const w = await recordWords();
  return <section aria-labelledby="movement-title">
    <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
      <h3 id="movement-title" className="text-lg font-semibold">{title}</h3>
      <span className="text-xs text-muted-foreground">{w("Counted in opportunities")}</span>
    </div>
    <div className="space-y-4">{data.pipelines.map((pipeline) => {
      const fellFrom = pipeline.losses.map((loss) => `${loss.count} from ${loss.stage ?? "a stage not recorded"}`).join(", ");
      const tiles: Array<{ label: string; value: number; hint: string; icon: typeof Trophy; metric: string; tone: string; more?: string }> = [
        { label: "Added", value: pipeline.added, hint: "Opened in these dates", icon: CirclePlus, metric: "added", tone: "" },
        { label: "Moved", value: pipeline.moved, hint: distinct ? "Changed stage" : "Stage changes", icon: ArrowRightLeft, metric: "moved", tone: "" },
        { label: "Won", value: pipeline.won, hint: pipeline.wonValues.length ? money(pipeline.wonValues) : "Closed won", icon: Trophy, metric: "won", tone: "text-success-700" },
        { label: "Fell off", value: pipeline.lost, hint: pipeline.lostValues.length ? money(pipeline.lostValues) : "Closed lost", icon: TrendingDown, metric: "lost", tone: "text-danger-700", more: fellFrom || "Where they fell off" },
      ].filter((tile) => parts.includes(tile.metric)).sort((a, b) => parts.indexOf(a.metric) - parts.indexOf(b.metric));
      return <Card key={pipeline.id} className="overflow-hidden border-t-2 border-t-[var(--viz-focus)]">
        <div className="border-b border-border px-5 py-4"><h3 className="text-sm font-semibold">{pipeline.name}</h3></div>
        {tiles.length > 0 && <div className={`grid grid-cols-2 border-b border-border ${["", "lg:grid-cols-1", "lg:grid-cols-2", "lg:grid-cols-3", "lg:grid-cols-4"][tiles.length]}`}>{tiles.map((tile) => <Link key={tile.label} href={drillHref(tile.metric, pipeline.slug)} title={`${tile.label}: ${tile.more ? `${tile.hint}. ${tile.more}` : tile.hint}`} className="min-w-0 p-4 lg:border-r lg:last:border-r-0 hover:bg-[var(--fx-hover,var(--fx-accent-soft))]">
          <div className="flex items-center gap-2 text-sm whitespace-nowrap text-muted-foreground"><tile.icon size={16} className={`shrink-0 ${tile.tone || "text-[var(--viz-focus)]"}`} aria-hidden /><span className="truncate">{tile.label}</span></div>
          <div className="mt-3 text-2xl font-semibold tracking-tight tabular-nums" data-metric={`${pipeline.name} ${tile.label}`}>{tile.value}</div>
          <p className="mt-1.5 truncate text-xs text-muted-foreground">{tile.hint}</p>
          {tile.more && <p className="mt-1 flex items-center gap-1 text-xs font-medium text-accent-700" data-metric={`${pipeline.name} ${tile.label} by stage`}><span className="truncate">{tile.more}</span><ArrowUpRight size={14} aria-hidden className="shrink-0" /></p>}
        </Link>)}</div>}
        {parts.includes("stages") && <div className="grid grid-cols-2 divide-border sm:grid-cols-3 lg:flex lg:divide-x">
          {pipeline.stages.map((stage) => <Link key={stage.id} className="min-w-0 flex-1 px-5 py-4 hover:bg-secondary/30" href={drillHref("deal_stage", pipeline.slug, stage.slug)}>
            <p className="text-sm font-medium lg:min-h-10">{stage.name}</p>
            <div className="mt-2 flex items-baseline gap-2"><strong className="text-2xl tabular-nums">{stage.inPeriod}</strong><span className="text-xs text-muted-foreground">{distinct ? "last reached here" : "reached"}</span></div>
          </Link>)}
        </div>}
      </Card>;
    })}</div>
    {/* The paper line: each step a document writes that a pipeline lists, in its words (DEAL-01). The part keeps its key, "nda". */}
    {parts.includes("nda") && data.paper.length > 0 && <div className="mt-3 flex flex-wrap gap-6 text-sm">
      {data.paper.map((p) => <Link key={p.step} href={drillHref("paper", undefined, p.step)} className="hover:text-accent-700">{p.label} <strong className="ml-2" data-metric={p.label}>{p.count}</strong> ↗</Link>)}
      <span className="text-xs text-muted-foreground">Recorded in these dates</span>
    </div>}
  </section>;
}
