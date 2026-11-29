"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { RowActions } from "@brand/react/RowActions";
import type { ActionState } from "@codefox/shared/http/action";
import { addLeadMeetingAction, removeLeadMeetingAction, setMeetingOutcomeAction } from "@/app/(crm)/meeting-actions";
import { ActionForm } from "@/components/action-form";
import { Field, Select, Textarea } from "@/components/ui";
import { DateField, DateTimeField, useZoneHint } from "@/components/fields";
import { ModalFooter } from "@/components/modal";
import { formValues } from "@/lib/form-values";
import { isMiss, latestAgreedDay, MOVED_BY, SETTABLE_OUTCOMES, type NextStep } from "@/modules/meetings/rules";

/**
 * "Add meeting", in a dialog the lead page opens: when it starts, and the day
 * it was agreed (today unless changed). A meeting that already happened can't have been agreed after its
 * start, so its own day caps the agreed date and replaces a later default.
 */
export function AddMeetingForm({ leadId, today }: { leadId: string; today: string }) {
  const t = useTranslations("meetingsBox");
  // Both fields are controlled: React keeps a controlled field's value through
  // the reset React 19 runs on every submit, so a refusal keeps what was typed.
  const [start, setStart] = useState("");
  const [agreed, setAgreed] = useState(today);
  const latest = latestAgreedDay(start, today);
  const zone = useZoneHint();
  const save = async (prev: ActionState, form: FormData) => {
    const result = await addLeadMeetingAction(leadId, prev, form);
    if (!result.error) {
      setStart("");
      setAgreed(today);
    }
    return result;
  };
  return (
    <ActionForm action={save} messageAt="end" closeDialogOnSuccess className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <Field label={t("startsAt")} hint={zone}>
        <DateTimeField
          name="scheduledAt"
          required
          autoFocus
          value={start}
          onValueChange={(next) => {
            setStart(next);
            const cap = latestAgreedDay(next, today);
            if (agreed > cap) setAgreed(cap);
          }}
        />
      </Field>
      <Field label={t("agreedOn")}>
        <DateField name="bookedOn" value={agreed} onValueChange={setAgreed} max={latest} required />
      </Field>
      <ModalFooter label={t("addSubmit")} pendingLabel={t("saving")} className="sm:col-span-2" />
    </ActionForm>
  );
}

/**
 * "Set outcome" on one meeting, or the Confirm of Fennec's suggestion
 * (`confirm`), in a dialog the lead page opens, which fixes the outcome to the suggested one. A
 * no-show or a cancellation asks for the next step and cannot be saved without
 * one; the lead's second miss offers Nurture first, and the prospect's second
 * reschedule is such a miss. Sat and No-show wait until the meeting started.
 */
