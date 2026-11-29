import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import Link from "next/link";
import { MonitorPlay, Video } from "lucide-react";
import { formatDuration } from "@codefox/shared/format";
import { originFor } from "@codefox/shared/apps/registry.ts";
import { arcticMeetingLink } from "@/lib/arctic-display";
import { db } from "@/db/client";
import { recentMeetings } from "@/modules/reporting/service";
import { getSettings } from "@/modules/settings/registry";
import { MeetingLengthSetting } from "../card-setting";
import { Card, LinkButton, NoValue, timeAgo } from "@/components/ui";
import { EmptyState } from "@brand/react/feedback";
import { buttonClass } from "@brand/react/controls";
import { FilterForm } from "@/components/filter-form";
import { FilterMenu } from "@brand/react/Filter";
import { Avatar } from "@brand/react/Avatar";
import { personHue } from "@/common/person-hue";
import { PagerLinks } from "@/components/pager-links";
import { createLeadFromMeetingAction } from "./actions";
import { CardHead } from "./report-ui";
import { ChartTips } from "./chart-tip";
import { Clock, Num, SplitBar } from "./viz";
import {
  MEET_LENGTHS,
  MEET_OUTCOMES,
  clampPage,
  datesLabel,
  hiddenParams,
  pageCount,
  reportsHref,
  type ParsedReportParams,
  type ReportParams,
} from "./params";

/**
 * Everything this tab's filter bar owns, cleared.
 *
 * As an override it is the "Clear filters" link; as a list of names it is what
 * the form must NOT also render as a hidden input, since each one is a field of
 * the form itself and a duplicate name would submit both values. `meetPage` is
 * in it because a new set of filters starts at page one.
 */
const CLEARED = {
  meetQ: undefined,
  meetLinked: undefined,
  meetPlatform: undefined,
  meetOrganizer: undefined,
  meetOutcome: undefined,
  meetLength: undefined,
  meetPage: undefined,
} satisfies Partial<ReportParams>;

const MEET_FIELDS = Object.keys(CLEARED) as Array<keyof ReportParams>;

/**
 * Meetings: every meeting Arctic recorded in the dates, searchable and paged,
 * matched to a contact or not. Recordings, not the Overview's discovery
 * meetings (booked, sat, no-show), so its numbers say "recorded". Team-wide,
 * with the organizer as one of its filters.
 */
