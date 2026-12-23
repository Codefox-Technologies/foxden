import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { originFor } from "@codefox/shared/apps/registry.ts";
import { businessDateString } from "@/common/business-days";
import { businessTimeZone } from "@/config/env";
import { Badge, formatDate, formatDateTime, type BadgeTone } from "@/components/ui";
import { Popup } from "@/components/popup";
import { RecordCard } from "@/components/record/parts";
import { Timeline, TimelineEvent } from "@brand/react/Timeline";
import { FromApp } from "@brand/react/OtherApp";
import { arcticMeetingLink } from "@/lib/arctic-display";
import type { LeadMeeting, RecordMeeting } from "@/modules/meetings/service";
import { isMiss, type MeetingOutcome, type NextStep } from "@/modules/meetings/rules";
import { MeetingOutcomeForm, RemoveMeetingButton } from "./meeting-forms";

const TONE: Record<MeetingOutcome, BadgeTone> = {
  upcoming: "accent",
  sat: "good",
  no_show: "warning",
  rescheduled: "neutral",
  cancelled: "warning",
  not_recorded: "serious",
};

export async function MeetingsBox({
  leadId,
  meetings,
  booked,
  rebookOverdue,
  nextSteps,
  canConfirm,
  decided,
  reasons,
}: {
  leadId: string;
  meetings: LeadMeeting[];
  /** A meeting still to come that is on the timeline and not in `meetings`: one booked in Arctic. */
  booked: { id: string; title: string; at: Date } | null;
  rebookOverdue: boolean;
  nextSteps: readonly NextStep[];
  /** The lead's owner or an admin: they confirm a suggestion in one click. */
  canConfirm: boolean;
  /** A converted or disqualified lead: a miss is recorded without a next step. */
  decided: boolean;
  reasons: Array<{ value: string; label: string }>;
}) {
  const [t, locale] = await Promise.all([getTranslations("meetingsBox"), getLocale()]);
  const today = businessDateString();
  const now = Date.now();
  const zone = businessTimeZone();
  return (
    <div className="px-5 pt-2 pb-4">
      {rebookOverdue ? (
        <p className="mt-2 rounded-xl border border-border border-l-2 border-l-[var(--fx-danger)] px-4 py-2.5 text-sm">
          <Badge tone="serious">{t("rebookOverdue")}</Badge>
        </p>
      ) : null}
      {booked ? (
        <p className="py-3 text-sm">
          <a href={`#activity-${booked.id}`} className="font-medium hover:text-accent-700">
            {t("booked", { when: formatDateTime(booked.at, locale), title: booked.title })}
          </a>
        </p>
      ) : null}
      {meetings.length === 0 ? booked ? null : (
        <p className="py-6 text-center text-sm text-muted-foreground">{t("empty")}</p>
      ) : (
        // The day headings read in the business zone, like every date beside them.
        <Timeline groupBy="day" timeZone={zone} className="mt-2">
          {[...meetings].reverse().map((m) => {
            const shown = m.shownOutcome;
            const suggested = m.suggestedOutcome as MeetingOutcome | null;
            const formProps = {
              meetingId: m.id,
              leadId,
              nextStepDefault: m.nextStepDefault,
              nextSteps,
              secondMiss: m.secondMiss,
              nextStep: m.nextStep,
              needsNewDate: !m.rescheduledToId,
              // Sat and No-show wait until the meeting has started.
              started: m.scheduledAt.getTime() <= now,
              decided,
              movedBy: m.movedBy,
              reasons,
              today,
            };
            const when = formatDateTime(m.scheduledAt, locale);
            return (
              <TimelineEvent
                key={m.id}
                at={m.scheduledAt}
                ahead={m.scheduledAt.getTime() > now || undefined}
                title={
                  <span className="flex flex-wrap items-center gap-2">
                    <Badge tone={TONE[shown] ?? "neutral"}>{t(`outcomes.${shown}`)}</Badge>
                    {m.nextStep ? (
                      <span className="text-xs text-muted-foreground">
                        {t("then", { step: t(`nextSteps.${m.nextStep}`) })}
                      </span>
                    ) : null}
                    {/*
                     * Only a meeting added by mistake: nothing recorded by a person (the sweep's Not recorded is no decision),
                     * and not a recorded reschedule's new date.
                     */}
                    {(m.outcome === "upcoming" || m.outcome === "not_recorded") &&
                    !m.decidedAt &&
                    !meetings.some((o) => o.rescheduledToId === m.id && o.outcome === "rescheduled") ? (
                      <RemoveMeetingButton meetingId={m.id} leadId={leadId} when={when} />
                    ) : null}
                  </span>
                }
              >
                <div className="grid min-w-0 flex-1 grid-cols-1 gap-1.5">
                  <p className="text-xs text-muted-foreground">
                    {t("agreed", { date: formatDate(m.bookedAt, locale) })}
                    {m.outcome === "rescheduled" && m.movedBy ? ` · ${t(`movedByOptions.${m.movedBy}`)}` : ""}
                  </p>
                  <div className="mt-1 flex flex-wrap items-center gap-2">
                    {suggested ? (
                      <>
                        <span className="text-xs">{t("suggested", { outcome: t(`outcomes.${suggested}`) })}</span>
                        {canConfirm ? (
                          <Popup
                            variant="primary"
                            label={t("confirmSuggestion", { outcome: t(`outcomes.${suggested}`) })}
                            title={t("confirmSuggestion", { outcome: t(`outcomes.${suggested}`) })}
                            description={when}
                          >
                            <MeetingOutcomeForm {...formProps} confirm defaultOutcome={suggested} />
                          </Popup>
                        ) : null}
                      </>
                    ) : null}
                    <Popup label={t("setOutcome")} title={t("setOutcome")} description={when}>
                      {/* An Upcoming meeting starts on "Choose an outcome", so Save never records Sat unasked. */}
                      <MeetingOutcomeForm
                        {...formProps}
                        defaultOutcome={isMiss(m.outcome) || m.outcome === "sat" || m.outcome === "rescheduled" ? m.outcome : ""}
                      />
                    </Popup>
                  </div>
                </div>
              </TimelineEvent>
            );
          })}
        </Timeline>
      )}
    </div>
  );
}

