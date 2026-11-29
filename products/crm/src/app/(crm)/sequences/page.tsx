import { sql as dsql } from "drizzle-orm";
import { getTranslations } from "next-intl/server";
import { CircleCheck, Info, ListOrdered, OctagonX, Pencil, Plus, Send, Users, Workflow } from "lucide-react";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { businessHours, businessTimeZone, businessWeek, features } from "@/config/env";
import { weekInWords } from "../settings/working-hours";
import { brands, sequenceEnrollments } from "@/db/schema";
import { enumParam, hrefWith, textParam } from "@codefox/shared/list/params.ts";
import { listSequencesWithSteps } from "@/modules/sequences/service";
import { listTemplates } from "@/modules/messaging/templates";
import { Popup } from "@/components/popup";
import { SequenceEditor } from "./sequence-editor";
import { Badge, LinkButton } from "@/components/ui";
import { EmptyState, PageHeader } from "@brand/react/feedback";
import { ListFilterBar } from "@/components/list-filter-bar";
import { FilterMenu } from "@brand/react/Filter";
import { SegmentedLinks } from "@brand/react/SegmentedLinks";
import { MetricStrip } from "@/components/record/parts";
import { ChartTips, SplitBar, ValueBars } from "../dashboard/viz";
import { HeadBand } from "@brand/react/Frame";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sequences" };

const LIVE = ["active", "paused"] as const;

