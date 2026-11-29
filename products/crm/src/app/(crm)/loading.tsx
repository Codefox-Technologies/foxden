"use client";

import { Fragment, type ReactNode } from "react";
import { Loading, Skeleton } from "@brand/react/Skeleton";
import { PageHeadSkeleton } from "@/components/skeletons";
import { SkeletonWords } from "@/components/skeleton-words";
import { useWorkspaceLayouts } from "@/components/workspace-layouts";
import { isOverviewWidget, overviewCardShown, overviewOrder, overviewRuns, overviewSpan, OVERVIEW_CARDS_OFF_DEFAULT, type OverviewCardKey, type OverviewLayout, type OverviewSlot, type OverviewWidgetKey } from "@/modules/settings/overview-cards";
import { BOOKED_NOTE, MEETINGS_NOTE, OUTREACH_GRID, touchesNote } from "./overview-shared";
import { OverviewWidgetSkeleton } from "./overview-board";

/** The Overview's own shape while its reporting queries load, section by
 * section, so nothing jumps when it arrives (Dorian): the cards the
 * person signed in sees, in their order, under the same part headings
 * (`overviewRuns`, as the page groups them), each widget in its own boxes;
 * the CRM's layout hands their layout down, so this fetches nothing (Corwin).
 * Data decides some heights (how many tasks, a meeting nobody
 * marked), and there the usual case is drawn. */

const range = (n: number) => Array.from({ length: n }, (_, i) => i);

/** A line box of the real text's height, the bar centred in it. */
const Line = ({ height, children }: { height: number; children: ReactNode }) => (
  <div className="flex items-center" style={{ height }}>{children}</div>
);

/** Static words the page prints, as bars that wrap exactly as the words do. */
const Words = ({ className, children }: { className: string; children: string }) => (
  <p className={className} aria-hidden>
    <span className="fx-skel text-transparent" style={{ display: "inline", height: "auto", boxDecorationBreak: "clone", WebkitBoxDecorationBreak: "clone" }}>{children}</span>
  </p>
);

/**
 * A part's head on its rule, in the page's classes: the name with its line
 * beside it as their words in outline, so the line wraps where the page's does
 * (to three rows on a phone), and on the first In these dates the dates'
 * controls. The dates are the period's, which the skeleton stands in for with
 * a week's.
 */
const PartHead = ({ part, controls = false }: { part: string; controls?: boolean }) => part === "In these dates" ? (
  <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-border pb-2">
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-0.5">
      <div className="text-xl font-semibold tracking-tight"><SkeletonWords>In these dates</SkeletonWords></div>
      <p className="flex items-center gap-1.5 text-xs"><Skeleton width={14} height={14} style={{ flex: "none" }} />
        <span><SkeletonWords>13 Oct to 19 Oct · Counted at every stage reached in these dates, so a booked meeting that sat counts as both.</SkeletonWords></span></p>
    </div>
    {controls && <div className="flex flex-wrap gap-2"><Skeleton width={314} height={40} style={{ maxWidth: "100%" }} /><Skeleton width={171} height={40} /></div>}
  </div>
) : (
  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 border-b border-border pb-2">
    <div className="text-xl font-semibold tracking-tight"><SkeletonWords>To date</SkeletonWords></div>
    <p className="text-xs"><SkeletonWords>The pipeline as it stands now, and every stage leads have reached since 29 Jul 2026. The dates do not change these numbers.</SkeletonWords></p>
  </div>
);

/** A widget's own name over it (`text-lg`), with the line or link beside it. */
const WidgetTitle = ({ width = 180, aside }: { width?: number; aside?: number }) => (
  <div className="mb-4 flex items-center justify-between gap-3">
    <Line height={30}><Skeleton width={width} height={18} /></Line>
    {aside ? <Skeleton width={aside} height={12} /> : null}
  </div>
);

/** One tile of Meetings, Outreach or Pipeline movement: the label, the figure, its hint, and the stretch before under it. */
const Tile = ({ before = false }: { before?: boolean }) => (
  <>
    <div className={before ? "p-4 pb-2" : "p-4"}>
      <Line height={24}><Skeleton width="60%" height={14} /></Line>
      <div className="mt-3"><Line height={32}><Skeleton width={64} height={24} /></Line></div>
      <div className="mt-1.5"><Line height={20}><Skeleton width="75%" height={12} /></Line></div>
    </div>
    {before ? <div className="px-4 pb-4"><Line height={20}><Skeleton width={90} height={12} /></Line></div> : null}
  </>
);

