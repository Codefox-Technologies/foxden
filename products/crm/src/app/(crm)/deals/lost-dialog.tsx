"use client";

import { useCallback, useId, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@brand/react/Dialog";
import { buttonClass } from "@brand/react/controls";
import { Textarea } from "@/components/ui";

interface LostMove {
  name: string;
  from: string;
  to: string;
}

/**
 * "Close it as lost?", with the reason in the same dialog.
 *
 * The board asked twice for a loss: the browser's own prompt for a reason,
 * then the move check's "Are you sure?". This one dialog is both: Cancel (or
 * Escape) resolves to null and nothing moves; Close as lost resolves to what
 * the move carries. A loss is never a move back, so the move check has nothing
 * else it would have asked (`dealMoveQuestion`).
 */
export function useLostReason(
  reasons: readonly LostReasonOption[] = [],
  editList?: ReactNode,
): [ReactNode, (move: LostMove) => Promise<{ lostReason?: string } | null>] {
  const t = useTranslations("deals.list.lost");
  const tc = useTranslations("common");
  const field = useId();
  const [reason, setReason] = useState("");
  const [request, setRequest] = useState<{ move: LostMove; resolve: (answer: { lostReason?: string } | null) => void } | null>(null);
  const ask = useCallback(
    (move: LostMove) =>
      new Promise<{ lostReason?: string } | null>((resolve) => {
        setReason("");
        setRequest((previous) => {
          previous?.resolve(null);
          return { move, resolve };
        });
      }),
    [],
  );
  const settle = (answer: { lostReason?: string } | null) => {
    request?.resolve(answer);
    setRequest(null);
  };
  const dialog = (
    <Dialog open={!!request} onClose={() => settle(null)}>
      <DialogContent role="alertdialog">
        {request ? (
          <>
            <DialogTitle>{t("title", { name: request.move.name })}</DialogTitle>
            <DialogDescription>{t("hint", { from: request.move.from, to: request.move.to })}</DialogDescription>
          </>
        ) : null}
        {/* Outside the form: the list editor has forms of its own, and a submit in it must never close the deal. */}
        {editList ? <div className="mt-3 flex justify-end">{editList}</div> : null}
        <form
          className="mt-4"
          onSubmit={(event) => {
            event.preventDefault();
            settle(reason.trim() ? { lostReason: reason.trim() } : {});
          }}
        >
          <label htmlFor={field} className="text-sm font-medium">
            {t("reason")}
          </label>
          <ReasonChips reasons={reasons} value={reason} onPick={setReason} />
          <Textarea
            id={field}
            className="mt-1.5"
            rows={3}
            value={reason}
            placeholder={t("placeholder")}
            onChange={(event) => setReason(event.target.value)}
            data-autofocus=""
          />
          <DialogFooter>
            <button type="button" className={buttonClass()} onClick={() => settle(null)}>
              {tc("cancel")}
            </button>
            <button type="submit" className={buttonClass({ variant: "danger" })}>
              {t("confirm")}
            </button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
  return [dialog, ask];
}

export interface LostReasonOption {
  value: string;
  label: string;
}

/**
 * The instance's lost reasons (Anselm), as one-click answers above the
 * free text: a click writes the reason's name, which the funnel's "lost by
 * reason" groups on. With no reasons on the list nothing shows, as before.
 */
export function ReasonChips({ reasons, value, onPick }: { reasons: readonly LostReasonOption[]; value: string; onPick: (label: string) => void }) {
  if (!reasons.length) return null;
  return (
    <div className="mt-1.5 flex flex-wrap gap-1.5">
      {reasons.map((r) => (
        <button
          key={r.value}
          type="button"
          aria-pressed={value.trim() === r.label}
          onClick={() => onPick(r.label)}
          className={buttonClass({ variant: value.trim() === r.label ? "primary" : "secondary", size: "xs" })}
        >
          {r.label}
        </button>
      ))}
    </div>
  );
}