export default async function SequencesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireUser();
  const t = await getTranslations("sequences");
  const tc = await getTranslations("common");
  const params = await searchParams;
  const brandFilter = textParam(params.brand);
  const liveFilter = enumParam(params.live, LIVE);
  // Edit mode (PROC-15): an admin makes and changes sequences on this page.
  const editing = user.role === "admin" && params.edit === "1";

  const [seqs, brandRows, templates, enrollmentStats] = await Promise.all([
    listSequencesWithSteps(db),
    db.select().from(brands),
    editing ? listTemplates(db) : Promise.resolve([]),
    // One grouped pass carries all three panels: the status mix, how far each
    // enrolment got (`current_step` is how many steps have already sent), and
    // why the stopped ones stopped. `stop_reason` has been captured since the
    // module shipped and was shown nowhere.
    db
      .select({
        sequenceId: sequenceEnrollments.sequenceId,
        status: sequenceEnrollments.status,
        currentStep: sequenceEnrollments.currentStep,
        stopReason: sequenceEnrollments.stopReason,
        count: dsql<number>`count(*)::int`,
      })
      .from(sequenceEnrollments)
      .groupBy(
        sequenceEnrollments.sequenceId,
        sequenceEnrollments.status,
        sequenceEnrollments.currentStep,
        sequenceEnrollments.stopReason,
      ),
  ]);

  const brandName = new Map(brandRows.map((b) => [b.id, b.name]));
  const brandOptions = brandRows.map((b) => ({ id: b.id, name: b.name }));
  const templateOptions = templates.map((tpl) => ({ brandId: tpl.brandId, slug: tpl.slug, name: tpl.name }));

  const byStatus = (sequenceId: string, status: string) =>
    enrollmentStats
      .filter((s) => s.sequenceId === sequenceId && s.status === status)
      .reduce((total, s) => total + s.count, 0);

  /** Enrolments of this sequence that have had at least `step` steps sent. */
  const reached = (sequenceId: string, step: number) =>
    enrollmentStats
      .filter((s) => s.sequenceId === sequenceId && s.currentStep >= step)
      .reduce((total, s) => total + s.count, 0);

  // The state is the tabs and the brand the Filter menu, as on the other
  // lists, so a tab counts the sequences of the brand picked.
  const ofBrand = seqs.filter((seq) => !brandFilter || seq.brandId === brandFilter);
  const shown = ofBrand.filter((seq) => !liveFilter || (liveFilter === "active") === seq.isActive);
  const filtered = Boolean(brandFilter || liveFilter);

  // The tiles answer for the sequences on screen, not for the instance. A tile
  // counting every brand above a list filtered to one is two answers on one
  // screen — the rule the contacts and companies lists state in their own
  // comments, and the one page that had kept the old shape.
  const shownIds = new Set(shown.map((seq) => seq.id));
  const scoped = enrollmentStats.filter((s) => shownIds.has(s.sequenceId));
  const totals = {
    active: scoped.filter((s) => s.status === "active").reduce((a, s) => a + s.count, 0),
    completed: scoped.filter((s) => s.status === "completed").reduce((a, s) => a + s.count, 0),
    stopped: scoped.filter((s) => s.status === "stopped").reduce((a, s) => a + s.count, 0),
  };
  // Of the enrolments that have finished one way or the other. Counting the
  // still-running ones as "not stopped" would flatter a sequence that has only
  // just been switched on.
  const finished = totals.completed + totals.stopped;
  const stopRate = finished > 0 ? Math.round((totals.stopped / finished) * 100) : null;

  return (
    // The Leads list's shape (Corwin: Sequences as the other pages, still
    // hidden by `pages_off`): heading, the figures as a strip, the Filter menu,
    // the state as tabs with counts, a results line, then one card a sequence.
    // Sequences send email: their bars wear email's blue.
    <div className="mx-auto w-full max-w-[1360px]" data-viz="emails">
      <HeadBand composition="collection">
        <PageHeader
          title={t("title")}
          description={t("subtitle", { zone: businessTimeZone(), days: weekInWords(businessWeek()), ...businessHours() })}
          actions={
            user.role === "admin" ? (
              <div className="flex flex-wrap items-center gap-2">
                {editing ? (
                  <>
                    <Popup variant="secondary" size="default" icon={<Plus className="size-4" aria-hidden />} label={t("editor.new")} title={t("editor.new")} description={t("editor.newHint")} dialogSize="lg">
                      <SequenceEditor brands={brandOptions} templates={templateOptions} />
                    </Popup>
                    <LinkButton href={hrefWith("/sequences", { brand: brandFilter, live: liveFilter })} variant="primary">{t("editor.done")}</LinkButton>
                  </>
                ) : (
                  <LinkButton href={hrefWith("/sequences", { brand: brandFilter, live: liveFilter, edit: "1" })} variant="secondary">
                    <Pencil className="size-4" aria-hidden />
                    {t("editor.edit")}
                  </LinkButton>
                )}
              </div>
            ) : null
          }
        >
          {/* Meridian: nothing said a sequence's mail would never leave this box. */}
          {features.email() ? null : <p role="status" className="fx-page-desc">{t("noEmail")}</p>}
        </PageHeader>
      </HeadBand>

      {/* The strip, the bar, the tabs and the results line whatever the
          count, as on the other lists, so the page lands in its skeleton's
          shape and a tab with nothing in it does not move the page (Corwin).
          */}
      <div className="mb-5">
        <MetricStrip
          label={t("stats.label")}
          metrics={[
            {
              key: "sequences",
              icon: Workflow,
              label: t("stats.sequences"),
              value: shown.length.toLocaleString("en-GB"),
              hint: t("stats.liveOf", { count: shown.filter((s) => s.isActive).length }),
            },
            { key: "active", icon: Send, label: t("stats.active"), value: totals.active.toLocaleString("en-GB"), hint: t("stats.activeHint") },
            { key: "completed", icon: CircleCheck, label: t("stats.completed"), value: totals.completed.toLocaleString("en-GB"), hint: t("stats.completedHint") },
            {
              key: "stopRate",
              icon: OctagonX,
              label: t("stats.stopRate"),
              value: stopRate === null ? "—" : `${stopRate}%`,
              hint: t("stats.stopRateHint", { stopped: totals.stopped, finished }),
              warn: stopRate !== null && stopRate >= 50,
            },
          ]}
        />
      </div>

      <ListFilterBar carry={["live"]}>
        <FilterMenu
          facets={[
            {
              name: "brand",
              label: t("filters.brand"),
              anyLabel: t("filters.allBrands"),
              options: brandRows.map((b) => ({ value: b.id, label: b.name })),
            },
          ]}
          defaultValue={{ brand: brandFilter ?? "" }}
          submitOnChange
          label={tc("filter")}
          clearLabel={tc("clearFilters")}
        />
      </ListFilterBar>
      <SegmentedLinks
        label={t("filters.state")}
        variant="underline"
        current="page"
        value={liveFilter ?? ""}
        href={(value) => hrefWith("/sequences", { brand: brandFilter, live: value || undefined })}
        options={[
          { value: "" as const, title: t("filters.all"), count: ofBrand.length },
          { value: "active" as const, title: t("filters.active"), count: ofBrand.filter((s) => s.isActive).length },
          { value: "paused" as const, title: t("filters.paused"), count: ofBrand.filter((s) => !s.isActive).length },
        ].map((item) => ({
          value: item.value,
          label: (
            <span className="inline-flex items-center gap-2">
              {item.title}
              <span className="text-xs font-normal tabular-nums text-muted-foreground">{item.count.toLocaleString("en-GB")}</span>
            </span>
          ),
        }))}
      />
      <div className="flex flex-wrap items-center justify-between gap-2 py-3 text-xs text-muted-foreground">
        <p>
          <strong className="font-medium text-foreground">
            {filtered ? t("matched", { shown: shown.length, total: seqs.length }) : t("count", { count: shown.length })}
          </strong>
          {` · ${brandFilter ? (brandName.get(brandFilter) ?? t("filters.brand")) : t("filters.allBrands")}`}
        </p>
      </div>

      {seqs.length === 0 ? (
        <EmptyState fox="tap" title={t("empty")} hint={t("emptyHint")} />
      ) : shown.length === 0 && liveFilter && !brandFilter ? (
        // A tab with nothing in it says what that means, not "no matches".
        <EmptyState
          filtered
          title={t(`tabEmpty.${liveFilter}`)}
          action={<LinkButton href="/sequences">{t("showAll")}</LinkButton>}
        />
      ) : shown.length === 0 ? (
        <EmptyState
          filtered
          title={tc("noMatches")}
          hint={tc("noMatchesHint")}
          action={<LinkButton href="/sequences">{tc("clearFilters")}</LinkButton>}
        />
      ) : (
        <ChartTips className="space-y-4">
          {shown.map((seq) => {
            const enrolled = byStatus(seq.id, "active");
            const completed = byStatus(seq.id, "completed");
            const stopped = byStatus(seq.id, "stopped");
            const total = enrolled + completed + stopped;
            // A stepless sequence is not a cosmetic gap: `enrollInSequence`
            // returns null when there is no first step, so it accepts nobody
            // and says nothing about it.
            const broken = seq.steps.length === 0;
            // The grouped query splits a reason across every `current_step` it
            // happened at, so it has to be folded back or the same reason is
            // drawn three times with a third of its count each.
            const stopReasons = new Map<string, number>();
            for (const row of enrollmentStats) {
              if (row.sequenceId !== seq.id || row.status !== "stopped" || !row.stopReason) continue;
              stopReasons.set(row.stopReason, (stopReasons.get(row.stopReason) ?? 0) + row.count);
            }
            // The four biggest reasons, the rest folded into one chip.
            const reasons = [...stopReasons].sort((a, b) => b[1] - a[1]);
            const reasonTotal = reasons.reduce((n, [, count]) => n + count, 0);
            const rest = reasons.slice(4);

            return (
              <section key={seq.id} aria-label={seq.name} className="fx-card overflow-hidden">
                <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2 border-b border-border px-5 py-3.5">
                  <div className="min-w-0">
                    <h2 className="text-base font-semibold">{seq.name}</h2>
                    {seq.description ? <p className="mt-0.5 text-xs text-muted-foreground">{seq.description}</p> : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone="outline">{brandName.get(seq.brandId) ?? "—"}</Badge>
                    {/* A card cannot claim to be active when it structurally
                        cannot run, so a stepless sequence reads as a warning
                        whatever its flag says. */}
                    {seq.isActive ? (
                      <Badge tone={broken ? "warning" : "good"}>{tc("active")}</Badge>
                    ) : (
                      <Badge tone="neutral">{tc("paused")}</Badge>
                    )}
                    {broken ? <Badge tone="serious">{t("noSteps")}</Badge> : null}
                    {editing ? (
                      <Popup variant="icon" icon={<Pencil className="size-4" aria-hidden />} ariaLabel={t("editor.editOne", { name: seq.name })} title={t("editor.editOne", { name: seq.name })} description={t("editor.editHint")} dialogSize="lg">
                        <SequenceEditor
                          sequence={{
                            id: seq.id,
                            brandId: seq.brandId,
                            name: seq.name,
                            description: seq.description,
                            isActive: seq.isActive,
                            steps: seq.steps.map((st) => ({ templateSlug: st.templateSlug, delayBusinessDays: st.delayBusinessDays })),
                          }}
                          brands={brandOptions}
                          templates={templateOptions}
                        />
                      </Popup>
                    ) : null}
                  </div>
                </div>

                <div className="grid lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
                  <div className="min-w-0 border-b border-border px-5 py-4 lg:border-r lg:border-b-0">
                    <h3 className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
                      <ListOrdered size={15} className="shrink-0 text-[var(--fx-accent-ink)]" aria-hidden />
                      {t("steps")}
                    </h3>
                    {broken ? (
                      <div className="rounded-xl border border-border border-l-2 border-l-[var(--fx-warn)] px-4 py-3">
                        <p className="text-sm font-medium">{t("noStepsTitle")}</p>
                        <p className="mt-0.5 text-xs text-muted-foreground">{t("noStepsHint")}</p>
                      </div>
                    ) : (
                      // Each rung is the enrolments that got that far, so the
                      // card answers where people fall out of the sequence —
                      // the only question this page exists to ask. Every row's
                      // grey bar is the whole enrolled cohort and the blue part
                      // is who reached that step, so the rungs narrow down the
                      // card the way a funnel does, and each says what share of
                      // the step before it kept.
                      <ValueBars
                        rows={[
                          {
                            key: "enrolled",
                            label: (
                              <span className="inline-flex items-center gap-2">
                                <span className="grid size-5 shrink-0 place-items-center rounded-full bg-secondary text-muted-foreground">
                                  <Users size={12} aria-hidden />
                                </span>
                                {t("legend.enrolled")}
                              </span>
                            ),
                            value: total,
                            valueLabel: total.toLocaleString("en-GB"),
                            meta: t("stopsShort"),
                            tip: `${total.toLocaleString("en-GB")}\n${t("legend.enrolled")}`,
                          },
                          ...seq.steps.map((step, i) => {
                            const sent = reached(seq.id, i + 1);
                            const previous = i === 0 ? total : reached(seq.id, i);
                            const delay =
                              i === 0
                                ? t("afterDays", { count: step.delayBusinessDays })
                                : t("thenDays", { count: step.delayBusinessDays });
                            return {
                              key: step.id,
                              label: (
                                <span className="inline-flex min-w-0 items-center gap-2">
                                  <span className="grid size-5 shrink-0 place-items-center rounded-full bg-[var(--fx-accent-soft)] text-[11px] font-semibold text-[var(--fx-accent-ink)] tabular-nums">
                                    {i + 1}
                                  </span>
                                  <span className="truncate">{step.templateSlug}</span>
                                </span>
                              ),
                              value: total,
                              part: sent,
                              valueLabel: sent.toLocaleString("en-GB"),
                              meta:
                                previous > 0
                                  ? `${delay} · ${t("fromPrevious", { pct: Math.round((sent / previous) * 100) })}`
                                  : delay,
                              tip: `${sent.toLocaleString("en-GB")}\n${t("stepTip", { step: i + 1, template: step.templateSlug })}`,
                            };
                          }),
                        ]}
                      />
                    )}
                  </div>

                  <div className="min-w-0 space-y-5 px-5 py-4">
                    <div>
                      <h3 className="mb-3 flex items-center gap-2 text-xs text-muted-foreground">
                        <Users size={15} className="shrink-0 text-[var(--fx-accent-ink)]" aria-hidden />
                        {t("enrollments", { count: total })}
                      </h3>
                      {total > 0 ? (
                        <SplitBar
                          label={t("enrollments", { count: total })}
                          parts={[
                            { key: "active", label: t("legend.active"), count: enrolled, tone: "focus" },
                            { key: "completed", label: t("legend.completed"), count: completed, tone: "good" },
                            { key: "stopped", label: t("legend.stopped"), count: stopped, tone: "rest" },
                          ]}
                        />
                      ) : (
                        <p className="text-sm text-muted-foreground">{t("noEnrollments")}</p>
                      )}
                    </div>
                    {reasons.length > 0 ? (
                      <div>
                        <h3 className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
                          <OctagonX size={15} className="shrink-0 text-[var(--fx-accent-ink)]" aria-hidden />
                          {t("stopReasons")}
                        </h3>
                        <ul className="flex flex-wrap gap-1.5">
                          {reasons.slice(0, 4).map(([reason, count]) => (
                            <li key={reason} className="inline-flex max-w-full min-w-0 items-center gap-2 rounded-full border border-border px-2.5 py-0.5 text-xs">
                              <span className="truncate font-medium">{reason.replaceAll("_", " ")}</span>
                              <span className="tabular-nums text-foreground">{count}</span>
                              <span className="tabular-nums text-muted-foreground">{Math.round((count / reasonTotal) * 100)}%</span>
                            </li>
                          ))}
                          {rest.length > 0 ? (
                            <li className="inline-flex items-center gap-2 px-1 py-0.5 text-xs text-muted-foreground">
                              {t("moreReasons", { count: rest.length })}
                              <span className="tabular-nums">{rest.reduce((n, [, count]) => n + count, 0)}</span>
                            </li>
                          ) : null}
                        </ul>
                      </div>
                    ) : null}
                  </div>
                </div>
              </section>
            );
          })}
          {/* Once for the page: it is the same rule for every sequence. */}
          <p className="flex items-start gap-2 text-xs text-muted-foreground">
            <Info size={14} className="mt-px shrink-0" aria-hidden />
            {t("stopsNote")}
          </p>
        </ChartTips>
      )}
    </div>
  );
}
