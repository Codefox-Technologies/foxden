"use client";

import Link from "next/link";
import { useOptimistic, useState, useTransition, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { ArrowRight, RotateCcw, Trophy, XCircle } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@brand/react/Dialog";
import { ModalContent } from "@/components/modal";
import { MenuItem } from "@brand/react/Popover";
import { buttonClass } from "@brand/react/controls";
import { toast, toastError } from "@brand/react/toast-store";
import { useDealMoveCheck } from "@/components/stage-move-checks";
import { JourneyTrack, movedTo, StageControls } from "@/components/record/journey";
import type { JourneyState } from "@/modules/leads/detail-summary";
import { moveDealAction, updateDealAction } from "../actions";
import { useRequiredFill } from "@/components/required-fill";
import { ReasonChips, type LostReasonOption } from "../lost-dialog";

interface StageOpt {
  id: string;
  name: string;
  position: number;
  isWon: boolean;
  isLost: boolean;
}

/** One open stage of the journey, worded by the page. */
export interface JourneyStepView {
  id: string;
  name: string;
  /** The stage's fixed weight, 0 to 100, or null when nobody set one. */
  weight: number | null;
  state: JourneyState;
  /** "27 Aug · 19d", "Since 15 Sept · 23d", "Skipped". */
  meta: string | null;
  /** The stage a lost deal was lost from. */
  lostHere: boolean;
}

/**
 * Where the opportunity has been and the way forward, drawn as the lead page
 * draws its own (`JourneyTrack`, `StageControls`): the track shows each open stage with the day the deal reached it and how long it
 * stayed, then the outcome. Beside it, the next stage is one button and any
 * other stage, Closed Won and Closed Lost are in "Change stage". A skip, a win
 * or a move back asks first (`useDealMoveCheck`), and Cancel moves nothing. A
 * loss is asked in its own dialog, which takes the reason; it used to be the
 * browser's prompt followed by a second "Are you sure?". History lists every
 * move with who made it.
 */
export function StageMover({
  dealId,
  dealName,
  stages,
  currentStageId,
  steps,
  outcome,
  history,
  lostReasons = [],
  editLostReasons,
}: {
  dealId: string;
  /** What the move dialogs call the deal: its company, else its title. */
  dealName: string;
  stages: StageOpt[];
  currentStageId: string;
  steps: JourneyStepView[];
  /** The last step: open, or the won or lost stage the deal sits in. */
  outcome: { state: "open" | "won" | "lost"; label: string; meta: string | null };
  /** Every move with who made it, for the History dialog. */
  history: ReactNode;
  /** The instance's lost reasons, offered as one-click answers (Anselm). */
  lostReasons?: readonly LostReasonOption[];
  /** An admin's "Edit list…" for them. */
  editLostReasons?: ReactNode;
}) {
  const t = useTranslations("deals.page.journey");
  const tr = useTranslations("record.journey");
  const tc = useTranslations("common");
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [moveDialog, checkMove] = useDealMoveCheck();
  const [fillDialog, askFill] = useRequiredFill("deal");
  const [losing, setLosing] = useState<StageOpt | null>(null);
  const [reason, setReason] = useState("");
  const [showHistory, setShowHistory] = useState(false);
  // The open stage being moved to, shown as reached while the move saves. A
  // win or a loss waits for the answer: the outcome is not a step to draw early.
  const [moving, setMoving] = useOptimistic<string | null>(null);
  const shownStageId = moving ?? currentStageId;
  const shown = moving ? movedTo(steps, steps.findIndex((s) => s.id === moving)) : steps;

  const open = stages.filter((s) => !s.isWon && !s.isLost);
  // A pipeline may count several stages as won or lost (DEAL-15): each is offered.
  const won = stages.filter((s) => s.isWon);
  const lost = stages.filter((s) => s.isLost);
  const at = open.findIndex((s) => s.id === shownStageId);
  // The way forward: the next open stage, or the win from the last one. A
  // closed deal has none, and offers neither outcome: the state machine refuses
  // won to lost and back, so it is reopened first.
  const next = at < 0 ? undefined : (open[at + 1] ?? won[0]);
  const closed = at < 0;
  // A lost deal comes back as one press: into the stage it was lost from, else
  // the first. The move asks the usual move-back question first.
  const reopen =
    lost.some((s) => s.id === currentStageId) ? (open.find((s) => steps.some((step) => step.id === s.id && step.lostHere)) ?? open[0]) : undefined;

  const move = async (stage: StageOpt, lostReason?: string) => {
    if (stage.id === currentStageId) return;
    // A loss was asked in the lost dialog already; every other move asks here.
    const current = stages.find((s) => s.id === currentStageId);
    const checked = stage.isLost ? {} : current ? await checkMove(stages, current, stage, dealName) : {};
    if (!checked) return;
    send(stage, { lostReason, ...checked });
  };
  const send = (stage: StageOpt, checked: { lostReason?: string; earlierMoveWasMistake?: boolean }) => {
    setError(null);
    startTransition(async () => {
      if (!stage.isWon && !stage.isLost) setMoving(stage.id);
      // The action redraws this page in its own answer: no refresh after it.
      try {
        const result = await moveDealAction({ dealId, toStageId: stage.id, ...checked });
        // A win waits for the answer before the track draws it, so the toast
        // is what says it landed (the board says the same).
        if (result.ok && stage.isWon) toast(t("won", { name: dealName }), { tone: "success" });
        // A stage that needs a blank required field (Corwin): fill it in, then the move again.
        if (!result.ok && result.missing?.length) {
          void askFill({
            sentence: result.error ?? "",
            missing: result.missing,
            href: `/deals/${dealId}`,
            save: (form) => updateDealAction(dealId, {}, form),
          }).then((filled) => (filled ? send(stage, checked) : setError(result.error ?? null)));
        } else if (!result.ok && result.error) setError(result.error);
      } catch (failure) {
        toastError(t("moveFailed"), failure);
      }
    });
  };
  const pick = (stage: StageOpt) => {
    if (!stage.isLost) return void move(stage);
    setReason("");
    setLosing(stage);
  };

  return (
    <div className="flex flex-col gap-5 xl:flex-row xl:items-start">
      <JourneyTrack
        label={t("label")}
        pending={pending}
        steps={[
          ...shown.map((s) => ({
            key: s.id,
            label: s.name,
            weight: s.weight,
            state: s.state,
            meta: s.meta,
            alert: s.lostHere ? t("lostHere") : null,
          })),
          { key: "outcome", label: outcome.label, state: outcome.state === "open" ? "upcoming" : outcome.state, meta: outcome.meta },
        ]}
      />

      <StageControls
        pending={pending}
        primary={
          next ? (
            <button type="button" disabled={pending} className={buttonClass({ variant: "primary" })} onClick={() => pick(next)}>
              {tr("moveTo", { stage: next.name })}
              <ArrowRight className="size-4" aria-hidden />
            </button>
          ) : reopen ? (
            <button type="button" disabled={pending} className={buttonClass({ variant: "primary" })} onClick={() => pick(reopen)}>
              <RotateCcw className="size-4" aria-hidden />
              {t("reopenAt", { stage: reopen.name })}
            </button>
          ) : null
        }
        change={{
          label: tr("change"),
          items: (
            <>
              {open.map((s, i) =>
                s.id === shownStageId || s.id === next?.id || s.id === reopen?.id ? null : (
                  <MenuItem key={s.id} onSelect={() => pick(s)}>
                    <span className="w-4 text-center text-xs tabular-nums text-muted-foreground">{i + 1}</span>
                    {s.name}
                  </MenuItem>
                ),
              )}
              {closed
                ? null
                : won.map((s) =>
                    s.id === next?.id ? null : (
                      <MenuItem key={s.id} onSelect={() => pick(s)}>
                        <Trophy size={15} aria-hidden />
                        {s.name}
                      </MenuItem>
                    ),
                  )}
              {closed
                ? null
                : lost.map((s) => (
                    <MenuItem key={s.id} tone="danger" onSelect={() => pick(s)}>
                      <XCircle size={15} aria-hidden />
                      {s.name}
                    </MenuItem>
                  ))}
            </>
          ),
        }}
        history={{ label: tr("history"), open: () => setShowHistory(true) }}
      />

      {error ? (
        <p className="text-xs text-danger-600 xl:basis-full" role="alert">
          {error}{" "}
          {error.startsWith("Pulse qualification has not completed") ? (
            <Link href="/settings/jobs" className="font-semibold underline">
              Open Job queue
            </Link>
          ) : null}
        </p>
      ) : null}
      {moveDialog}
      {fillDialog}
      <Dialog open={losing !== null} onClose={() => setLosing(null)}>
        <DialogContent size="sm" role="alertdialog">
          <DialogTitle>{t("lostTitle", { name: dealName })}</DialogTitle>
          <DialogDescription className="fx-dialog-message">{t("lostMessage")}</DialogDescription>
          {/* Outside the form: the list editor has forms of its own, and a submit in it must never close the deal. */}
          {editLostReasons ? <div className="mt-3 flex justify-end">{editLostReasons}</div> : null}
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const stage = losing;
              setLosing(null);
              if (stage) void move(stage, reason.trim() || undefined);
            }}
          >
            <ReasonChips reasons={lostReasons} value={reason} onPick={setReason} />
            <label className="mt-4 block">
              <span className="mb-1 block text-xs font-medium text-muted-foreground">{t("lostReason")}</span>
              {/* A textarea, so a held Enter writes a line and never closes the deal. */}
              <textarea
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                rows={2}
                maxLength={500}
                data-autofocus
                placeholder={t("lostReasonPlaceholder")}
                className="fx-textarea block w-full"
              />
            </label>
            <DialogFooter>
              <button type="button" className="fx-btn" onClick={() => setLosing(null)}>
                {tc("cancel")}
              </button>
              <button type="submit" className="fx-btn fx-btn-danger">
                {t("lostConfirm")}
              </button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog open={showHistory} onClose={() => setShowHistory(false)}>
        <ModalContent title={tr("history")} description={tr("historyHint")}>
          {history}
        </ModalContent>
      </Dialog>
    </div>
  );
}