/** A Leads card (`LeadInventory`): the head, three columns of stages, then the note and the link. To date each stage says where its leads are now. */
const LeadCard = ({ toDate }: { toDate: boolean }) => (
  <div className="fx-card overflow-hidden">
    <div className="flex flex-wrap items-center justify-between gap-3 px-5 pt-4 pb-3">
      <Line height={32}><Skeleton width={toDate ? 220 : 300} height={20} /></Line>
      <Skeleton width={290} height={32} style={{ maxWidth: "100%" }} />
    </div>
    <div className="grid grid-cols-2 gap-x-5 gap-y-1 px-3 pb-2 md:grid-cols-3 md:gap-x-7">
      {range(9).map((i) => <div key={i}>
        <div className="px-2 py-2">
          <Line height={27}><Skeleton height={14} /></Line>
          <Skeleton height={4} className="mt-2.5" />
        </div>
        {/* Contacted, third on the first row, also counts the leads that moved back, which runs its line to two. */}
        {toDate && <div className="flex flex-col justify-center gap-2 px-2 pb-1" style={{ height: i === 2 ? 44 : 24 }}>
          <Skeleton width="80%" height={12} />{i === 2 && <Skeleton width="35%" height={12} />}
        </div>}
      </div>)}
    </div>
    <div className={toDate ? "px-5 pt-2 pb-4" : "flex items-center justify-between gap-3 px-5 pt-2 pb-4"}>
      {toDate
        ? <><div className="flex h-10 flex-col justify-center gap-2"><Skeleton width="90%" height={12} /><Skeleton width="40%" height={12} /></div>
          <div className="mt-3"><Line height={20}><Skeleton width={105} height={12} /></Line></div></>
        : <><Line height={20}><Skeleton width={420} height={12} style={{ maxWidth: "100%" }} /></Line><Skeleton width={105} height={12} /></>}
    </div>
  </div>
);

