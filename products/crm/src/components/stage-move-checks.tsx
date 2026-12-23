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
import { formatCentimes } from "@/common/money";
import { DateField } from "@/components/fields";
import { Field } from "@brand/react/controls";
import { quoteFigure } from "@/modules/proposals/quote-figure";
import type { QuoteValueQuestion } from "@/modules/proposals/deal-value";
import { dealMoveQuestion, type StagePlace } from "@/modules/pipelines/stage-moves";

interface Move {
  name: string;
  from: string;
  to: string;
}

type NamedStage = StagePlace & { name: string };

/**
 * Yes and No both make the move and are recorded on it; Cancel (or Escape) makes none and resolves to
 * null.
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
          {/*
           * Cancel holds the focus: Enter on a question nobody has read answers nothing. No and Yes look alike, so
           * neither reads as the default: a Yes voids a step that may really have happened.
           */}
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
 * `askRenewal` asks when a win renews (not where the team hides the date, or it is set). Resolves to what
 * the move carries, or null when the person cancelled and nothing moves.
 */
export function useDealMoveCheck(): [
  ReactNode,
  (stages: readonly NamedStage[], from: NamedStage, to: NamedStage, name: string, askRenewal: boolean) => Promise<{ earlierMoveWasMistake?: boolean; renewsOn?: string } | null>,
] {
  const t = useTranslations("stageMoves");
  const tc = useTranslations("common");
  const locale = useLocale();
  const confirm = useConfirm();
  const [dialog, askBack] = useEarlierMoveQuestion();
  const [winDialog, askWin] = useWinQuestion();
  const check = useCallback(
    async (stages: readonly NamedStage[], from: NamedStage, to: NamedStage, name: string, askRenewal: boolean) => {
      const question = dealMoveQuestion(stages, from, to);
      if (!question) return {};
      const move = { name, from: from.name, to: to.name };
      if (question.ask === "back") {
        const answer = await askBack(move);
        return answer === null ? null : { earlierMoveWasMistake: answer };
      }
      const skipped = new Intl.ListFormat(locale, { type: "conjunction" }).format(question.skipped.map((s) => s.name));
      const title = question.skipped.length > 0 ? t("sureSkipping", { ...move, skipped }) : t("sure", move);
      if (to.isWon && askRenewal) return askWin(title);
      const ok = await confirm({
        title,
        confirmLabel: t("move"),
        cancelLabel: tc("cancel"),
        // A loss takes the deal out of the open pipeline, so Cancel holds the focus and a held Enter on Lost moves
        // nothing.
        tone: to.isLost ? "danger" : "primary",
      });
      return ok ? {} : null;
    },
    [askBack, askWin, confirm, locale, t, tc],
  );
  return [
    <>
      {dialog}
      {winDialog}
    </>,
    check,
  ];
}

/** Asks when the win renews. Left empty, it says nothing. */
function useWinQuestion(): [ReactNode, (title: string) => Promise<{ renewsOn?: string } | null>] {
  const t = useTranslations("stageMoves");
  const tc = useTranslations("common");
  const [request, setRequest] = useState<{ title: string; resolve: (answer: { renewsOn?: string } | null) => void } | null>(null);
  const ask = useCallback((title: string) => new Promise<{ renewsOn?: string } | null>((resolve) => setRequest({ title, resolve })), []);
  const settle = (answer: { renewsOn?: string } | null) => {
    request?.resolve(answer);
    setRequest(null);
  };
  const dialog = (
    <Dialog open={!!request} onClose={() => settle(null)}>
      <DialogContent size="sm">
        <DialogTitle>{request?.title}</DialogTitle>
        <form
          className="mt-4 space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            const renewsOn = String(new FormData(event.currentTarget).get("renewsOn") ?? "");
            settle(renewsOn ? { renewsOn } : {});
          }}
        >
          <Field label={t("winRenews")} hint={t("winRenewsHint")}>
            <DateField name="renewsOn" />
          </Field>
          <DialogFooter>
            <button type="button" className="fx-btn" onClick={() => settle(null)}>
              {tc("cancel")}
            </button>
            <button type="submit" className="fx-btn fx-btn-primary" data-autofocus="">
              {t("move")}
            </button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
  return [dialog, ask];
}

