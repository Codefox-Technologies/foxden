import type { Metadata } from "next";
import NextLink from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { eq } from "drizzle-orm";
import type { Field } from "@codefoxai/pampas-core";
import { AnswerCount } from "@/components/charts/AnswerCount";
import { MeanRank, TextAnswers } from "@/components/charts/AnswerLists";
import { BarChart } from "@/components/charts/BarChart";
import { Distribution } from "@/components/charts/Distribution";
import { DropOffFunnel } from "@/components/charts/DropOffFunnel";
import { pageName } from "@/components/charts/format";
import { HeatGrid } from "@/components/charts/HeatGrid";
import { Histogram } from "@/components/charts/Histogram";
import { hasNpsScale } from "@/components/charts/nps";
import { NpsTile } from "@/components/charts/NpsTile";
import { ResponseTrend } from "@/components/charts/ResponseTrend";
import { formatCount } from "@/components/charts/format";
import { formatDuration } from "@codefox/shared/format";
import { resolveDropOffCopy, resolveSeriesCopy } from "@/components/charts/summary-copy";
import { buttonClass } from "@/packages/brand/react/controls";
import { EmptyState, PageHeader } from "@/packages/brand/react/feedback";
import { Figure, Tiles } from "@/packages/brand/react/Figures";
import { HeadBand, SectionHead } from "@/packages/brand/react/Frame";
import { DetailLayout } from "@/packages/brand/react/Layouts";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Banner, Meter } from "@/packages/brand/react/Notice";
import { ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import { Icon } from "@/packages/brand/react/icons";
import { adminUsageUrl, aiAvailableForForm, aiNotReadyReason } from "@/lib/ai/client";
import { AI_OFF_WORDS, GATEWAY_REFUSAL_WORDS } from "@/lib/ai/words";
import { requirePageUser } from "@/lib/auth/require-page-user";
import { db } from "@/lib/db/client";
import { forms, formVersions, recipients } from "@/lib/db/schema";
import type { ResponseFilter } from "@/lib/responses/filter";
import { aggregateSummary, type QuestionSeries } from "@/lib/summary/aggregate";
import { CHART_FOR_TYPE } from "@/lib/summary/chart-for-type";
import { responseTimeline, summaryFacts, summaryStats, summaryStatusCounts } from "@/lib/summary/stats";
import { AiSummaryCard } from "./AiSummaryCard";
import { summariseResponsesAction } from "./actions";
import { SummaryFilters } from "./SummaryFilters";

export const metadata: Metadata = { title: "Summary" };

export const dynamic = "force-dynamic";

const plural = (count: number, one: string, many = `${one}s`) => `${formatCount(count)} ${count === 1 ? one : many}`;
const seconds = (ms: number) => formatDuration(ms / 1000);

function emptySeries(field: Field): QuestionSeries {
  return {
    fieldKey: field.key,
    type: field.type,
    label: field.label,
    chart: CHART_FOR_TYPE[field.type],
    versionNumbers: [],
    retyped: false,
    answered: 0,
    buckets: [],
  };
}

/** Current fields lead in definition order; historical/retyped series remain visible beside their key. */
function orderedSeries(fields: Field[], aggregated: QuestionSeries[]): QuestionSeries[] {
  const used = new Set<QuestionSeries>();
  const ordered: QuestionSeries[] = [];
  for (const field of fields) {
    const forKey = aggregated.filter((series) => series.fieldKey === field.key && !used.has(series));
    for (const series of forKey) {
      ordered.push(series);
      used.add(series);
    }
    if (!forKey.some((series) => series.type === field.type)) ordered.push(emptySeries(field));
  }
  ordered.push(...aggregated.filter((series) => !used.has(series)));
  return ordered;
}

function QuestionFigure({ series, field, responsesHref }: { series: QuestionSeries; field?: Field; responsesHref: string }) {
  if (series.answered === 0 || series.chart === "none" || series.chart === "file_stats") {
    return <AnswerCount series={series} />;
  }
  const thumbnails = Object.fromEntries(
    (field?.options ?? []).flatMap((option) => option.imageUrl ? [[option.id, option.imageUrl]] : []),
  );
  switch (series.chart) {
    case "histogram":
    case "histogram_date":
      return <Histogram series={series} />;
    case "rating":
    case "distribution":
      return <Distribution series={series} />;
    case "mean_rank":
      return <MeanRank series={series} />;
    case "heat":
      return <HeatGrid series={series} />;
    case "text_cards":
      return <TextAnswers series={series} responsesHref={responsesHref} />;
    case "bars":
    case "bars_multi":
    case "bars_thumbnails":
      return <BarChart series={series} thumbnails={thumbnails} />;
  }
}

/**
 * Cards two by two, the canon's overview pairs, the aside named for its
 * question; an odd one out stands alone, and so does a wide card (a list of
 * written answers), which would leave its partner beside a tall empty block.
 */
function Pairs({ cards }: { cards: { title: string; node: ReactNode; wide?: boolean }[] }) {
  const pairs: ReactNode[] = [];
  for (let index = 0; index < cards.length; index += 1) {
    const [main, aside] = [cards[index]!, cards[index + 1]];
    if (main.wide || aside === undefined || aside.wide) {
      pairs.push(<div key={index}>{main.node}</div>);
      continue;
    }
    pairs.push(<DetailLayout key={index} asideTitle={aside.title} asideTitleHidden main={main.node} aside={aside.node} />);
    index += 1;
  }
  return <>{pairs}</>;
}

export default async function SummaryPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ filter?: string; verified?: string; recipient?: string }>;
}) {
  const { id } = await params;
  const user = await requirePageUser(`/forms/${id}/summary`);
  const [form] = await db.select({
    key: forms.key,
    testMode: forms.testMode,
    settings: forms.settings,
    passwordHash: forms.passwordHash,
    definition: formVersions.definition,
  })
    .from(forms)
    .leftJoin(formVersions, eq(formVersions.id, forms.publishedVersionId))
    .where(eq(forms.id, id))
    .limit(1);
  if (!form) notFound();

  const recipientRows = await db.select({ id: recipients.id, email: recipients.email, name: recipients.name })
    .from(recipients)
    .where(eq(recipients.formId, id));
  const sp = await searchParams;
  // Deleted responses are not summarised; the Responses list keeps them.
  const filter = sp.filter === "spam" ? "spam" as const : "all" as const;
  const verified = sp.verified === "yes" ? "yes" as const : sp.verified === "no" ? "no" as const : undefined;
  const recipientId = recipientRows.some((recipient) => recipient.id === sp.recipient) ? sp.recipient : undefined;
  const responseFilter: ResponseFilter = { filter, verified, recipientId };
  const narrowed = Boolean(verified || recipientId || filter !== "all");
  const scope = { testMode: form.testMode };
  const [aggregated, stats, timeline, facts, statusCounts] = await Promise.all([
    aggregateSummary(id, responseFilter, { ...scope, recentValues: true }),
    summaryStats(id, responseFilter, scope),
    responseTimeline(id, responseFilter, scope),
    summaryFacts(id, responseFilter, scope),
    summaryStatusCounts(id, scope),
  ]);
  const pages = form.definition?.pages ?? [];
  const fields = form.definition?.fields ?? [];
  // §5: statement/section produce no card — not even an empty one.
  const cardFields = fields.filter((field) => field.type !== "statement" && field.type !== "section");
  const series = orderedSeries(cardFields, aggregated).map(resolveSeriesCopy);
  // The overview's lead: the first answered 0–10 scale carries its NPS.
  const npsSeries = series.find((item) => item.chart === "distribution" && item.answered > 0 && hasNpsScale(item));
  const displayStats = resolveDropOffCopy(stats);
  const peak = displayStats.dropOff.reduce<(typeof displayStats.dropOff)[number] | undefined>(
    (best, page) => !best || page.drafts > best.drafts ? page : best,
    undefined,
  );
  const peakIndex = peak ? displayStats.dropOff.indexOf(peak) : -1;
  const started = stats.submitted + stats.drafts;
  const query = new URLSearchParams(Object.entries({ filter: filter === "all" ? "" : filter, verified: verified ?? "", recipient: recipientId ?? "" }).filter(([, value]) => value)).toString();
  const responsesHref = `/forms/${id}/responses${query ? `?${query}` : ""}`;

  // Connected to Admin is not enough: Admin must serve the summary's `best` tier now.
  const notReady = await aiNotReadyReason("best");
  const aiOn = notReady !== "not_configured";
  const aiCard = (
    <AiSummaryCard
      formId={id}
      unavailableReason={notReady === "not_configured"
        ? "AI is not set up on this instance, so this page shows only what the answers count."
        : !aiAvailableForForm(form.settings, form.passwordHash !== null)
          ? form.passwordHash !== null && form.settings.aiEnabled === undefined
            ? "AI features are off for this form because it is password-protected. Turn them on in the form's Share page."
            : "AI features are switched off for this form."
          : notReady
            ? GATEWAY_REFUSAL_WORDS[notReady]
            : undefined}
      // The administrator's line says how to turn AI on (connect Admin); a member's never does.
      adminNote={!aiOn && user.role === "admin" ? AI_OFF_WORDS : undefined}
      adminUsageUrl={adminUsageUrl()}
      runSummary={summariseResponsesAction.bind(null, id, responseFilter)}
    />
  );

  const fieldOf = (item: QuestionSeries) => fields.find((field) => field.key === item.fieldKey && field.type === item.type);
  const card = (item: QuestionSeries) => <QuestionFigure key={`${item.fieldKey}-${item.type}`} series={item} field={fieldOf(item)} responsesHref={responsesHref} />;
  const sections = pages.map((page, index) => {
    const onPage = series.filter((item) => fieldOf(item)?.pageId === page.id);
    return { key: page.id, title: page.title?.trim() || `Page ${index + 1}`, aside: `Page ${index + 1} · ${plural(onPage.length, "question")}`, items: onPage };
  });
  const earlier = series.filter((item) => !fieldOf(item) || !pages.some((page) => page.id === fieldOf(item)?.pageId));
  if (earlier.length) sections.push({ key: "earlier", title: "Earlier versions", aside: "Questions no longer on the published form", items: earlier });

  return (
    <>
      <HeadBand composition="overview">
        <PageHeader
          title="Summary"
          description={facts.firstSubmittedAt
            ? <>Summary of {plural(stats.submitted, "response")} since <LocalTime at={facts.firstSubmittedAt} format="date" /> · {form.key} · {plural(pages.length, "page")}, {plural(cardFields.length, "question")}</>
            : <>No responses yet · {form.key} · {plural(pages.length, "page")}, {plural(cardFields.length, "question")}</>}
          actions={<NextLink className={buttonClass({ variant: "primary" })} href={responsesHref}><Icon name="inbox" />View responses</NextLink>}
        />
        <ToolbarBand label="Responses">
          <SummaryFilters
            value={responseFilter}
            counts={statusCounts}
            recipients={recipientRows.map((recipient) => ({
              id: recipient.id,
              label: recipient.name?.trim() || recipient.email || recipient.id,
            }))}
          />
        </ToolbarBand>
        {stats.submitted > 0 ? (
          <Tiles layout="hero" label="Response summary">
            {npsSeries ? <NpsTile series={npsSeries} /> : null}
            <Figure name="Responses" value={formatCount(stats.submitted)} detail={`${formatCount(facts.lastWeek)} in the last 7 days`} />
            <Figure
              name="Completion rate"
              value={stats.completionRate === null ? "–" : Math.round(stats.completionRate * 100)}
              unit={stats.completionRate === null ? undefined : "%"}
              detail={stats.completionRate === null ? "Unfinished drafts are not suspected spam" : `${formatCount(stats.submitted)} of ${formatCount(started)} who started`}
            >
              {stats.completionRate === null ? null : <Meter label="Completion rate" value={stats.submitted} max={Math.max(1, started)} tone="success" inline />}
            </Figure>
            <Figure
              name="Median duration"
              value={stats.medianDurationMs === null ? "–" : seconds(stats.medianDurationMs)}
              detail={facts.durationSpread
                ? `Middle half ${seconds(facts.durationSpread.p25)} to ${seconds(facts.durationSpread.p75)}; fastest ${seconds(facts.durationSpread.min)}, slowest ${seconds(facts.durationSpread.max)}`
                : stats.medianDurationMs === null ? "No timed responses" : undefined}
            >
              {facts.durationSpread && stats.medianDurationMs !== null ? (
                <Meter
                  label="Median duration"
                  value={stats.medianDurationMs}
                  min={facts.durationSpread.min}
                  max={Math.max(facts.durationSpread.max, facts.durationSpread.min + 1)}
                  range={[facts.durationSpread.p25, facts.durationSpread.p75]}
                  tick={stats.medianDurationMs}
                  tone="accent"
                  inline
                  aria-valuetext={`Median ${seconds(stats.medianDurationMs)}, middle half ${seconds(facts.durationSpread.p25)} to ${seconds(facts.durationSpread.p75)}`}
                />
              ) : null}
            </Figure>
            <Figure
              name="Drop-off peak"
              value={formatCount(peak?.drafts ?? 0)}
              unit={peak?.drafts === 1 ? "draft" : "drafts"}
              tone={peak?.drafts ? "attention" : "plain"}
              detail={!peak ? "No published pages" : peak.drafts === 0 ? "No drop-off yet" : `On ${pageName(peak, peakIndex)}, page ${peakIndex + 1}`}
              foot={`${plural(stats.drafts, "unfinished draft")} in all`}
            />
          </Tiles>
        ) : null}
      </HeadBand>

      <div className="space-y-6 px-[var(--fx-page-px)] pt-6 pb-14">
        {form.testMode ? (
          <Banner tone="info" title="Test mode." role="note" live="off">
            This form is in test mode: the summary counts its test responses, and they are cleared nightly.
          </Banner>
        ) : null}

        {stats.submitted === 0 ? (
          <>
            <EmptyState
              filtered={narrowed}
              title={narrowed ? "No matching responses" : "No responses yet"}
              hint={narrowed
                ? "No responses match the current filters."
                : "Share the form to start collecting response trends."}
            />
            {aiCard}
          </>
        ) : (
          <>
            <SectionHead title="At a glance" aside={`Volume and drop-off across ${plural(pages.length, "page")}`} />
            {/* a one-page form has no funnel to show — the drop-off tile already says it */}
            {displayStats.dropOff.length > 1
              ? <DetailLayout asideTitle="Drop-off" asideTitleHidden main={<ResponseTrend timeline={timeline} />} aside={<DropOffFunnel stats={displayStats} />} />
              : <ResponseTrend timeline={timeline} />}

            {sections.filter((section) => section.items.length).map((section) => (
              <section key={section.key} className="space-y-6" aria-label={section.title}>
                <SectionHead title={section.title} aside={section.aside} />
                <Pairs cards={section.items.map((item) => ({ title: item.label, node: card(item), wide: item.chart === "text_cards" && item.answered > 0 }))} />
              </section>
            ))}

            {aiCard}
          </>
        )}
      </div>
    </>
  );
}