/** The Overview's widgets, each in the boxes its component draws. */
function Widget({ name, shows }: { name: OverviewWidgetKey; shows: (card: OverviewCardKey) => boolean }) {
  switch (name) {
    // The calling targets: today, this week and today's net-new leads, then the target's button.
    case "callTargets": return <div className="fx-card grid divide-y divide-border overflow-hidden border-t-2 border-t-[var(--fx-accent)] sm:grid-cols-[1fr_1fr_1fr_auto] sm:divide-x sm:divide-y-0">
      <div className="px-5 py-3"><Line height={27}><Skeleton width="80%" height={14} /></Line><Skeleton height={6} className="mt-2" /></div>
      {/* The week's count wraps under its label in a quarter of the row (beside it on a phone) and carries two lines of how the target is made. */}
      <div className="px-5 py-3">
        <Line height={27}><Skeleton width="70%" height={14} /></Line>
        <div className="max-sm:hidden"><Line height={28}><Skeleton width={80} height={16} /></Line></div>
        <Skeleton height={6} className="mt-2" />
        <div className="mt-1.5 space-y-2 py-1"><Skeleton width="90%" height={12} /><Skeleton width="40%" height={12} /></div>
      </div>
      <div className="px-5 py-3"><Line height={27}><Skeleton width="80%" height={14} /></Line><div className="mt-1.5"><Line height={20}><Skeleton width="45%" height={12} /></Line></div></div>
      <div className="flex items-center px-5 py-3"><Skeleton width={114} height="var(--fx-control-h)" /></div>
    </div>;
    // Qualified pipeline: the three value cards, then a pipeline's stage row.
    case "pipelineNow": return <div>
      <WidgetTitle aside={130} />
      <div className="grid gap-3 md:grid-cols-3">{range(3).map((i) => <div key={i} className="fx-card p-5">
        <Line height={24}><Skeleton width="55%" height={14} /></Line>
        <div className="mt-3 space-y-2"><Skeleton width="60%" height={14} /><Skeleton width="40%" height={10} /></div>
        <div className="mt-2"><Line height={20}><Skeleton width="75%" height={12} /></Line></div>
      </div>)}</div>
      <div className="fx-card mt-4 overflow-hidden">
        <div className="flex items-center justify-between border-b border-border px-5 py-4"><Line height={24}><Skeleton width={150} height={16} /></Line><Skeleton width={100} height={12} /></div>
        <div className="grid grid-cols-2 gap-4 p-5 lg:grid-cols-5">{range(5).map((i) => <Skeleton key={i} height={148} />)}</div>
      </div>
    </div>;
    case "leadsToDate": return <LeadCard toDate />;
    case "leadProgress": return <LeadCard toDate={false} />;
    // Meetings: four tiles with the stretch before, the line that adds them up, then the note.
    case "meetings": return <div>
      <WidgetTitle width={100} />
      <div className="fx-card overflow-hidden border-t-2 border-t-[var(--fx-accent)]">
        <div className="grid grid-cols-2 lg:grid-cols-4">{range(4).map((i) => <div key={i} className="min-w-0 lg:border-r lg:last:border-r-0"><Tile before /></div>)}</div>
        <div className="border-t border-border px-4 py-3"><Line height={20}><Skeleton width={360} height={12} style={{ maxWidth: "100%" }} /></Line></div>
      </div>
      <Words className="mt-3 text-xs">{MEETINGS_NOTE}</Words>
    </div>;
    case "outreach": {
      // The tiles `OutreachSection` draws for these cards, on its grid; net-new leads carries the stretch before.
      const tiles = [shows("outreachAttempts"), true, true, "before", shows("connectRate"), shows("talkTime"), shows("avgCall"), true, true].filter(Boolean);
      const [grid, lastSpan] = OUTREACH_GRID[tiles.length] ?? OUTREACH_GRID[8]!;
      const people = shows("outreachPeople"), perDay = shows("outreachPerDay"), touches = shows("touchesBySide");
      return <div>
        <WidgetTitle width={100} aside={70} />
        <div className="fx-card overflow-hidden border-t-2 border-t-[var(--fx-accent)]">
          <div className={`-mr-px -mb-px grid grid-cols-2 ${grid}`}>{tiles.map((tile, i) => <div key={i} className={`min-w-0 border-r border-b border-border ${lastSpan}`}><Tile before={tile === "before"} /></div>)}</div>
        </div>
        {(touches || people || perDay) && <div className={`mt-4 grid gap-4 ${touches && (people || perDay) ? "lg:grid-cols-2" : ""}`}>
          {touches && <div className="fx-card overflow-hidden">
            <div className="border-b border-border px-5 py-3"><Line height={24}><Skeleton width={140} height={14} /></Line><div className="mt-0.5"><Line height={20}><Skeleton width={260} height={12} style={{ maxWidth: "100%" }} /></Line></div></div>
            <div className="flex h-9 items-center justify-end gap-6 px-5"><Skeleton width={260} height={10} style={{ maxWidth: "70%" }} /></div>
            <div className="divide-y divide-border">{range(shows("linkedin") ? 3 : 2).map((i) => <div key={i} className="flex h-11 items-center justify-between gap-6 px-5"><Skeleton width={60} height={14} /><Skeleton width={240} height={14} style={{ maxWidth: "60%" }} /></div>)}</div>
            <Words className="border-t border-border px-5 py-3 text-xs">{touchesNote("day", "calls and emails")}</Words>
          </div>}
          {(people || perDay) && <div className="fx-card overflow-hidden">
            {people && <div className={`grid grid-cols-2 ${perDay ? "border-b border-border" : ""}`}>{range(2).map((i) => <div key={i} className={i ? "p-4" : "border-r border-border p-4"}>
              <Line height={24}><Skeleton width="60%" height={14} /></Line>
              <div className="mt-3"><Line height={32}><Skeleton width={48} height={24} /></Line></div>
              <div className="mt-1.5"><Line height={20}><Skeleton width="80%" height={12} /></Line></div>
              {i === 0 && <div className="mt-1"><Line height={20}><Skeleton width="90%" height={12} /></Line></div>}
            </div>)}</div>}
            {perDay && <div className="px-5 py-4">
              <div className="mb-3 flex flex-col justify-center gap-2" style={{ height: 40 }}><Skeleton width="95%" height={12} /><Skeleton width="20%" height={12} /></div>
              {/* The columns, 88px, and the day under each. */}
              <Skeleton height={88} />
              <div className="mt-1"><Line height={15}><Skeleton height={10} /></Line></div>
            </div>}
          </div>}
        </div>}
        {people && <Words className="mt-2 text-xs">{BOOKED_NOTE}</Words>}
      </div>;
    }
    // Pipeline movement: one pipeline's four tiles and its stages, then the NDAs.
    case "pipelineMovement": return <div>
      <WidgetTitle width={170} aside={130} />
      <div className="fx-card overflow-hidden border-t-2 border-t-[var(--fx-accent)]">
        <div className="border-b border-border px-5 py-4"><Line height={24}><Skeleton width={140} height={14} /></Line></div>
        {/* Fell off carries a line of where they fell off, which sets the row. */}
        <div className="grid grid-cols-2 border-b border-border lg:grid-cols-4">{range(4).map((i) => <div key={i} className="min-w-0 p-4 lg:border-r lg:last:border-r-0">
          <Line height={24}><Skeleton width="50%" height={14} /></Line>
          <div className="mt-3"><Line height={32}><Skeleton width={40} height={24} /></Line></div>
          <div className="mt-1.5"><Line height={20}><Skeleton width="60%" height={12} /></Line></div>
          <div className="mt-1"><Line height={20}>{i === 3 && <Skeleton width="55%" height={12} />}</Line></div>
        </div>)}</div>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:flex">{range(5).map((i) => <div key={i} className="min-w-0 flex-1 px-5 py-4">
          <div className="lg:h-10"><Line height={20}><Skeleton width="70%" height={14} /></Line></div>
          <div className="mt-2"><Line height={32}><Skeleton width={40} height={24} /></Line></div>
        </div>)}</div>
      </div>
      <div className="mt-3"><Line height={24}><Skeleton width={360} height={14} style={{ maxWidth: "100%" }} /></Line></div>
    </div>;
    // Next commitments: the head, the three counts, then the five earliest tasks, each under its record, and the line under them.
    case "commitments": return <div>
      <WidgetTitle width={120} aside={110} />
      <div className="mb-4"><Line height={20}><Skeleton width={260} height={12} /></Line></div>
      <div className="space-y-4">{range(5).map((i) => <div key={i} className="fx-card overflow-hidden">
        <div className="flex h-[57px] items-center justify-between gap-3 border-b border-border px-5"><Skeleton width={220} height={16} /><Skeleton width={140} height={12} /></div>
        <div className="flex h-[54px] items-center gap-3 px-5"><Skeleton width={20} height={20} pill /><Skeleton width="45%" height={14} /></div>
      </div>)}</div>
      <div className="mt-3"><Line height={20}><Skeleton width={300} height={12} /></Line></div>
    </div>;
  }
}