export function useBulkValueQuestion(): [ReactNode, (asked: ReadonlyArray<{ title: string; question: QuoteValueQuestion }>) => Promise<boolean | null>] {
  const t = useTranslations("stageMoves");
  const tc = useTranslations("common");
  const [request, setRequest] = useState<{ asked: ReadonlyArray<{ title: string; question: QuoteValueQuestion }>; resolve: (take: boolean | null) => void } | null>(null);
  const ask = useCallback(
    (asked: ReadonlyArray<{ title: string; question: QuoteValueQuestion }>) => new Promise<boolean | null>((resolve) => setRequest({ asked, resolve })),
    [],
  );
  const settle = (take: boolean | null) => {
    request?.resolve(take);
    setRequest(null);
  };
  const asked = request?.asked ?? [];
  const dialog = (
    <Dialog open={!!request} onClose={() => settle(null)}>
      <DialogContent role="alertdialog">
        <DialogTitle>{t("valuesTitle")}</DialogTitle>
        <DialogDescription className="fx-dialog-message">{t("valuesMessage", { count: asked.length })}</DialogDescription>
        <ul className="mt-3 max-h-60 space-y-1 overflow-y-auto text-sm">
          {asked.map(({ title, question: q }) => (
            <li key={q.quoteId}>
              {t("valuesRow", {
                name: title,
                value: q.valueCentimes ? formatCentimes(q.valueCentimes, q.valueCurrency) : t("valuesNone"),
                no: q.quoteNo,
                total: formatCentimes(q.totalCentimes, q.currency),
              })}
            </li>
          ))}
        </ul>
        <DialogFooter>
          <button type="button" className="fx-btn" data-autofocus="" onClick={() => settle(null)}>
            {tc("cancel")}
          </button>
          <button type="button" className="fx-btn" onClick={() => settle(false)}>
            {t("valuesKeep")}
          </button>
          <button type="button" className="fx-btn" onClick={() => settle(true)}>
            {t("valuesUse")}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
  return [dialog, ask];
}

/**
 * Asked before a win while the quote the customer holds says another figure than the opportunity
 * (`quoteValueOnWin`). Neither figure is the default.
 */
export function useQuoteValueQuestion(): [ReactNode, (question: QuoteValueQuestion) => Promise<string | null>] {
  const t = useTranslations("stageMoves");
  const tc = useTranslations("common");
  const [request, setRequest] = useState<{ question: QuoteValueQuestion; resolve: (answer: string | null) => void } | null>(null);
  const ask = useCallback(
    (question: QuoteValueQuestion) => new Promise<string | null>((resolve) => setRequest({ question, resolve })),
    [],
  );
  const settle = (answer: string | null) => {
    request?.resolve(answer);
    setRequest(null);
  };
  const q = request?.question;
  const total = q ? formatCentimes(q.totalCentimes, q.currency) : "";
  const value = q?.valueCentimes ? formatCentimes(q.valueCentimes, q.valueCurrency) : null;
  const dialog = (
    <Dialog open={!!request} onClose={() => settle(null)}>
      <DialogContent role="alertdialog">
        <DialogTitle>{t("valueTitle")}</DialogTitle>
        {q ? (
          <DialogDescription className="fx-dialog-message">
            {t(q.accepted ? "valueAccepted" : "valueSent", { no: q.quoteNo, total })}{" "}
            {value ? t("valueNow", { value }) : t("valueUnset")}
          </DialogDescription>
        ) : null}
        <DialogFooter>
          <button type="button" className="fx-btn" data-autofocus="" onClick={() => settle(null)}>
            {tc("cancel")}
          </button>
          <button type="button" className="fx-btn" onClick={() => settle("keep")}>
            {value ? t("valueKeep", { value }) : t("valueKeepUnset")}
          </button>
          <button type="button" className="fx-btn" onClick={() => settle(quoteFigure(q!))}>
            {t("valueUse", { total })}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
  return [dialog, ask];
}
