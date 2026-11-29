"use client";

import { useRecordWords } from "@/components/record-words";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { recordPartnerPayoutAction } from "../actions";
import type { ActionState } from "@codefox/shared/http/action";
import { useTranslations } from "next-intl";
import { useActionState, useCloseDialogOnSuccess } from "@/components/toasts";
import { Field, Input, Select } from "@brand/react/controls";
import { Choices, DateField, MoneyField } from "@/components/fields";
import { ModalFooter } from "@/components/modal";

/**
 * Record a payout or clawback against this deal's partner (PRD §9). A positive
 * amount + a payout/clawback kind — a clawback is stored as a negative entry.
 * The currency is the deal's and is fixed here. It opens in a dialog from the
 * opportunity's Partner card, or from the partner page with `deals` to choose
 * which of theirs it is for; a refusal stays in it beside what was typed, a
 * save closes it.
 */
export function RecordPayoutForm({
  dealId,
  currency,
  deals,
}: {
  dealId: string;
  currency: string;
  /** The partner page: the opportunities credited to them, the first chosen. */
  deals?: Array<{ id: string; title: string; currency: string }>;
}) {
  const w = useRecordWords();
  const router = useRouter();
  const [chosen, choose] = useState(dealId);
  const [state, action, pending] = useActionState<ActionState, FormData>(async (prev, formData) => {
    const saved = await recordPartnerPayoutAction(chosen, prev, formData);
    // The action redraws the opportunity; the partner page is another page.
    if (deals && !saved.error) router.refresh();
    return saved;
  }, {});
  const shownCurrency = deals?.find((deal) => deal.id === chosen)?.currency ?? currency;
  const formRef = useRef<HTMLFormElement>(null);
  const toastWords = useTranslations("common.toast");
  useCloseDialogOnSuccess(formRef, pending, state.error, toastWords("payoutRecorded"));
  const [kind, setKind] = useState<"payout" | "clawback">("payout");
  return (
    <form ref={formRef} action={action} className="space-y-4">
      {deals ? (
        <Field label={w("Opportunity")}>
          <Select name="dealId" value={chosen} onChange={(event) => choose(event.target.value)}>
            {deals.map((deal) => (
              <option key={deal.id} value={deal.id}>
                {deal.title}
              </option>
            ))}
          </Select>
        </Field>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-[auto_minmax(0,1fr)]">
        <div className="fx-field">
          <span className="fx-label">Type</span>
          <Choices
            name="kind"
            label="Type"
            value={kind}
            onChange={setKind}
            options={[
              { value: "payout", label: "Payout" },
              { value: "clawback", label: "Clawback" },
            ]}
          />
        </div>
        <Field label="Amount" hint={kind === "clawback" ? "Recorded as money taken back from the partner." : undefined}>
          <MoneyField name="amount" currency={shownCurrency} placeholder="0.00" required autoFocus />
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Value date">
          <DateField name="paidOn" required />
        </Field>
        <Field label="Reference (optional)">
          <Input name="reference" maxLength={200} placeholder="Invoice or transfer number" />
        </Field>
      </div>
      <Field label="Notes (optional)">
        <Input name="notes" maxLength={2000} />
      </Field>
      <ModalFooter label={kind === "clawback" ? "Record clawback" : "Record payout"} error={state.error} />
    </form>
  );
}
