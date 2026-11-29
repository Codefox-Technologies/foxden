"use client";

import { useTranslations } from "next-intl";
import { Field, Input, Select, Textarea } from "@/components/ui";
import { DateField } from "@/components/fields";
import { ModalFooter } from "@/components/modal";

/**
 * Bastian's Proposals (#10): upload a file OR record a proposal. Plain
 * multipart form-post to the upload route (which redirects back to the
 * Opportunity) — no client state to keep in sync. It opens in a dialog from
 * the Quotes card, so it no longer needs a fold of its own.
 */
export function ProposalForm({ dealId, today }: { dealId: string; today: string }) {
  const t = useTranslations("proposals");
  return (
    <form action="/api/proposals" method="post" encType="multipart/form-data" className="space-y-4">
      <input type="hidden" name="dealId" value={dealId} />
      <Field label={t("form.name")}>
        <Input name="name" required maxLength={300} placeholder={t("form.namePlaceholder")} data-autofocus />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t("form.date")}>
          {/* Defaulted so the common path records a real date — an untouched box
              stored NULL and kept the proposal out of the funnel. `today` comes
              from the server in UTC: the browser's clock can be a day off from
              the stored dates, and from the server's own SSR pass. */}
          <DateField name="proposalDate" defaultValue={today} />
        </Field>
        {/* Defaulted to sent: a rep attaching a proposal has usually sent it,
            only sent, accepted or rejected counts in Proposals Sent, and an
            upload's status cannot be changed afterwards. */}
        <Field label={t("form.status")} hint={t("form.statusHint")}>
          <Select name="status" defaultValue="sent">
            <option value="">{t("form.statusNone")}</option>
            <option value="draft">{t("status.draft")}</option>
            <option value="sent">{t("status.sent")}</option>
            <option value="accepted">{t("status.accepted")}</option>
            <option value="rejected">{t("status.rejected")}</option>
          </Select>
        </Field>
      </div>
      <Field label={t("form.value")}>
        <Input name="value" inputMode="decimal" placeholder={t("form.valuePlaceholder")} />
      </Field>
      <Field label={t("form.notes")}>
        <Textarea name="notes" rows={3} maxLength={5000} />
      </Field>
      <Field label={t("form.file")} hint={t("form.fileHint")}>
        <Input name="file" type="file" />
      </Field>
      <ModalFooter label={t("form.submit")} />
    </form>
  );
}
