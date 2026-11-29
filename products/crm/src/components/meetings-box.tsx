import { getLocale, getTranslations } from "next-intl/server";
import { businessDateString } from "@/common/business-days";
import { businessTimeZone } from "@/config/env";
import { Badge, formatDate, formatDateTime, type BadgeTone } from "@/components/ui";
import { Popup } from "@/components/popup";
import type { LeadMeeting } from "@/modules/meetings/service";
import { isMiss, type MeetingOutcome, type NextStep } from "@/modules/meetings/rules";
import { MeetingOutcomeForm, RemoveMeetingButton } from "./meeting-forms";

const TONE: Record<MeetingOutcome, BadgeTone> = {
  upcoming: "accent",
  sat: "good",
  no_show: "warning",
  rescheduled: "neutral",
  cancelled: "warning",
  // Shown in red: the time has passed and nobody has said what happened.
  not_recorded: "serious",
};

/** A meeting's day, read before its outcome. */
const TILE =
  "grid w-[52px] shrink-0 place-items-center self-start rounded-xl border border-border bg-[var(--fx-surface)] py-1.5 text-center leading-tight";

/**
 * The lead page's Meetings card (Bastian's PRD of 5 October, section 4, Part B),
 * where the opportunity page has its Milestones, Paper and Quotes: every
 * discovery meeting with its day and outcome, Fennec's suggestion with a
 * Confirm for the lead's owner or an admin, and "Set outcome" on each, both in
 * a dialog. "Add meeting" sits in the card's head. A Rebook with no new meeting
 * after fourteen days reads "Rebook overdue".
 */
export async function MeetingsBox({
  leadId,
  meetings,
  rebookOverdue,
  nextSteps,
  canConfirm,
  decided,
  reasons,
}: {
  leadId: string;
  meetings: LeadMeeting[];
  rebookOverdue: boolean;
  /** The next steps on offer after a miss: Nurture only while its stage is active. */
  nextSteps: readonly NextStep[];
  /** The lead's owner or an admin: they confirm a suggestion in one click. */
  canConfirm: boolean;
  /** A converted or disqualified lead: a miss is recorded without a next step. */
  decided: boolean;
  /** The disqualify reasons, labelled, for Drop out. */
  reasons: Array<{ value: string; label: string }>;
}) {
  const [t, locale] = await Promise.all([getTranslations("meetingsBox"), getLocale()]);
  const today = businessDateString();
  const now = Date.now();
  const zone = businessTimeZone();
  // The day tile reads in the business zone, like every date beside it.
  const part = (at: Date, options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat("en-GB", { ...options, timeZone: zone }).format(at);
  return (
    <div className="px-5 pt-2 pb-4">
      {rebookOverdue ? (
        <p className="mt-2 rounded-xl border border-border border-l-2 border-l-[var(--fx-danger)] px-4 py-2.5 text-sm">
          <Badge tone="serious">{t("rebookOverdue")}</Badge>
        </p>
      ) : null}
      {meetings.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground">{t("empty")}</p>
      ) : (
        <ul className="divide-y divide-border/60">
          {meetings.map((m) => {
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
              <li key={m.id} className="flex gap-4 py-4">
                <span className={TILE} aria-hidden>
                  <span className="text-[10px] font-semibold tracking-wider text-[var(--fx-accent-ink)] uppercase">{part(m.scheduledAt, { month: "short" })}</span>
                  <span className="text-xl font-semibold tabular-nums">{part(m.scheduledAt, { day: "numeric" })}</span>
                  <span className="text-[10px] text-muted-foreground">{part(m.scheduledAt, { weekday: "short" })}</span>
                </span>
                <div className="grid min-w-0 flex-1 grid-cols-1 gap-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium tabular-nums">{when}</span>
                    <Badge tone={TONE[shown] ?? "neutral"}>{t(`outcomes.${shown}`)}</Badge>
                    {m.nextStep ? (
                      <span className="text-xs text-muted-foreground">
                        {t("then", { step: t(`nextSteps.${m.nextStep}`) })}
                      </span>
                    ) : null}
                    {/* Only a meeting added by mistake: nothing recorded by a person (the sweep's Not
                        recorded is no decision), and not a recorded reschedule's new date. */}
                    {(m.outcome === "upcoming" || m.outcome === "not_recorded") &&
                    !m.decidedAt &&
                    !meetings.some((o) => o.rescheduledToId === m.id && o.outcome === "rescheduled") ? (
                      <RemoveMeetingButton meetingId={m.id} leadId={leadId} when={when} />
                    ) : null}
                  </div>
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
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
