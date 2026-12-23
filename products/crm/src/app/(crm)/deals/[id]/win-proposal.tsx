"use client";

import Link from "next/link";
import { FileCheck2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger, guardSubmit, useConfirm } from "@brand/react/Dialog";
import { Field } from "@brand/react/controls";
import { DateField, useZoneHint } from "@/components/fields";
import { ModalFooter } from "@/components/modal";
import { buttonClass } from "@brand/react/controls";
import { AppRecord } from "@brand/react/OtherApp";
import { ActionForm } from "@/components/action-form";
import { Card, Select } from "@/components/ui";
import { useTranslations } from "next-intl";
import { formatCentimes } from "@/common/money";
import { thePaperFirst } from "@/modules/paper/quote-kind";
import type { QuoteValueQuestion } from "@/modules/proposals/deal-value";
import { quoteFigure } from "@/modules/proposals/quote-figure";
import { confirmProposalAction, dismissProposalAction } from "../actions";

/**
 * The closing paper came back signed and a rule proposed the win. Nothing here moves the deal on its own:
 * Confirm is the ordinary stage move, every guard included, with the agreed start date Pulse requires. A
 * refusal is said before anybody presses it.
 */
export function WinProposal({
  proposalId,
  dealId,
  headline,
  toStage,
  toWon,
  paper,
  documentTitle,
  documentHref,
  blocked,
  startDate,
  pulseHandoff,
  askRenewal,
  otherValue,
}: {
  proposalId: string;
  dealId: string;
  headline: string;
  toStage: string;
  /** The proposed stage is the won one, by its flag rather than its name. */
  toWon: boolean;
  paper: string;
  documentTitle: string | null;
  /** The sealed PDF when Corsac sent it, else Corsac's own page. */
  documentHref: string | null;
  /** Why Confirm is refused right now, in the service's words. */
  blocked: string | null;
  /** YYYY-MM-DD on the business calendar, or "". */
  startDate: string;
  /** Pulse is configured: the win carries the start date to it, so it is required. */
  pulseHandoff: boolean;
  askRenewal: boolean;
  otherValue: QuoteValueQuestion | null;
}) {
  const t = useTranslations("stageMoves");
  const confirm = useConfirm();
  const zoneHint = useZoneHint();
  const pulse = blocked?.startsWith("Pulse qualification has not completed") ?? false;
  const won = toWon;
  return (
    <Card className="p-5 ring-2 ring-primary/25 v9:ring-1 v9:ring-[var(--fx-attention-edge)]">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
        <FileCheck2 className="size-4 text-accent-600" aria-hidden />
        {thePaperFirst(paper)} came back signed
      </h2>
      <p className="mt-1 text-sm text-foreground">
        {headline} {blocked ? null : won ? "Mark this opportunity won?" : `Move it to ${toStage}?`}
      </p>
      {documentHref ? (
        <AppRecord app="corsac" size="sm" className="mt-1" name={documentTitle ?? "The signed document"} href={documentHref} />
      ) : null}
      {blocked ? (
        <p className="mt-2 text-xs text-danger-600" role="alert">
          {blocked}{" "}
          {pulse ? (
            <Link href="/settings/jobs" className="font-semibold underline">
              Open Job queue
            </Link>
          ) : null}
        </p>
      ) : null}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Dialog>
          <DialogTrigger className={buttonClass({ variant: "primary", size: "sm" })} disabled={Boolean(blocked)}>
            {won ? "Confirm: mark won" : `Confirm: ${toStage}`}
          </DialogTrigger>
          <DialogContent size="sm" closeLabel="Close dialog">
            <DialogTitle>{won ? "Mark this opportunity won" : `Move to ${toStage}`}</DialogTitle>
            <DialogDescription>
              {pulseHandoff
                ? "When does the work start? Delivery schedules from this date, and it goes to Pulse with the win."
                : "When does the work start? Delivery schedules from this date. Leave it empty if there is none."}
            </DialogDescription>
            <ActionForm action={confirmProposalAction.bind(null, proposalId, dealId)} closeDialogOnSuccess className="mt-4 space-y-3">
              <Field label="Agreed start date" hint={zoneHint}>
                <DateField name="agreedStart" required={pulseHandoff} defaultValue={startDate} autoFocus />
              </Field>
              {won && otherValue ? (
                <Field
                  label={t("valueTitle")}
                  hint={t(otherValue.accepted ? "valueAccepted" : "valueSent", { no: otherValue.quoteNo, total: formatCentimes(otherValue.totalCentimes, otherValue.currency) })}
                >
                  <Select name="quoteValue" required defaultValue="">
                    <option value="" disabled>
                      {t("valueChoose")}
                    </option>
                    <option value={quoteFigure(otherValue)}>{t("valueUse", { total: formatCentimes(otherValue.totalCentimes, otherValue.currency) })}</option>
                    <option value="keep">
                      {otherValue.valueCentimes ? t("valueKeep", { value: formatCentimes(otherValue.valueCentimes, otherValue.valueCurrency) }) : t("valueKeepUnset")}
                    </option>
                  </Select>
                </Field>
              ) : null}
              {won && askRenewal ? (
                <Field label={t("winRenews")} hint={t("winRenewsHint")}>
                  <DateField name="renewsOn" />
                </Field>
              ) : null}
              <ModalFooter label={won ? "Mark won" : "Move it"} />
            </ActionForm>
          </DialogContent>
        </Dialog>
        <ActionForm action={dismissProposalAction.bind(null, proposalId, dealId)}>
          <button
            type="submit"
            className={buttonClass({ variant: "ghost", size: "sm" })}
            onClick={guardSubmit(confirm, {
              title: "Dismiss this proposal?",
              message: `The deal stays where it is and the signed ${paper} stays on its timeline. It will not be proposed again.`,
              confirmLabel: "Dismiss",
            })}
          >
            Not now: dismiss
          </button>
        </ActionForm>
      </div>
    </Card>
  );
}
