import type { Metadata } from "next";
import type { ReactNode } from "react";
import NextLink from "next/link";
import { hrefWith, textParam } from "@codefox/shared/list/params.ts";
import { buttonClass } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { SegmentedLinks } from "@/packages/brand/react/SegmentedLinks";
import { NoDate } from "@/components/calendar/NoDate";
import { SeriesBar } from "@/components/calendar/SeriesBar";
import { NewMenu } from "@/components/calendar/NewMenu";
import { newPostHref } from "@/components/calendar/entry";
import { NavPending } from "@/components/calendar/NavPending";
import { NetworkMark } from "@/components/moments/NetworkMarks";
import { PageBody, PageHead } from "@/components/shell/PageHead";
import { requirePageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import type { CalendarKind } from "@/lib/outward/types";
import { CALENDAR_COPY, CALENDAR_KINDS, calendarBetween, STATE_GROUP_IDS, STATE_GROUPS, type StateGroup } from "@/lib/social/calendar";
import { CALENDAR_VIEWS, countedDays, isDay, mondayOf, addDays, periodInstants, periodWords, stepDay, type CalendarView } from "@/lib/social/calendar-days";
import { calendarFaces, calendarSeries, calendarUndated, faceKey } from "@/lib/social/calendar-faces";
import { listAccounts } from "@/lib/social/accounts";
import { freeSlotsBetween } from "@/lib/social/queue";
import { NETWORKS } from "@/lib/social/networks";
import type { NetworkId } from "@/lib/social/networks/types";
import { workspaceBrand } from "@/lib/settings/workspace";
import { ListFilters } from "../campaigns/ListFilters";
import { draftGapAction, moveCalendarItemAction, saveSeriesAboutAction, useGapDraftAction, type GapDraft } from "./actions";
import { aiReady } from "@/lib/ai/client";
import { listDrafts } from "@/lib/studio/drafts";
import { seriesPosts } from "@/lib/studio/sources";
import { GapsDrawerHost, type GapAccount } from "@/components/studio/GapsDrawer";
import { discardDraftAction, pickAction } from "../studio/actions";
import { adminSighting } from "@/lib/studio/material/screen-presence";
import { getStudioSettings, materialOn, sourceStates } from "@/lib/studio/settings";
import type { SocialNetworkId } from "@/lib/db/schema/social";
import { CalendarClient, CalendarCount, type CalendarEntry } from "./CalendarClient";
import { listPlans } from "@/lib/plans/plans";

export const metadata: Metadata = { title: "Calendar" };
export const dynamic = "force-dynamic";

const today = () => new Date().toISOString().slice(0, 10);
const listOf = (raw: string | undefined) => (raw ? raw.split(",").filter(Boolean) : []);

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** The period as the head says it (the design trial's): "December 2026", "30 Nov to 6 Dec", "Thursday 3 December". */
function heading(view: CalendarView, day: string) {
  const d = new Date(`${day}T12:00:00Z`);
  if (view === "month") {
    return (
      <>
        {MONTHS[d.getUTCMonth()]} <span className="growth-cal-soft">{d.getUTCFullYear()}</span>
      </>
    );
  }
  if (view === "day") return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
  const a = new Date(`${mondayOf(day)}T12:00:00Z`);
  const b = new Date(`${addDays(mondayOf(day), 6)}T12:00:00Z`);
  return (
    <>
      {a.getUTCDate()}
      {a.getUTCMonth() !== b.getUTCMonth() ? ` ${SHORT[a.getUTCMonth()]}` : ""} <span className="growth-cal-soft">to</span> {b.getUTCDate()} {SHORT[b.getUTCMonth()]}
    </>
  );
}

/**
 * Calendar: everything that goes out, on every channel (email campaigns, and each kind that adds a `between` to its
 * outward source), by month, week or day, on the viewer's own clock (the design trial's calendar: month cards, the
 * week grid with its now-line, an agenda on a phone). The view, the day and the filters are the address's (they
 * survive a refresh and Back). A movable item drags to another day, or moves from its drawer.
 */
export default async function CalendarPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  const query = await searchParams;
  const view = (CALENDAR_VIEWS as string[]).includes(textParam(query.view) ?? "") ? (textParam(query.view) as CalendarView) : "month";
  const day = isDay(textParam(query.date)) ? textParam(query.date)! : today();
  const kinds = listOf(textParam(query.kind)).filter((k): k is CalendarKind => CALENDAR_KINDS.some((c) => c.kind === k));
  const states = listOf(textParam(query.state)).filter((s): s is StateGroup => s in STATE_GROUPS);
  const networks = listOf(textParam(query.network));
  const { from, to } = periodInstants(view, day);
  const db = getDb();
  // Plans: one plan's things alone (`?plan=`), from the live plans.
  const plans = await listPlans(db);
  const plan = plans.find((p) => p.id === textParam(query.plan))?.id;
  const [{ items, cut }, accounts, undated, series] = await Promise.all([calendarBetween(db, from, to, user, { kinds, states, networks, plan }), listAccounts(db, user), calendarUndated(db, user), calendarSeries(db)]);
  const company = accounts.filter((a) => a.whose === "company" && a.canPost);
  const [faces, free] = await Promise.all([calendarFaces(db, user, items), view === "month" ? Promise.resolve([]) : freeSlotsBetween(db, company.map((a) => ({ id: a.id, label: a.networkLabel })), from, to)]);
  const noAccounts = accounts.length === 0;
  const entries: CalendarEntry[] = items.map((i) => ({
    kind: i.kind,
    id: i.id,
    title: i.title,
    at: i.at.toISOString(),
    state: i.state,
    words: i.words,
    tone: i.tone,
    href: i.href,
    where: i.where,
    networks: i.networks ?? [],
    movable: i.movable,
    fingerprint: i.fingerprint ?? null,
    face: faces[faceKey(i)] ?? null,
    series: faces[faceKey(i)]?.series ?? null,
  }));
  const here = (change: Record<string, string | undefined>) => hrefWith("/calendar", { view, date: day, kind: kinds.join(",") || undefined, state: states.join(",") || undefined, network: networks.join(",") || undefined, plan, ...change });
  const filtered = kinds.length + states.length + networks.length + (plan ? 1 : 0) > 0;
  const brand = workspaceBrand();
  const seriesForClient = series.map((x) => ({ id: x.id, name: x.name, weekday: x.weekday, dated: x.dated }));
  // Studio-2: a series' empty weeks drafted in one go, while the studio would draft (DESIGN 4.3); the viewer's own ready
  // gap drafts mark their weeks ("A draft is ready for this week"), for that viewer alone.
  const studioOn = view === "month" && !filtered && (await aiReady("best"));
  const gapDrafts = studioOn ? await listDrafts(db, user, { state: "ready", place: "series_gap" }) : [];
  const studio = studioOn
    ? { on: true, base: here({}), ready: gapDrafts.flatMap((d) => (d.target.place === "series_gap" ? [{ seriesId: d.target.series_id, day: d.target.day }] : [])) }
    : null;
  const gapsOf = textParam(query.gaps);
  const drawerSeries = studioOn && gapsOf ? series.find((x) => x.id === gapsOf) : undefined;
  let drawer: ReactNode = null;
  if (drawerSeries) {
    const past = await seriesPosts(db, drawerSeries.id, 3);
    const newest = past[0]?.accountIds ?? [];
    const gapAccounts: GapAccount[] = accounts
      .filter((a) => newest.includes(a.id))
      .map((a) => ({ id: a.id, network: a.network as SocialNetworkId, networkLabel: a.networkLabel, handle: a.handle, displayName: a.displayName, practice: a.practice, whose: a.whose, limits: a.limits }));
    const ready: GapDraft[] = gapDrafts.flatMap((d) =>
      d.target.place === "series_gap" && d.target.series_id === drawerSeries.id && d.post
        ? [{ draftId: d.id, day: d.target.day, at: d.target.at, name: d.name, text: d.post.text, versions: Object.fromEntries(Object.entries(d.post.versions).map(([k, v]) => [k, v ?? ""])), link: d.post.link, notes: d.notes }]
        : [],
    );
    const pastNetworks = (ids: string[]) => [...new Set(accounts.filter((a) => ids.includes(a.id)).map((a) => a.network as SocialNetworkId))];
    drawer = (
      <GapsDrawerHost
        closeHref={here({})}
        series={{ id: drawerSeries.id, name: drawerSeries.name, weekday: drawerSeries.weekday, about: drawerSeries.about ?? "", dated: drawerSeries.dated }}
        past={past.map((p) => ({ text: p.text, networks: pastNetworks(p.accountIds) }))}
        accounts={gapAccounts}
        ready={ready}
        days={countedDays(view, day)}
        focus={isDay(textParam(query.gap)) ? textParam(query.gap) : null}
        draft={draftGapAction}
        use={useGapDraftAction}
        discard={discardDraftAction}
        saveAbout={saveSeriesAboutAction}
        material={await gapMaterial(db)}
      />
    );
  }

  const empty = (
    <span className="growth-stack">
      <span>{filtered ? `Nothing matches these filters ${periodWords(view, day)}.` : `Nothing goes out ${periodWords(view, day)}. Write a post, or schedule an email.`}</span>
      {noAccounts ? <span>Connect an account on Settings, Social accounts to post from here.</span> : null}
      <span className="growth-actions">
        <NextLink className={buttonClass({ variant: "secondary", size: "sm" })} href={newPostHref(day)}>
          New post
        </NextLink>
      </span>
    </span>
  );

  const nav = (
    <nav className="growth-cal-nav" aria-label="Period">
      <NextLink className={buttonClass({ variant: "secondary", size: "sm", className: "fx-btn-icon" })} href={here({ date: stepDay(view, day, -1) })} aria-label={`Previous ${view}`}>
        <Icon name="chevron-left" />
        <NavPending />
      </NextLink>
      <NextLink className={buttonClass({ variant: "secondary", size: "sm" })} href={here({ date: undefined })}>
        Today
        <NavPending />
      </NextLink>
      <NextLink className={buttonClass({ variant: "secondary", size: "sm", className: "fx-btn-icon" })} href={here({ date: stepDay(view, day, 1) })} aria-label={`Next ${view}`}>
        <Icon name="chevron-right" />
        <NavPending />
      </NextLink>
    </nav>
  );

  return (
    <>
      <PageHead
        wide
        className="growth-cal-band"
        title={heading(view, day)}
        // In words: the filter row counts what the view holds (on the reader's clock), so the head never says a second figure.
        description="Everything that goes out, on every channel, on your own clock."
        state={nav}
        actions={
          <span className="growth-cal-actions">
            <SegmentedLinks
              label="Calendar view"
              value={view}
              href={(v) => here({ view: v })}
              options={[
                { value: "month", label: "Month" },
                { value: "week", label: "Week" },
                { value: "day", label: "Day" },
              ]}
            />
            <NoDate items={undated} accent={brand?.accent ?? null} />
            <NewMenu day={day >= today() ? day : undefined} />
          </span>
        }
        band={
          <div className="growth-cal-bar">
            <ListFilters
              facets={[
                { name: "kind", label: "Kind", multiple: true, options: CALENDAR_KINDS.map((k) => ({ value: k.kind, label: k.label })) },
                ...(accounts.length
                  ? [{ name: "network", label: "Network", multiple: true, options: [...new Set(accounts.map((a) => a.network))].map((n) => ({ value: n, label: NETWORKS[n].label, icon: <NetworkMark channel={n as NetworkId} size="sm" /> })) }]
                  : []),
                { name: "state", label: "State", multiple: true, options: STATE_GROUP_IDS.map((s) => ({ value: s, label: STATE_GROUPS[s].label })) },
                ...(plans.length ? [{ name: "plan", label: "Campaign", multiple: false, options: plans.map((p) => ({ value: p.id, label: p.name })) }] : []),
              ]}
              values={{ kind: kinds.join(","), network: networks.join(","), state: states.join(","), plan: plan ?? "" }}
              matching={<CalendarCount view={view} day={day} items={entries} />}
              size="sm"
              actions={view === "month" ? <SeriesBar series={seriesForClient} entries={entries} days={countedDays(view, day)} filtered={filtered} studio={studio} /> : null}
            />
          </div>
        }
      />
      <PageBody wide className="growth-cal-body">
        {cut ? <p className="growth-muted">{CALENDAR_COPY.cut}</p> : null}
        <CalendarClient view={view} day={day} items={entries} empty={empty} move={moveCalendarItemAction} now={new Date().toISOString()} brand={{ accent: brand?.accent ?? null, logo: brand?.logoUrl ?? null }} filtered={filtered} series={seriesForClient} free={free} studio={studio} />
      </PageBody>
      {drawer}
    </>
  );
}

const TAB_OF = { calls: "call", meetings: "meeting", pages: "page" } as const;

/** What a series' weeks may be written from (DESIGN 4.3): the reachable sources, while material is on, or nothing. */
async function gapMaterial(db: ReturnType<typeof getDb>) {
  if (!materialOn()) return undefined;
  const reachable = sourceStates(await getStudioSettings(db)).filter((x) => x.connected && x.on);
  if (!reachable.length) return undefined;
  const inbox = adminSighting()?.inbox;
  return { tabs: reachable.map((x) => TAB_OF[x.source]), pick: pickAction, ...(inbox ? { inbox } : {}) };
}