/**
 * Read only: an outcome is set on the lead. A meeting Arctic filed opens there while this Fennec knows
 * where Arctic is.
 */
export async function RecordMeetingsCard({ meetings }: { meetings: RecordMeeting[] }) {
  const [t, locale] = await Promise.all([getTranslations("meetingsBox"), getLocale()]);
  const now = Date.now();
  const arcticOrigin = originFor("recall", process.env);
  return (
    <RecordCard id="meetings" title={t("title")} head={<span className="text-xs tabular-nums text-muted-foreground">{t("count", { count: meetings.length })}</span>}>
      <div className="px-5 pt-2 pb-4">
        <Timeline groupBy="day" timeZone={businessTimeZone()} className="mt-2">
          {[...meetings].reverse().map((m) => {
            const arctic = arcticMeetingLink({ id: m.recallMeetingId }, arcticOrigin);
            return (
              <TimelineEvent
                key={m.id}
                at={m.scheduledAt}
                ahead={m.scheduledAt.getTime() > now || undefined}
                title={
                  <span className="flex flex-wrap items-center gap-2">
                    <Badge tone={TONE[m.shownOutcome] ?? "neutral"}>{t(`outcomes.${m.shownOutcome}`)}</Badge>
                    {m.nextStep ? <span className="text-xs text-muted-foreground">{t("then", { step: t(`nextSteps.${m.nextStep}`) })}</span> : null}
                  </span>
                }
              >
                <div className="grid min-w-0 flex-1 grid-cols-1 gap-1.5">
                  <p className="text-xs text-muted-foreground">
                    {m.person && m.leadId ? (
                      <Link href={`/leads/${m.leadId}`} className="text-accent-700 hover:underline">
                        {m.person}
                      </Link>
                    ) : (
                      m.person
                    )}
                    {m.person ? " · " : ""}
                    {t("agreed", { date: formatDate(m.bookedAt, locale) })}
                  </p>
                  {arctic ? (
                    <FromApp app="recall" href={arctic}>{t("openInArctic")}</FromApp>
                  ) : null}
                </div>
              </TimelineEvent>
            );
          })}
        </Timeline>
      </div>
    </RecordCard>
  );
}
