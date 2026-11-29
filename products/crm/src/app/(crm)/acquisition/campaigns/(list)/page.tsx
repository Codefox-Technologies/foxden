import Link from "next/link";
import type { ReactNode } from "react";
import { getLocale, getTranslations } from "next-intl/server";
import { Activity, CalendarClock, Gauge, Plus, Radar, Search, ShieldCheck, Sparkles, Target, CircleCheck, type LucideIcon } from "lucide-react";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { pageParam } from "@/lib/pager";
import { enumParam, hrefWith, textParam } from "@codefox/shared/list/params.ts";
import {
  ACQUISITION_RUN_STATUSES,
  listCampaigns,
  listRecentRuns,
  listSourceHealth,
  prospectStatusByCampaign,
  runSummary,
} from "@/modules/acquisition/repository";
import { Badge, LinkButton, Pager, cx, formatDateTime, timeAgo } from "@/components/ui";
import { FluidSpark, FluidStackBar } from "@brand/react/FluidCharts";
import { EmptyState, PageHeader } from "@brand/react/feedback";
import { Person } from "@brand/react/Avatar";
import { personHue } from "@/common/person-hue";
import { ListFilterBar } from "@/components/list-filter-bar";
import { FilterMenu } from "@brand/react/Filter";
import { RowActions } from "@brand/react/RowActions";
import { confirmOptions } from "@brand/react/overlay";
import { CardHead, MetricStrip, RecordCard, RecordColumns } from "@/components/record/parts";
import { archiveCampaignAction, deleteCampaignAction, searchJobPostsForPackAction } from "../../actions";
import { searchesNoJobPosts } from "@/modules/acquisition/sectors";
import { HeadBand } from "@brand/react/Frame";
import { buttonClass } from "@brand/react/controls";

export const dynamic = "force-dynamic";
export const metadata = { title: "Campaigns" };

// The runs table fetched fifty and rendered twenty, so run 21 was unreachable
// by any means. Twenty is still the page; it is now a page of a paged list.
const RUNS_PAGE_SIZE = 20;
const TREND_RUNS = 24;

const RUN_TONE = {
  running: "accent",
  succeeded: "good",
  partial: "warning",
  throttled: "warning",
  failed: "serious",
  abandoned: "serious",
} as const;

