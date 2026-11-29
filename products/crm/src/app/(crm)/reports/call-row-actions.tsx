"use client";

import { toast } from "@brand/react/toast-store";
import { useToastError } from "@/components/toasts";
import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { Dialog, DialogContent } from "@brand/react/Dialog";
import { RowActions } from "@brand/react/RowActions";
import { deleteCallAction, updateCallAction } from "./actions";
import { buttonClass, Select } from "@brand/react/controls";

/**
 * A logged call's ⋯ menu: edit its outcome + notes (Bastian), or delete it.
 * Auto-logged CloudTalk calls default the outcome from the answer state, so
 * editing is how a rep corrects e.g. "call connected" → "meeting booked" and
 * tidies the notes after the fact. Any logged-in user may do either, so there
 * is no permission branch here.
 */
export function CallRowActions({
  callId,
  outcome,
  outcomes,
  notes,
  label,
}: {
  callId: string;
  /** The instance's call outcomes, active ones in its order (Anselm). */
  outcomes: readonly { value: string; label: string }[];
  outcome: string | null;
  notes: string | null;
  label: string;
}) {
  const t = useTranslations("reports");
  const tc = useTranslations("common");
  const tt = useTranslations("common.toast");
  const fail = useToastError();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();

  return (
    <>
      <RowActions
        size="xs"
        label={tc("rowActions", { name: label })}
        actions={[
          { label: t("callEdit"), run: () => setOpen(true) },
          {
            label: t("callDelete"),
            tone: "danger",
            run: deleteCallAction.bind(null, callId),
            done: tc("toast.deleted"),
            confirm: { title: t("callDeleteConfirmTitle"), message: t("callDeleteConfirm"), confirmLabel: tc("delete") },
          },
        ]}
      />
      {open ? (
        <Dialog open onClose={() => setOpen(false)}>
<DialogContent size="md" className="fx-dialog-flush">
          <form
            action={(fd) =>
              start(async () => {
                // The action redraws the tab in its own answer: no refresh after it.
                try {
                  await updateCallAction(fd);
                  setOpen(false);
                  toast(tt("callUpdated"), { tone: "success" });
                } catch (error) {
                  fail(tt("callUpdateFailed"), error);
                }
              })
            }
            className="flex flex-col gap-3 p-5"
          >
            <div>
              <div className="text-sm font-semibold text-foreground">{t("callEditTitle")}</div>
              <div className="mt-0.5 truncate text-xs text-muted-foreground">{label}</div>
            </div>
            <input type="hidden" name="callId" value={callId} />
            <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
              {t("callEditOutcome")}
              <Select
                name="outcome"
                defaultValue={outcome ?? ""}
                className="w-auto"
              >
                <option value="">—</option>
                {outcomes.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </Select>
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
              {t("callEditNotes")}
              <textarea
                name="notes"
                defaultValue={notes ?? ""}
                rows={5}
                placeholder={t("callEditNotesPlaceholder")}
                className="fx-textarea resize-y"
              />
            </label>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="fx-press rounded-lg px-3 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
              >
                {t("callEditCancel")}
              </button>
              <button
                type="submit"
                disabled={pending}
                className={buttonClass({ variant: "primary", size: "sm" })}
              >
                {pending ? t("callEditSaving") : t("callEditSave")}
              </button>
            </div>
          </form>
        </DialogContent>
</Dialog>
      ) : null}
    </>
  );
}
