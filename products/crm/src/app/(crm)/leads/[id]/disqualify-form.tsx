"use client";

import { useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import type { ActionState } from "@codefox/shared/http/action";
import { ActionForm } from "@/components/action-form";
import { Field, Select, Textarea } from "@/components/ui";
import { DateField } from "@/components/fields";
import { ModalFooter } from "@/components/modal";
import { formValues } from "@/lib/form-values";
import { disqualifyLeadAction, reopenLeadAction } from "../actions";

/**
 * The lead page's Disqualify form: a reason and a note, and at Discovery booked
 * "Did the discovery happen?" (Bastian's PRD of 5 October, section 4). Yes asks
 * the day, and the meeting is recorded as Sat on it before the lead drops out,
 * so the company counts as sat. A refusal stays on the form with what was typed.
 */
export function DisqualifyLeadForm({
  leadId,
  reasons,
  editReasons,
  askDiscovery,
  today,
  defaultDay,
}: {
  leadId: string;
  reasons: Array<{ value: string; label: string }>;
  /** An admin's "Edit list…" for the reasons (Anselm). */
  editReasons?: ReactNode;
  /** The lead is at Discovery booked, so the form asks whether the discovery happened. */
  askDiscovery: boolean;
  /** The business day today, YYYY-MM-DD: the latest day it can have happened. */
  today: string;
  /** The day offered first: the Sat meeting, else the one still waiting for its outcome, else today. */
  defaultDay: string;
}) {
  const t = useTranslations("leads");
  const [happened, setHappened] = useState("");
  // React 19 resets the form on every submit, a refused one too, so what was
  // typed comes back through each field's defaultValue (see lib/form-values).
  const [v, setV] = useState<Record<string, string>>({});
  const save = async (prev: ActionState, form: FormData) => {
    const result = await disqualifyLeadAction(prev, form);
    setV(result.error ? formValues(form) : {});
    return result;
  };
  return (
    <>
    {/* Outside the form: the list editor has forms of its own. */}
    {editReasons ? <div className="mb-1 flex justify-end">{editReasons}</div> : null}
    <ActionForm action={save} messageAt="end" closeDialogOnSuccess className="grid grid-cols-1 gap-3">
      <input type="hidden" name="leadId" value={leadId} />
      <Field label={t("disqualifyReasonCode")}>
        <Select name="reasonCode" defaultValue={v.reasonCode ?? ""} data-autofocus>
          <option value="">{t("disqualifyReasonPlaceholder")}</option>
          {reasons.map((r) => (
            <option key={r.value} value={r.value}>
              {r.label}
            </option>
          ))}
        </Select>
      </Field>
      {askDiscovery ? (
        <fieldset className="grid grid-cols-1 gap-2">
          <legend className="text-xs font-medium text-muted-foreground">{t("discoveryHappened")}</legend>
          <div className="flex flex-wrap gap-3">
            {(["no", "yes"] as const).map((answer) => (
              <label key={answer} className="inline-flex items-center gap-1.5 text-sm">
                <input
                  type="radio"
                  name="discoveryHappened"
                  value={answer}
                  checked={happened === answer}
                  onChange={() => setHappened(answer)}
                  required
                />
                {t(answer === "yes" ? "discoveryHappenedYes" : "discoveryHappenedNo")}
              </label>
            ))}
          </div>
          {happened === "yes" ? (
            <Field label={t("discoveryHappenedOn")} hint={t("discoveryHappenedHint")}>
              <DateField key={v.discoveryHappenedOn ?? defaultDay} name="discoveryHappenedOn" required max={today} defaultValue={v.discoveryHappenedOn ?? defaultDay} />
            </Field>
          ) : null}
        </fieldset>
      ) : null}
      <Field label={t("disqualifyReason")}>
        <Textarea name="reason" rows={2} placeholder="Add any extra context for this decision" defaultValue={v.reason ?? ""} />
      </Field>
      <ModalFooter label={t("disqualify")} pendingLabel={t("disqualifying")} tone="danger" />
    </ActionForm>
    </>
  );
}

/**
 * Reopen a disqualified lead (K4): what changed, and the reach step it
 * goes back to. Offered only when its disqualify reason can reopen, the rule
 * `reopen_lead` holds to; a refusal stays on the form with what was typed.
 */
export function ReopenLeadForm({ leadId, stages }: { leadId: string; stages: Array<{ value: string; label: string }> }) {
  const t = useTranslations("leads");
  const [v, setV] = useState<Record<string, string>>({});
  const save = async (prev: ActionState, form: FormData) => {
    const result = await reopenLeadAction(prev, form);
    setV(result.error ? formValues(form) : {});
    return result;
  };
  return (
    <ActionForm action={save} messageAt="end" closeDialogOnSuccess className="grid grid-cols-1 gap-3">
      <input type="hidden" name="leadId" value={leadId} />
      <Field label={t("reopenWhy")} hint={t("reopenWhyHint")}>
        <Textarea name="reason" rows={2} required maxLength={2000} defaultValue={v.reason ?? ""} data-autofocus />
      </Field>
      <Field label={t("reopenTo")}>
        <Select name="to" defaultValue={v.to ?? stages[0]?.value ?? ""}>
          {stages.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </Select>
      </Field>
      <ModalFooter label={t("reopen")} pendingLabel={t("reopening")} />
    </ActionForm>
  );
}
