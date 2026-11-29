"use client";

import { useOptimistic, useState, useTransition, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { ArrowRight, Handshake, UserX } from "lucide-react";
import { Dialog } from "@brand/react/Dialog";
import { MenuItem } from "@brand/react/Popover";
import { buttonClass } from "@brand/react/controls";
import { toastError } from "@brand/react/toast-store";
import { ActionForm } from "@/components/action-form";
import { ModalContent, ModalFooter } from "@/components/modal";
import { Field, Textarea } from "@/components/ui";
import { JourneyTrack, movedTo, StageControls, type TrackStep } from "@/components/record/journey";
import { advancePartnerLeadStatusAction, disqualifyPartnerLeadAction } from "../actions";


/**
 * A partnership lead's stages as one journey, drawn as the lead and
 * opportunity pages draw theirs (`JourneyTrack`, `StageControls`): its
 * working statuses (New and Contacted out of the box, and any an admin adds),
 * then the Partner it becomes, each with the day it got there and how long it
 * stayed. Before the last working status the next move is one button; at the
 * last the lead is ready and the move is Convert, the page's one primary
 * action, so it sits in the header. Change stage holds the other stage, Convert and
 * Disqualify, each in a dialog. A move shows at once and puts the old stage
 * back with a message if it fails.
 */
export function PartnerLeadJourney({
  partnerLeadId,
  steps,
  interactive,
  convert,
}: {
  partnerLeadId: string;
  /** The working statuses and Partner, as `JourneyTrack` draws them; each key is the status it moves to. */
  steps: TrackStep[];
  /** A new or contacted lead moves; a converted or disqualified one only reads. */
  interactive: boolean;
  /** The Convert to Partner form, for a working lead. */
  convert?: ReactNode;
}) {
  const t = useTranslations("partnerLeads");
  const tr = useTranslations("record.journey");
  const [pending, start] = useTransition();
  const [moving, setMoving] = useOptimistic<number | null>(null);
  const [open, setOpen] = useState<null | "convert" | "disqualify">(null);
  const shown = moving === null ? steps : movedTo(steps, moving);
  const at = steps.findIndex((s) => s.state === "current");
  // Every step but Partner, which only Convert reaches.
  const working = steps.filter((s) => s.key !== "partner");
  const next = at >= 0 ? working[at + 1] : undefined;

  const move = (i: number) =>
    start(async () => {
      const form = new FormData();
      form.set("partnerLeadId", partnerLeadId);
      form.set("to", working[i]!.key);
      setMoving(i);
      // The action redraws this page in its own answer: no refresh after it.
      const result = await advancePartnerLeadStatusAction(form).catch((error: unknown) => ({ error: String(error) }));
      if (result.error) toastError(t("detail.moveFailed"), new Error(result.error));
    });

  return (
    <div className="flex flex-col gap-5 xl:flex-row xl:items-start">
      <JourneyTrack label={tr("title")} pending={pending} steps={shown} />

      {interactive ? (
        <StageControls
          pending={pending}
          primary={
            next ? (
              <button type="button" disabled={pending} className={buttonClass({ variant: "primary" })} onClick={() => move(at + 1)}>
                {tr("moveTo", { stage: typeof next.label === "string" ? next.label : next.key })}
                <ArrowRight className="size-4" aria-hidden />
              </button>
            ) : null
          }
          change={{
            label: tr("change"),
            items: (
              <>
                {working.map((stage, i) =>
                  i === at ? null : (
                    <MenuItem key={stage.key} onSelect={() => move(i)}>
                      <span className="w-4 text-center text-xs tabular-nums text-muted-foreground">{i + 1}</span>
                      {stage.label}
                    </MenuItem>
                  ),
                )}
                {convert ? (
                  <MenuItem onSelect={() => setOpen("convert")}>
                    <Handshake size={15} aria-hidden />
                    {t("detail.convertTitle")}
                  </MenuItem>
                ) : null}
                <MenuItem tone="danger" onSelect={() => setOpen("disqualify")}>
                  <UserX size={15} aria-hidden />
                  {t("disqualify")}
                </MenuItem>
              </>
            ),
          }}
        />
      ) : null}

      {convert ? (
        <Dialog open={open === "convert"} onClose={() => setOpen(null)}>
          <ModalContent size="lg" title={t("detail.convertTitle")} description={t("detail.convertHint")}>
            {convert}
          </ModalContent>
        </Dialog>
      ) : null}
      <Dialog open={open === "disqualify"} onClose={() => setOpen(null)}>
        <ModalContent size="md" title={t("disqualify")} description={t("detail.disqualifyHint")}>
          <ActionForm action={disqualifyPartnerLeadAction} messageAt="end" closeDialogOnSuccess className="grid grid-cols-1 gap-3">
            <input type="hidden" name="partnerLeadId" value={partnerLeadId} />
            <Field label={t("disqualifyReason")}>
              <Textarea name="reason" rows={3} placeholder={t("detail.disqualifyPlaceholder")} data-autofocus />
            </Field>
            <ModalFooter label={t("disqualify")} pendingLabel={t("detail.disqualifying")} tone="danger" />
          </ActionForm>
        </ModalContent>
      </Dialog>
    </div>
  );
}
