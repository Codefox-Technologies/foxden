"use client";

import { useRef } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useActionState, useCloseDialogOnSuccess } from "@/components/toasts";
import type { ActionState } from "@codefox/shared/http/action";
import { ModalFooter } from "@/components/modal";
import { setNewLeadAlertsAction } from "@/app/(crm)/settings/actions";

const checkCls = "mt-0.5 size-4 shrink-0 accent-[var(--fx-accent-fill)]";

/**
 * The new-lead alerts: your own switch, and for an admin the sources the
 * pop-ups come from. The alert's own "Stop these alerts" button opens this
 * (Anselm), from the bell at the foot of the sidebar (it
 * was a Settings form). Whether the team hears at all, and who, is the
 * notification rules' (Day 4 PR 4): the bell on Leads and on Partnership Leads
 * edits them, so this form only points there and never writes them too.
 */
export function NewLeadAlertsForm({ mine, team, admin, lead, sources, partners }: {
  mine: boolean;
  /** Whether the new-lead rule is on for the team (`new_lead_alerts`, the rule's older name). */
  team: boolean;
  admin: boolean;
  lead: string;
  /** An admin's "Only for these sources" (`new_lead_alert_sources`, Corwin). */
  sources?: { options: Array<{ value: string; label: string }>; checked: string[] };
  /** Where the partners module is on, the partnership leads' bell is pointed to as well. */
  partners?: boolean;
}) {
  const [state, action, pending] = useActionState<ActionState, FormData>(setNewLeadAlertsAction, {});
  const formRef = useRef<HTMLFormElement>(null);
  const toastWords = useTranslations("common.toast");
  useCloseDialogOnSuccess(formRef, pending, state.error, toastWords("alertsSaved"));
  return (
    <form ref={formRef} action={action} className="space-y-4">
      <label className="flex items-start gap-3 text-sm">
        <input type="checkbox" name="mine" defaultChecked={mine} className={checkCls} />
        <span>
          <span className="font-semibold">Alert me</span>
          <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
            A pop-up on your devices when a new {lead} arrives, an enquiry comes back, or a partner refers somebody.
          </span>
        </span>
      </label>
      {!team ? <p className="text-xs leading-relaxed text-muted-foreground">A manager has switched these off for the team.</p> : null}
      {admin && sources ? (
        <fieldset className="space-y-2">
          <input type="hidden" name="sourcesShown" value="1" />
          <legend className="text-sm font-semibold">Only for these sources</legend>
          <p className="text-xs leading-relaxed text-muted-foreground">
            The channel a new {lead} came in by. None ticked, nobody gets these pop-ups.
          </p>
          {sources.options.map((option) => (
            <label key={option.value} className="flex items-start gap-3 text-sm">
              <input type="checkbox" name="source" value={option.value} defaultChecked={sources.checked.includes(option.value)} className={checkCls} />
              <span>{option.label}</span>
            </label>
          ))}
        </fieldset>
      ) : null}
      {admin ? (
        <p className="text-xs leading-relaxed text-muted-foreground" data-rule-pointer="">
          Who on the team hears, and whether these pop-ups happen at all, is the bell on{" "}
          <Link href="/leads" className="font-medium text-foreground underline underline-offset-2">the {lead} list</Link>
          {partners ? (
            <>
              {" "}and on{" "}
              <Link href="/partner-leads" className="font-medium text-foreground underline underline-offset-2">Partnership Leads</Link>
            </>
          ) : null}
          .
        </p>
      ) : null}
      <ModalFooter label="Save" pendingLabel="Saving…" error={state.error} />
    </form>
  );
}