export function MeetingOutcomeForm({
  meetingId,
  leadId,
  defaultOutcome,
  nextStepDefault,
  nextSteps,
  secondMiss,
  nextStep: storedNextStep,
  needsNewDate,
  started,
  decided,
  movedBy: storedMovedBy,
  reasons,
  today,
  confirm = false,
}: {
  meetingId: string;
  leadId: string;
  defaultOutcome: string;
  nextStepDefault: NextStep;
  /** The next steps on offer: Nurture only while its stage is active (Corwin). */
  nextSteps: readonly NextStep[];
  /** A miss recorded here would be the lead's second. */
  secondMiss: boolean;
  /** The next step as stored: a decided meeting reopens on it, not on the default. */
  nextStep: string | null;
  /** A reschedule needs the new date unless the calendar already made the new meeting. */
  needsNewDate: boolean;
  /** The meeting's start has passed, so it can be marked Sat or No-show. */
  started: boolean;
  /** A converted or disqualified lead: no next step. */
  decided: boolean;
  /** Who moved it, as stored (the calendar may have set it): the choice starts there. */
  movedBy: string | null;
  reasons: Array<{ value: string; label: string }>;
  today: string;
  confirm?: boolean;
}) {
  const t = useTranslations("meetingsBox");
  const [outcome, setOutcome] = useState(defaultOutcome);
  const [nextStep, setNextStep] = useState<NextStep>((storedNextStep as NextStep | null) ?? nextStepDefault);
  const [movedBy, setMovedBy] = useState(storedMovedBy ?? "");
  // React 19 resets the form on every submit, a refused one too, so what was
  // typed comes back through each field's defaultValue (see lib/form-values).
  const [v, setV] = useState<Record<string, string>>({});
  const save = async (prev: ActionState, form: FormData) => {
    const result = await setMeetingOutcomeAction(meetingId, leadId, prev, form);
    setV(result.error ? formValues(form) : {});
    return result;
  };
  const rescheduled = outcome === "rescheduled";
  // "One deliberate rebook": the prospect moving it again is a second miss,
  // also when the calendar already booked the new date.
  const secondReschedule = rescheduled && movedBy === "prospect" && secondMiss;
  const asksNextStep = !decided && (isMiss(outcome) || secondReschedule);
  return (
    <ActionForm
      action={save}
      messageAt="end"
      closeDialogOnSuccess
      className="grid grid-cols-1 gap-3"
    >
      {confirm ? (
        <input type="hidden" name="confirm" value="1" />
      ) : (
        <Field label={t("outcome")}>
          <Select name="outcome" value={outcome} onChange={(e) => setOutcome(e.target.value)} required>
            {outcome === "" ? (
              <option value="" disabled>
                {t("outcomePlaceholder")}
              </option>
            ) : null}
            {SETTABLE_OUTCOMES.map((o) => (
              <option key={o} value={o} disabled={!started && (o === "sat" || o === "no_show")}>
                {t(`outcomes.${o}`)}
              </option>
            ))}
          </Select>
        </Field>
      )}
      {asksNextStep ? (
        <fieldset className="grid grid-cols-1 gap-2">
          <legend className="text-xs font-medium text-muted-foreground">{t("nextStep")}</legend>
          {nextStepDefault === "nurture" ? <p className="text-xs text-muted-foreground">{t("secondMiss")}</p> : null}
          <div className="flex flex-wrap gap-3">
            {nextSteps.map((step) => (
              <label key={step} className="inline-flex items-center gap-1.5 text-sm">
                <input
                  type="radio"
                  name="nextStep"
                  value={step}
                  checked={nextStep === step}
                  onChange={() => setNextStep(step)}
                  required
                />
                {t(`nextSteps.${step}`)}
              </label>
            ))}
          </div>
          {nextStep === "nurture" ? (
            <>
              <Field label={t("nurtureReason")}>
                <Textarea name="reason" rows={2} required maxLength={2000} defaultValue={v.reason ?? ""} />
              </Field>
              <Field label={t("comeBackOn")}>
                <DateField key={v.comeBackOn ?? ""} name="comeBackOn" min={today} defaultValue={v.comeBackOn ?? ""} />
              </Field>
            </>
          ) : null}
          {nextStep === "drop_out" ? (
            <>
              <Field label={t("dropOutReason")}>
                <Select name="reasonCode" defaultValue={v.reasonCode ?? ""} required>
                  <option value="" disabled>
                    {t("dropOutReasonPlaceholder")}
                  </option>
                  {reasons.map((r) => (
                    <option key={r.value} value={r.value}>
                      {r.label}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label={t("dropOutNote")}>
                <Textarea name="reason" rows={2} maxLength={2000} defaultValue={v.reason ?? ""} />
              </Field>
            </>
          ) : null}
        </fieldset>
      ) : null}
      {rescheduled ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {/* Nurture or Drop out after a reschedule books no new meeting. */}
          {!needsNewDate || (secondReschedule && nextStep !== "rebook") ? null : (
            <>
              <Field label={t("newStartsAt")} className="sm:col-span-2">
                <DateTimeField key={v.newScheduledAt ?? ""} name="newScheduledAt" required defaultValue={v.newScheduledAt ?? ""} />
              </Field>
              <Field label={t("agreedOn")}>
                <DateField key={v.newBookedOn ?? today} name="newBookedOn" defaultValue={v.newBookedOn ?? today} max={today} />
              </Field>
            </>
          )}
          <Field label={t("movedBy")}>
            <Select name="movedBy" value={movedBy} onChange={(e) => setMovedBy(e.target.value)}>
              <option value="">{t("movedByUnknown")}</option>
              {MOVED_BY.map((m) => (
                <option key={m} value={m}>
                  {t(`movedByOptions.${m}`)}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      ) : null}
      <ModalFooter label={confirm ? t("confirm") : t("save")} pendingLabel={t("saving")} />
    </ActionForm>
  );
}

/** "Remove" on an Upcoming meeting added by mistake, behind the house confirm. */
export function RemoveMeetingButton({ meetingId, leadId, when }: { meetingId: string; leadId: string; when: string }) {
  const t = useTranslations("meetingsBox");
  return (
    <RowActions
      size="xs"
      label={t("actions", { when })}
      actions={[
        {
          label: t("remove"),
          tone: "danger",
          run: () => removeLeadMeetingAction(meetingId, leadId),
          done: t("removed"),
          confirm: { title: t("removeTitle"), message: t("removeMessage"), confirmLabel: t("remove") },
        },
      ]}
    />
  );
}
