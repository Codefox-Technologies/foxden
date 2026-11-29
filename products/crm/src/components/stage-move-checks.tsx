"use client";

import { useCallback, useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  useConfirm,
} from "@brand/react/Dialog";
import { dealMoveQuestion, type StagePlace } from "@/modules/pipelines/stage-moves";

/** Whose move it is and the stages on each side of it, as the dialogs name them. */
interface Move {
  name: string;
  from: string;
  to: string;
}

type NamedStage = StagePlace & { name: string };

/**
 * "Was the earlier move a mistake?", asked before a person moves a lead or an
 * opportunity back. Three answers, so it is ConfirmDialog's parts rather than
 * `useConfirm`: Yes and No both make the move and are recorded on it; Cancel
 * (or Escape) makes none and resolves to null.
 */
export function useEarlierMoveQuestion(): [ReactNode, (move: Move) => Promise<boolean | null>] {
  const t = useTranslations("stageMoves");
  const tc = useTranslations("common");
  const [request, setRequest] = useState<{ move: Move; resolve: (answer: boolean | null) => void } | null>(null);
  const ask = useCallback(
    (move: Move) =>
      new Promise<boolean | null>((resolve) => {
        setRequest((previous) => {
          previous?.resolve(null);
          return { move, resolve };
        });
      }),
    [],
  );
  const settle = (answer: boolean | null) => {
    request?.resolve(answer);
    setRequest(null);
  };
  const dialog = (
    <Dialog open={!!request} onClose={() => settle(null)}>
      {/* ConfirmDialog's 400px would wrap three answers onto two rows. */}
      <DialogContent role="alertdialog">
        <DialogTitle>{t("mistakeTitle")}</DialogTitle>
        {request ? (
          <DialogDescription className="fx-dialog-message">{t("mistakeMessage", { ...request.move })}</DialogDescription>
        ) : null}
        <DialogFooter>
          {/* Cancel holds the focus, as on a destructive ConfirmDialog: Enter on
              a question nobody has read yet answers nothing. No and Yes look
              alike, so neither reads as the default: a Yes voids a step that
              may really have happened. */}
          <button type="button" className="fx-btn" data-autofocus="" onClick={() => settle(null)}>
            {tc("cancel")}
          </button>
          <button type="button" className="fx-btn" onClick={() => settle(false)}>
            {t("mistakeNo")}
          </button>
          <button type="button" className="fx-btn" onClick={() => settle(true)}>
            {t("mistakeYes")}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
  return [dialog, ask];
}

/**
 * What the board and the opportunity page ask before a deal moves
 * (`dealMoveQuestion`): "Are you sure?" before a skip or a close, "Was the
 * earlier move a mistake?" before a move back. Resolves to what the move
 * carries, or null when the person cancelled and nothing moves.
 */
export function useDealMoveCheck(): [
  ReactNode,
  (stages: readonly NamedStage[], from: NamedStage, to: NamedStage, name: string) => Promise<{ earlierMoveWasMistake?: boolean } | null>,
] {
  const t = useTranslations("stageMoves");
  const tc = useTranslations("common");
  const locale = useLocale();
  const confirm = useConfirm();
  const [dialog, askBack] = useEarlierMoveQuestion();
  const check = useCallback(
    async (stages: readonly NamedStage[], from: NamedStage, to: NamedStage, name: string) => {
      const question = dealMoveQuestion(stages, from, to);
      if (!question) return {};
      const move = { name, from: from.name, to: to.name };
      if (question.ask === "back") {
        const answer = await askBack(move);
        return answer === null ? null : { earlierMoveWasMistake: answer };
      }
      const skipped = new Intl.ListFormat(locale, { type: "conjunction" }).format(question.skipped.map((s) => s.name));
      const ok = await confirm({
        title: question.skipped.length > 0 ? t("sureSkipping", { ...move, skipped }) : t("sure", move),
        confirmLabel: t("move"),
        cancelLabel: tc("cancel"),
        // A loss takes the deal out of the open pipeline, so Cancel holds the
        // focus and a held Enter on Lost moves nothing. A win or a skip focuses Move.
        tone: to.isLost ? "danger" : "primary",
      });
      return ok ? {} : null;
    },
    [askBack, confirm, locale, t, tc],
  );
  return [dialog, check];
}
