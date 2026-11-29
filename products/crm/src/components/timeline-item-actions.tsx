"use client";

import { toast } from "@brand/react/toast-store";
import { useToastError } from "@/components/toasts";
import { useState, useTransition } from "react";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { Dialog, DialogContent } from "@brand/react/Dialog";
import { RowActions } from "@brand/react/RowActions";
import { SubmitChordHint, SUBMIT_CHORD_ARIA, useChordFormSubmit } from "@brand/react/submit-chord";
import { deleteActivityAction, editActivityAction } from "@/app/(crm)/timeline-actions";
import { buttonClass } from "@brand/react/controls";

/**
 * Per-entry ⋯ menu on the unified timeline. Any logged-in user may edit or
 * delete a note / meeting / call entry (shared team timeline; the server
 * actions enforce the kind allow-list). Calls are delete-only here — their notes
 * are edited in Reports → Call Activity so `calls.ai_notes` stays the source of
 * truth; editing the mirrored body directly would desync it.
 */
export function TimelineItemActions({
  activityId,
  kind,
  title,
  body,
}: {
  activityId: string;
  kind: string;
  title: string;
  body: string | null;
}) {
  const t = useTranslations("common");
  const tt = useTranslations("timeline");
  const path = usePathname();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(body ?? "");
  const [pending, start] = useTransition();
  const toastWords = useTranslations("common.toast");
  const fail = useToastError();
  // Cmd/Ctrl+Enter saves the edited note without reaching for the mouse.
  const onChordKeyDown = useChordFormSubmit(!pending);
  const canEdit = kind === "note" || kind === "meeting";

  return (
    <span className="ml-1 inline-flex items-center align-middle">
      <RowActions
        size="xs"
        label={t("rowActions", { name: title })}
        actions={[
          {
            label: t("edit"),
            hidden: !canEdit,
            run: () => {
              setDraft(body ?? "");
              setEditing(true);
            },
          },
          {
            label: t("delete"),
            tone: "danger",
            run: () => deleteActivityAction(activityId, path),
            done: toastWords("deleted"),
            confirm: { title: tt("deleteConfirmTitle"), message: tt("deleteConfirm"), confirmLabel: t("delete") },
          },
        ]}
      />

      {editing ? (
        <Dialog open onClose={() => setEditing(false)}>
<DialogContent size="md" className="fx-dialog-flush">
          <form
            action={(fd) =>
              start(async () => {
                // Its revalidation redraws the page in the action's answer.
                try {
                  await editActivityAction(fd);
                  setEditing(false);
                  toast(toastWords("saved"), { tone: "success" });
                } catch (error) {
                  fail(toastWords("failed"), error);
                }
              })
            }
            onKeyDown={onChordKeyDown}
            className="flex flex-col gap-3 p-5"
          >
            <div className="text-sm font-semibold text-foreground">{t("edit")}</div>
            <input type="hidden" name="activityId" value={activityId} />
            <input type="hidden" name="path" value={path} />
            <textarea
              name="body"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              rows={6}
              className="fx-textarea resize-y"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditing(false)}
                className="fx-press rounded-lg px-3 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
              >
                {t("cancel")}
              </button>
              <button
                type="submit"
                disabled={pending || !draft.trim()}
                aria-keyshortcuts={SUBMIT_CHORD_ARIA}
                className={buttonClass({ variant: "primary", size: "sm" })}
              >
                {pending ? t("saving") : t("save")}
                {!pending && <SubmitChordHint className="fx-kbd" />}
              </button>
            </div>
          </form>
        </DialogContent>
</Dialog>
      ) : null}
    </span>
  );
}