export default function OverviewLoading() {
  // Outside the CRM's layout (a test) the team's starting layout of a fresh instance.
  const layout: OverviewLayout = useWorkspaceLayouts()?.overview ?? { order: overviewOrder([]), off: OVERVIEW_CARDS_OFF_DEFAULT, widgets: [] };
  const shows = (card: OverviewCardKey) => overviewCardShown(layout.off, card);
  // Each run's places on the board's twelve columns; a dashboard widget somebody put here as its own card (Corwin).
  const places = (keys: OverviewSlot[]) => <div className="grid grid-cols-12 items-start gap-4">{keys.map((key) => {
    const widget = layout.widgets.find((w) => w.id === key);
    return <div key={key} className={`min-w-0 ${overviewSpan(key, layout.widgets)}`}>
      {isOverviewWidget(key) ? <Widget name={key} shows={shows} /> : widget ? <OverviewWidgetSkeleton widget={widget} /> : null}
    </div>;
  })}</div>;
  return <Loading>
    <div className="mx-auto w-full max-w-[1360px] space-y-5">
      <PageHeadSkeleton composition="overview" title={108} description={226} actions={[[140, "calc(var(--fx-control-h) + 2px)"], 111, 76]} />
      {overviewRuns(layout).map((run) => <Fragment key={run.id}>
        {run.part ? <div className="space-y-4">
          <PartHead part={run.part} controls={run.part === "In these dates" && run.nth === 0} />
          {places(run.keys)}
        </div> : places(run.keys)}
      </Fragment>)}
    </div>
  </Loading>;
}