export default async function AcquisitionCampaignsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  // The two views on this page share a URL, so the run controls carry their own
  // prefix — `?campaign=` already means something on /acquisition and a reader
  // pasting a link between the two should not silently re-filter the other one.
  const runCampaign = textParam(params.run_campaign);
  const runStatus = enumParam(params.run_status, ACQUISITION_RUN_STATUSES);
  const runsPage = pageParam(params.runs);
  const enabledOnly = params.enabled === "1";
  const dryRunOnly = params.dry_run === "1";

  const runFilters = { campaignId: runCampaign, status: runStatus };
  const [user, t, tc, locale, campaigns, prospectMix, runs, summary, sourceHealth] =
    await Promise.all([
      requireUser(),
      getTranslations("acquisition.campaigns"),
      getTranslations("common"),
      getLocale(),
      listCampaigns(db),
      prospectStatusByCampaign(db),
      listRecentRuns(db, {
        ...runFilters,
        limit: RUNS_PAGE_SIZE,
        offset: (runsPage - 1) * RUNS_PAGE_SIZE,
      }),
      runSummary(db, runFilters, TREND_RUNS),
      listSourceHealth(db),
    ]);

  const enabledCount = campaigns.filter(({ campaign }) => campaign.enabled).length;
  const dryRunCount = campaigns.filter(({ campaign }) => campaign.dryRun).length;
  const prospectTotal = campaigns.reduce((total, row) => total + row.prospectCount, 0);

  // The tiles ARE the filter this page did not have: "Active 3" was a number
  // nobody could act on beside a list of every campaign ever created.
  const shownCampaigns = campaigns.filter(
    ({ campaign }) => (!enabledOnly || campaign.enabled) && (!dryRunOnly || campaign.dryRun),
  );
  const campaignFiltered = enabledOnly || dryRunOnly;
  const tileHref = (next: { enabled?: boolean; dryRun?: boolean }) =>
    hrefWith("/acquisition/campaigns", {
      enabled: next.enabled ? "1" : undefined,
      dry_run: next.dryRun ? "1" : undefined,
      run_campaign: runCampaign,
      run_status: runStatus,
    });

  // Statuses fold into four readable groups; eight segments on one bar is a
  // colour-matching exercise, not a proportion anybody reads.
  const mixFor = (campaignId: string) => {
    const rows = prospectMix.filter((r) => r.campaignId === campaignId);
    const sum = (...statuses: string[]) =>
      rows.filter((r) => statuses.includes(r.status)).reduce((a, r) => a + r.count, 0);
    return [
      { key: "ready", label: t("mix.ready"), value: sum("action_ready"), tone: "success" as const },
      { key: "review", label: t("mix.review"), value: sum("needs_review", "queued"), tone: "warning" as const },
      { key: "worked", label: t("mix.worked"), value: sum("accepted", "converted"), tone: "accent" as const },
      { key: "closed", label: t("mix.closed"), value: sum("rejected", "dismissed", "archived"), tone: "neutral" as const },
    ];
  };

  const runsFiltered = Boolean(runCampaign || runStatus);
  const successRate =
    summary.runs > 0 ? Math.round((summary.succeeded / summary.runs) * 100) : null;
  const outcomeParts = [
    { key: "inserted", label: t("outcome.inserted"), value: summary.inserted, tone: "success" as const },
    { key: "updated", label: t("outcome.updated"), value: summary.updated, tone: "accent" as const },
    { key: "duplicate", label: t("outcome.duplicate"), value: summary.duplicate, tone: "neutral" as const },
    { key: "invalid", label: t("outcome.invalid"), value: summary.invalid, tone: "danger" as const },
  ];

  const newCampaign =
    user.role === "admin" ? (
      <LinkButton href="/acquisition/campaigns/new" variant="primary">
        <Plus className="size-4" aria-hidden />
        {t("newCampaign").replace(/^\+\s*/, "")}
      </LinkButton>
    ) : undefined;

  // A record page's shape (Dorian's pattern): the heading, the four numbers as
  // a strip whose tiles filter the campaigns, then the campaigns in the wide
  // column, the sources beside them, and the runs under the campaigns.
  return (
    <div className="mx-auto w-full max-w-[1360px] space-y-6">
      <HeadBand composition="collection">
        <PageHeader
          title={t("title")}
          description={t("subtitle")}
          actions={newCampaign ? <div className="flex flex-wrap items-center gap-2">{newCampaign}</div> : null}
        />
      </HeadBand>

      <MetricStrip
        label={t("campaignsSection")}
        metrics={[
          {
            key: "campaigns",
            icon: Radar,
            label: t("campaignCount"),
            value: campaigns.length.toLocaleString("en-GB"),
            hint: campaignFiltered ? t("showingCount", { count: shownCampaigns.length }) : null,
            href: campaignFiltered ? tileHref({}) : undefined,
          },
          {
            key: "active",
            icon: ShieldCheck,
            label: t("activeCount"),
            value: enabledCount.toLocaleString("en-GB"),
            hint: null,
            href: tileHref({ enabled: !enabledOnly, dryRun: dryRunOnly }),
            on: enabledOnly,
          },
          {
            key: "dryRun",
            icon: Sparkles,
            label: t("dryRunCount"),
            value: dryRunCount.toLocaleString("en-GB"),
            hint: null,
            href: tileHref({ enabled: enabledOnly, dryRun: !dryRunOnly }),
            on: dryRunOnly,
          },
          {
            key: "prospects",
            icon: Search,
            label: t("prospectsFound"),
            value: prospectTotal.toLocaleString("en-GB"),
            hint: <span className="font-medium text-accent-700">{t("openInbox")}</span>,
            href: "/acquisition",
          },
        ]}
      />

      <RecordColumns
        work={
          <section className="space-y-3">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h2 className="text-base font-semibold">{t("campaignsSection")}</h2>
              <p className="text-xs text-muted-foreground">{t("campaignsSectionHint")}</p>
            </div>
            {campaigns.length === 0 ? (
              <EmptyState fox="prowl" title={t("noCampaigns")} hint={t("noCampaignsHint")} action={newCampaign} />
            ) : shownCampaigns.length === 0 ? (
              <EmptyState
                filtered
                title={tc("noMatches")}
                hint={t("noCampaignMatches")}
                action={<LinkButton href={tileHref({})}>{tc("clearFilters")}</LinkButton>}
              />
            ) : (
              <div className="grid gap-4 2xl:grid-cols-2">
                {shownCampaigns.map(({ campaign, brandName, pipelineName, ownerName, lastRunStatus, prospectCount, signalPacks, sourceConfiguration }) => (
                  <section key={campaign.id} className="fx-card flex flex-col overflow-hidden">
                    <CardHead
                      title={
                        <Link href={`/acquisition?campaign=${campaign.id}`} className="hover:text-accent-700">
                          {campaign.name}
                        </Link>
                      }
                    >
                      <Badge tone={campaign.enabled ? "good" : "neutral"}>{campaign.enabled ? tc("enabled") : tc("disabled")}</Badge>
                      {campaign.dryRun ? <Badge tone="warning">{t("dryRun")}</Badge> : null}
                      <Badge tone={campaign.legacy ? "warning" : "accent"}>{campaign.legacy ? "Legacy V1" : "Signal engine V2"}</Badge>
                      {lastRunStatus ? <Badge tone="outline">{lastRunStatus}</Badge> : null}
                      {user.role === "admin" ? (
                        <RowActions
                          label={tc("rowActions", { name: campaign.name })}
                          actions={[
                            { label: tc("edit"), href: `/acquisition/campaigns/${campaign.id}/edit` },
                            {
                              label: t("archive"),
                              run: archiveCampaignAction.bind(null, campaign.id),
                              done: tc("toast.archivedNamed", { name: campaign.name }),
                              confirm: { title: t("archiveConfirmTitle", { name: campaign.name }), message: t("archiveConfirm"), confirmLabel: t("archive") },
                            },
                            {
                              label: t("deletePermanently"),
                              tone: "danger",
                              run: deleteCampaignAction.bind(null, campaign.id),
                              done: tc("toast.deletedNamed", { name: campaign.name }),
                              confirm: { ...confirmOptions(t("deleteConfirm", { name: campaign.name })), confirmLabel: t("deletePermanently") },
                            },
                          ]}
                        />
                      ) : null}
                    </CardHead>

                    {campaign.description ? (
                      <p className="line-clamp-2 px-5 pt-4 text-sm text-muted-foreground">{campaign.description}</p>
                    ) : null}

                    {/* A pack's job posts search is off by default, and a campaign with none on searched
                        nothing and said nothing. It says so, and a manager turns it on for a pack in one click. */}
                    {!campaign.legacy && searchesNoJobPosts(signalPacks, sourceConfiguration) ? (
                      <div className="mx-5 mt-4 rounded-lg border border-border border-l-2 border-l-[var(--fx-warn)] px-3 py-2 text-sm">
                        <p>{t("noJobPostSearch")}</p>
                        {user.role === "admin" ? (
                          <div className="mt-2 flex flex-wrap gap-2">
                            {(signalPacks ?? []).filter((pack) => typeof pack === "object" && pack.family !== "eligibility").map((pack) => (
                              <form key={pack.key} action={searchJobPostsForPackAction.bind(null, campaign.id, pack.key)}>
                                <button type="submit" className={buttonClass({ size: "sm" })}>{t("searchJobPostsFor", { pack: pack.label })}</button>
                              </form>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    ) : null}

                    {/* The card said everything about how the campaign is configured
                        and nothing about what it produced, which is the one thing
                        that decides whether to keep running it. */}
                    <div className="flex flex-wrap items-end gap-x-6 gap-y-3 px-5 py-4">
                      <Link href={`/acquisition?campaign=${campaign.id}`} className="group shrink-0">
                        <span className="block text-xl leading-none font-semibold tabular-nums text-foreground group-hover:text-accent-700">
                          {prospectCount.toLocaleString("en-GB")}
                        </span>
                        <span className="mt-1 block text-xs text-muted-foreground">{t("prospects")}</span>
                      </Link>
                      <div className="min-w-[180px] flex-1">
                        <FluidStackBar
                          height="sm"
                          parts={mixFor(campaign.id)}
                          emptyLabel={<p className="text-xs text-muted-foreground">{t("noProspectsYet")}</p>}
                        />
                      </div>
                    </div>

                    <dl className="mt-auto grid border-t border-border sm:grid-cols-3">
                      <CampaignFact icon={Target} label={t("targeting")}>{campaign.legacy ? "Historical job-keyword campaign" : "ICP and signal packs"}</CampaignFact>
                      <CampaignFact icon={Activity} label={t("pipeline")}>{`${brandName} · ${pipelineName}`}</CampaignFact>
                      <CampaignFact icon={CalendarClock} label={t("schedule")}>{`${campaign.cadenceMinutes}m · ${t("cap", { count: campaign.dailyCap })}`}</CampaignFact>
                    </dl>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border px-5 py-3 text-xs text-muted-foreground">
                      <span>{campaign.legacy ? t("keywordCount", { count: campaign.searchTerms.length }) : `Revision ${campaign.currentRevisionId?.slice(-8) ?? "pending"}`}</span>
                      {ownerName ? <Person name={ownerName} hue={personHue(campaign.defaultOwnerId)} person={campaign.defaultOwnerId} size="xs" /> : <span>{tc("unassigned")}</span>}
                      <span>{t("nextRun")}: {formatDateTime(campaign.nextRunAt, locale)}</span>
                    </div>
                  </section>
                ))}
              </div>
            )}
          </section>
        }
        facts={
          <RecordCard title={t("sourceHealth")}>
            {sourceHealth.length === 0 ? (
              <div className="px-5 py-4">
                <EmptyState bare headingLevel={3} title={t("noSources")} hint={t("noSourcesHint")} />
              </div>
            ) : (
              <ul className="divide-y divide-border/60">
                {sourceHealth.map(({ policy, state }) => (
                  <li key={policy.sourceType} className="px-5 py-3">
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-sm font-medium">{policy.displayName}</span>
                      <Badge tone={state.healthStatus === "healthy" ? "good" : state.healthStatus === "cooldown" ? "serious" : "warning"}>{state.healthStatus}</Badge>
                    </div>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {policy.collectionMethod.replaceAll("_", " ")} · {policy.retentionDays}d retention · {policy.perRunRequestLimit}/run · {policy.dailyRequestLimit}/day
                    </p>
                    {state.cooldownUntil ? <p className="mt-1 text-xs font-medium text-danger-700">Cooldown until {formatDateTime(state.cooldownUntil, locale)}</p> : null}
                  </li>
                ))}
              </ul>
            )}
          </RecordCard>
        }
        history={
          <section className="fx-card flex flex-col overflow-hidden">
            <CardHead title={t("recentRuns")}>
              <ListFilterBar className="">
                {/* The campaign tiles above filter the same URL, so their choice has
                    to ride through this form or a run filter would reset it. */}
                {enabledOnly ? <input type="hidden" name="enabled" value="1" /> : null}
                {dryRunOnly ? <input type="hidden" name="dry_run" value="1" /> : null}
                <FilterMenu
                  facets={[
                    {
                      name: "run_campaign",
                      label: t("runCampaign"),
                      anyLabel: t("allCampaigns"),
                      options: campaigns.map(({ campaign }) => ({ value: campaign.id, label: campaign.name })),
                    },
                    {
                      name: "run_status",
                      label: t("runStatus"),
                      anyLabel: t("anyRunStatus"),
                      options: ACQUISITION_RUN_STATUSES.map((s) => ({ value: s, label: s })),
                    },
                  ]}
                  defaultValue={{ run_campaign: runCampaign ?? "", run_status: runStatus ?? "" }}
                  submitOnChange
                  label={tc("filter")}
                  clearLabel={tc("clearFilters")}
                />
              </ListFilterBar>
            </CardHead>

            {/* What the runs under the filter did, as four numbers and a bar. */}
            <dl className="grid grid-cols-2 border-b border-border lg:grid-cols-4">
              <RunStat icon={Activity} label={t("stats.runs")} hint={runsFiltered ? t("stats.filtered") : t("stats.allTime")}>
                {summary.runs.toLocaleString("en-GB")}
              </RunStat>
              <RunStat
                icon={Radar}
                label={t("stats.collected")}
                hint={t("stats.trendHint", { count: Math.min(summary.runs, TREND_RUNS) })}
                extra={summary.trend.length > 1 ? <FluidSpark values={summary.trend} tone="success" label={`${t("stats.collected")} trend`} /> : null}
              >
                {summary.inserted.toLocaleString("en-GB")}
              </RunStat>
              <RunStat icon={CircleCheck} label={t("stats.succeeded")} hint={t("stats.failedHint", { count: summary.failed })} tone={successRate !== null && successRate < 70 ? "serious" : undefined}>
                {successRate === null ? "—" : `${successRate}%`}
              </RunStat>
              <RunStat icon={Gauge} label={t("stats.requests")} hint={t("stats.budgetHint", { count: summary.estimatedRequests })} tone={summary.requests > summary.estimatedRequests ? "warning" : undefined}>
                {summary.requests.toLocaleString("en-GB")}
              </RunStat>
            </dl>
            {summary.runs > 0 ? (
              <div className="border-b border-border px-5 py-4">
                <p className="mb-3 text-xs text-muted-foreground">{t("outcome.title")}</p>
                <FluidStackBar parts={outcomeParts} emptyLabel={<p className="text-xs text-muted-foreground">{t("noOutcome")}</p>} />
              </div>
            ) : null}
            {runsFiltered ? (
              <p className="border-b border-border/60 px-5 py-2.5 text-xs text-muted-foreground tabular-nums">
                {t("runsMatched", { shown: runs.rows.length, total: runs.total })}
              </p>
            ) : null}

            {runs.rows.length === 0 ? (
              <div className="px-5 py-6">
                {runsFiltered ? (
                  <EmptyState
                    filtered
                    title={tc("noMatches")}
                    hint={t("noRunMatches")}
                    action={<LinkButton href={tileHref({ enabled: enabledOnly, dryRun: dryRunOnly })}>{tc("clearFilters")}</LinkButton>}
                  />
                ) : (
                  <EmptyState fox="listen" title={t("noRuns")} hint={t("noRunsHint")} />
                )}
              </div>
            ) : (
              <ul className="divide-y divide-border/60">
                {runs.rows.map(({ run, campaignName }) => {
                  const overBudget =
                    run.estimatedRequestCount > 0 && run.actualRequestCount > run.estimatedRequestCount;
                  return (
                    <li
                      key={run.id}
                      // Stacks below `sm` rather than scrolling sideways: the six
                      // columns it replaces sat behind a 720px min-width, so on a
                      // phone half of every run was off-screen.
                      className="grid gap-3 px-5 py-3.5 sm:grid-cols-[minmax(0,1fr)_260px] sm:items-center sm:gap-6"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <Link
                            href={hrefWith("/acquisition/campaigns", {
                              enabled: enabledOnly ? "1" : undefined,
                              dry_run: dryRunOnly ? "1" : undefined,
                              run_campaign: run.campaignId,
                              run_status: runStatus,
                            })}
                            className="truncate text-sm font-medium text-foreground hover:text-accent-700"
                          >
                            {campaignName}
                          </Link>
                          <Badge tone={RUN_TONE[run.status]}>{run.status}</Badge>
                          {run.reconciledLate ? <Badge tone="warning">{t("reconciledLate")}</Badge> : null}
                        </div>
                        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                          <span title={formatDateTime(run.startedAt, locale)}>{timeAgo(run.startedAt, locale)}</span>
                          <span>
                            {run.deliveryState} · {run.acknowledgedBatchCount}/{run.expectedBatchCount ?? "?"}{" "}
                            {t("batches")}
                          </span>
                          <span className={overBudget ? "font-semibold text-danger-600" : undefined}>
                            {t("requestsOf", {
                              actual: run.actualRequestCount,
                              estimated: run.estimatedRequestCount || "?",
                            })}
                          </span>
                          <span className="truncate">
                            {run.workerId}
                            {run.workerVersion ? ` · v${run.workerVersion}` : ""}
                            {run.spoolDepth > 0 ? ` · ${t("spool", { count: run.spoolDepth })}` : ""}
                          </span>
                        </div>
                      </div>
                      {/* Four numbers in a sentence, once per run, is twenty rows
                          nobody can compare. The legend keeps every figure. */}
                      <FluidStackBar
                        height="sm"
                        emptyLabel={<p className="text-xs text-muted-foreground">{t("noOutcome")}</p>}
                        parts={[
                          { key: "inserted", label: t("outcome.inserted"), value: run.insertedCount, tone: "success" },
                          { key: "updated", label: t("outcome.updated"), value: run.updatedCount, tone: "accent" },
                          { key: "duplicate", label: t("outcome.duplicate"), value: run.duplicateCount, tone: "neutral" },
                          { key: "invalid", label: t("outcome.invalid"), value: run.invalidCount, tone: "danger" },
                        ]}
                      />
                    </li>
                  );
                })}
              </ul>
            )}
            <div className="mt-auto border-t border-border/60 px-5 py-1.5 empty:hidden">
              <Pager
                path="/acquisition/campaigns"
                param="runs"
                page={runsPage}
                pageSize={RUNS_PAGE_SIZE}
                total={runs.total}
                shown={runs.rows.length}
              />
            </div>
          </section>
        }
      />
    </div>
  );
}

/** One of a campaign's three settings, in a cell of the card's ruled row. */
function CampaignFact({ icon: Icon, label, children }: { icon: LucideIcon; label: string; children: ReactNode }) {
  return (
    <div className="min-w-0 border-b border-border/60 px-5 py-3 last:border-b-0 sm:border-r sm:border-b-0 sm:last:border-r-0">
      <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Icon size={13} className="shrink-0 text-[var(--fx-accent-ink)]" aria-hidden />
        {label}
      </dt>
      <dd className="mt-1 line-clamp-2 text-sm font-medium">{children}</dd>
    </div>
  );
}

/** One figure of the runs card: the label, the number and a line of context, as a strip tile. */
function RunStat({
  icon: Icon,
  label,
  hint,
  tone,
  extra,
  children,
}: {
  icon: LucideIcon;
  label: string;
  hint: ReactNode;
  tone?: "serious" | "warning";
  extra?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="min-w-0 border-border px-5 py-3.5 [&:nth-child(odd)]:border-r lg:border-r lg:last:border-r-0 max-lg:[&:nth-child(-n+2)]:border-b">
      <dt className="flex items-center gap-2 text-xs text-muted-foreground">
        <Icon size={15} className="shrink-0 text-[var(--fx-accent-ink)]" aria-hidden />
        {label}
      </dt>
      <dd className={cx("mt-2 truncate text-xl font-semibold tracking-tight tabular-nums", tone === "serious" && "text-danger-700", tone === "warning" && "text-warning-700")}>
        {children}
      </dd>
      <dd className="mt-0.5 truncate text-xs text-muted-foreground">{hint}</dd>
      {extra ? <dd className="mt-2">{extra}</dd> : null}
    </div>
  );
}