export async function MeetingsTab({
  parsed,
  window,
  pageSize,
  now = new Date(),
}: {
  parsed: ParsedReportParams;
  window: { from: Date; to: Date };
  pageSize: number;
  now?: Date;
}) {
  const [t, tv, tc, { meetingLengthMinutes: lengths }] = await Promise.all([getTranslations("reports"), getTranslations("reports.viz"), getTranslations("common"), getSettings(db)]);
  const { meetQ, meetLinked, meetPlatform, meetOrganizer, meetOutcome, meetLength, meetPage, current } = parsed;
  const href = (overrides: Partial<ReportParams>): string => reportsHref(current, overrides);
  const arcticOrigin = originFor("recall", process.env);
  const arcticLink = (m: { arcticUrl: string | null; meetingId: string }) => arcticMeetingLink({ url: m.arcticUrl, id: m.meetingId }, arcticOrigin);

  const meetings = await recentMeetings(db, {
    ...window,
    query: meetQ || undefined,
    linked: meetLinked,
    platform: meetPlatform || undefined,
    organizer: meetOrganizer || undefined,
    outcome: meetOutcome,
    length: meetLength,
    limit: pageSize,
    offset: (meetPage - 1) * pageSize,
  });

  // A page index outlives the result it was counted against; land on the last
  // page that has rows rather than on an empty list with no pager.
  const landing = clampPage(meetPage, meetings.total, pageSize);
  if (landing !== meetPage) redirect(reportsHref(current, { meetPage: landing > 1 ? String(landing) : undefined }));

  const filtered = Boolean(meetQ || meetLinked !== undefined || meetPlatform || meetOrganizer || meetOutcome || meetLength);
  const clearHref = href(CLEARED);
  const avgMinutes = meetings.total > 0 ? Math.round(meetings.totalMinutes / meetings.total) : 0;

  return (
    <ChartTips className="space-y-6">
      <Card className="overflow-hidden">
        <CardHead icon={MonitorPlay} title={tv("meetings.title")} aside={<Clock>{datesLabel(window, now)}</Clock>} />
        <div className="space-y-5 px-5 py-5">
          {/* What the dates recorded, in a sentence; Not linked opens as the list's filter. */}
          <p className="text-[15px] leading-relaxed">
            {meetings.total === 0 ? t("meetingsNoneYet") : tv.rich("meetings.summary", {
              count: meetings.total,
              // Whole minutes: the seconds on a meeting are when the bot left the call.
              time: formatDuration(meetings.totalMinutes * 60, { minutes: true }),
              avg: avgMinutes,
              b: (chunks) => <strong className="font-semibold tabular-nums">{chunks}</strong>,
            })}{" "}
            {meetings.unlinkedCount > 0 ? tv.rich("meetings.unlinked", {
              count: meetings.unlinkedCount,
              b: (chunks) => <Num href={href({ meetLinked: meetLinked === false ? undefined : "0" })}>{chunks}</Num>,
            }) : null}
          </p>
          <div className="grid gap-6 lg:grid-cols-2">
            {/* Drawn over every meeting in the dates with no filter applied, the
                platform one included, so every platform stays there to pick. A
                part is the filter; pressing the lit one clears it. */}
            <div>
              <h3 className="mb-3 flex items-baseline justify-between gap-2 text-sm font-semibold">
                {t("meetingsByPlatform")}<span className="text-xs font-normal text-muted-foreground">{t("meetingsByPlatformAside")}</span>
              </h3>
              {meetings.byPlatform.length > 0 ? (
                <SplitBar
                  label={t("meetingsByPlatform")}
                  parts={meetings.byPlatform.map((p) => ({
                    key: p.platform,
                    label: p.platform.charAt(0).toUpperCase() + p.platform.slice(1),
                    count: p.count,
                    tone: "focus",
                    href: href({ meetPlatform: p.platform === meetPlatform ? undefined : p.platform }),
                    selected: meetPlatform ? p.platform === meetPlatform : undefined,
                  }))}
                />
              ) : (
                <p className="text-sm text-muted-foreground">{t("meetingsNoPlatforms")}</p>
              )}
            </div>
            <div>
              <h3 className="mb-3 text-sm font-semibold">{tv("meetings.matchTitle")}</h3>
              <SplitBar
                label={tv("meetings.matchTitle")}
                parts={[
                  { key: "1", label: t("meetingsLinkedYes"), count: meetings.linkedCount, tone: "focus", href: href({ meetLinked: meetLinked === true ? undefined : "1" }), selected: meetLinked === undefined ? undefined : meetLinked },
                  { key: "0", label: t("meetingsLinkedNo"), count: meetings.unlinkedCount, tone: "rest", href: href({ meetLinked: meetLinked === false ? undefined : "0" }), selected: meetLinked === undefined ? undefined : !meetLinked },
                ]}
              />
            </div>
          </div>
        </div>
      </Card>

      <Card className="overflow-hidden">
        <CardHead
          icon={Video}
          title={<>{t("meetingsTitle")}<span className="text-sm font-normal text-muted-foreground tabular-nums">{meetings.scanCapped ? t("meetingsCapped", { count: meetings.total }) : t("meetingsTotalCount", { count: meetings.total })}</span></>}
        />
        <div className="flex items-center gap-2 border-b border-border px-5 py-3">
          {/* One form, every filter a field of it, so the typed text and the
              picks travel together; `hiddenParams` carries the rest of the page. */}
          <FilterForm action="/reports" className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            {hiddenParams(current, MEET_FIELDS).map(([k, v]) => (
              <input key={k} type="hidden" name={k} value={v} />
            ))}
            <input
              type="search"
              name="meetQ"
              defaultValue={meetQ}
              aria-label={t("meetingsSearchPlaceholder")}
              placeholder={t("meetingsSearchPlaceholder")}
              className="fx-input fx-input-sm min-w-0 flex-1 max-sm:basis-full sm:min-w-[15rem]"
            />
            <FilterMenu
              submitOnChange
              size="sm"
              label={tc("filter")}
              clearLabel={tc("clearFilters")}
              defaultValue={{
                meetLinked: current.meetLinked ?? "",
                meetPlatform: meetPlatform ?? "",
                meetOrganizer: meetOrganizer ?? "",
                meetOutcome: meetOutcome ?? "",
                meetLength: meetLength ?? "",
              }}
              facets={[
                {
                  name: "meetLinked",
                  label: t("meetingsLinkedLabel"),
                  anyLabel: t("meetingsLinkedAny"),
                  options: [
                    { value: "1", label: t("meetingsLinkedYes") },
                    { value: "0", label: t("meetingsLinkedNo") },
                  ],
                },
                ...(meetings.platforms.length > 0
                  ? [{ name: "meetPlatform", label: t("meetingsPlatformLabel"), anyLabel: t("meetingsPlatformAll"), options: meetings.platforms }]
                  : []),
                ...(meetings.organizers.length > 0
                  ? [{
                      name: "meetOrganizer",
                      label: t("meetingsOrganizerLabel"),
                      anyLabel: t("meetingsOrganizerAll"),
                      options: meetings.organizers.map((o) => ({ value: o, label: o, avatar: true })),
                    }]
                  : []),
                {
                  name: "meetOutcome",
                  label: t("meetingsOutcomeLabel"),
                  anyLabel: t("meetingsOutcomeAny"),
                  options: MEET_OUTCOMES.map((o) => ({ value: o, label: t(`meetingsOutcome.${o}`) })),
                },
                {
                  name: "meetLength",
                  label: t("meetingsLengthLabel"),
                  anyLabel: t("meetingsLengthAny"),
                  options: MEET_LENGTHS.map((l) => ({ value: l, label: t(`meetingsLength.${l}`, lengths) })),
                },
              ]}
            />
            <button type="submit" className={buttonClass({ variant: "primary", size: "sm" })}>{tc("search")}</button>
            {filtered ? (
              <Link href={clearHref} scroll={false} className="text-xs font-medium text-accent-700 hover:underline">{tc("clearFilters")}</Link>
            ) : null}
          </FilterForm>
          {/* What short and long mean, beside the filter that reads them (Corwin); outside the form, never inside it. */}
          <MeetingLengthSetting lengths={lengths} />
        </div>

        {meetings.rows.length > 0 ? (
          // The meetings scroll inside the card, so the filters stay in reach.
          <ul className="max-h-[720px] divide-y divide-border overflow-y-auto overscroll-contain">
            {meetings.rows.map((m) => (
              <li key={m.meetingId} className="px-5 py-3 text-xs transition-colors duration-(--fx-motion-press) hover:bg-(--fx-surface-tint)">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <span className="text-sm font-medium text-foreground">{m.title}</span>
                    {m.platform ? (
                      <span className="ml-1.5 rounded-full bg-secondary px-1.5 py-0.5 text-xs font-medium text-muted-foreground capitalize">{m.platform}</span>
                    ) : null}
                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                      {m.matched.length > 0 ? (
                        m.matched.map((c) => (
                          <Link key={c.contactId} href={`/contacts/${c.contactId}`} className="inline-flex items-center gap-1.5 font-medium text-accent-700 hover:underline">
                            {c.contactName ? <Avatar name={c.contactName} hue={personHue(c.contactId)} person={c.contactId} size="xs" /> : null}
                            {c.contactName ?? <NoValue />}
                          </Link>
                        ))
                      ) : (
                        <span className="inline-flex items-center gap-2">
                          <span className="rounded-full bg-accent-100 px-1.5 py-0.5 text-xs font-medium text-accent-700">{t("meetingsNotLinked")}</span>
                          {m.externalCount > 0 ? (
                            <form action={createLeadFromMeetingAction}>
                              <input type="hidden" name="meetingId" value={m.meetingId} />
                              <button type="submit" className="fx-press rounded-full border border-accent-300 bg-accent-50 px-2 py-0.5 text-xs font-semibold text-accent-700 hover:bg-[var(--fx-hover,var(--color-accent-100))]">
                                {t("meetingsCreateLead")}
                              </button>
                            </form>
                          ) : null}
                        </span>
                      )}
                    </div>
                    {m.attendees.length > 0 ? (
                      <div className="mt-1 truncate text-muted-foreground">{t("meetingsAttendees")}: {m.attendees.join(", ")}</div>
                    ) : null}
                  </div>
                  <div className="shrink-0 text-right text-muted-foreground">
                    <div className="tabular-nums">{m.durationMinutes}m</div>
                    <div className="text-muted-foreground/70">{timeAgo(m.startedAt)}</div>
                  </div>
                </div>
                {m.notes ? (
                  <p className="mt-1 whitespace-pre-wrap text-muted-foreground">
                    <span className="font-medium text-foreground/80">{t("callNotesLabel")}</span> {m.notes}
                  </p>
                ) : null}
                {arcticLink(m) ? (
                  <a href={arcticLink(m)!} target="_blank" rel="noopener noreferrer" className="mt-1 inline-block text-xs font-medium text-accent-700 hover:text-accent-800">
                    {t("meetingsOpenArctic")}
                  </a>
                ) : null}
                {m.transcript ? (
                  <details className="mt-1.5">
                    <summary className="cursor-pointer text-xs font-medium text-accent-700 hover:text-accent-800">{t("meetingsTranscript")}</summary>
                    <pre className="mt-1 max-h-56 overflow-auto rounded-lg border border-border bg-secondary/30 p-3 text-xs leading-relaxed whitespace-pre-wrap break-words text-foreground/90">
                      {m.transcript}
                    </pre>
                  </details>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          // Nothing recorded, or nothing matching: only the second has a way out.
          <EmptyState
            bare
            icon={Video}
            headingLevel={3}
            title={filtered ? tc("noMatches") : t("meetingsNoneYet")}
            hint={filtered ? tc("noMatchesHint") : t("meetingsNoneYetHint")}
            action={filtered ? <LinkButton href={clearHref} scroll={false} variant="secondary">{tc("clearFilters")}</LinkButton> : null}
          />
        )}
        {meetings.total > pageSize ? (
          <div className="border-t border-border px-5 py-3">
            <PagerLinks
              path="/reports"
              param="meetPage"
              page={meetPage}
              pageSize={pageSize}
              total={meetings.total}
              shown={meetings.rows.length}
              label={tc("page", { page: meetPage, pages: pageCount(meetings.total, pageSize) })}
              hrefTemplate={href({ meetPage: "{page}" })}
            />
          </div>
        ) : null}
      </Card>
    </ChartTips>
  );
}
