"use client";

import { useRef, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { ArchiveRestore, Check, Ellipsis, EyeOff, RotateCcw } from "lucide-react";
import { useConfirm } from "@brand/react/Dialog";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@brand/react/Popover";
import { buttonClass, Field, Input, Select, Textarea } from "@brand/react/controls";
import { DateTimeField, useZoneHint } from "@/components/fields";
import { ModalFooter } from "@/components/modal";
import { useActionState, useCloseDialogOnSuccess } from "@/components/toasts";
import { toastError } from "@brand/react/toast-store";
import type { ActionState } from "@codefox/shared/http/action";
import { completeTaskAction, reopenTaskAction } from "@/app/(crm)/timeline-actions";
import { setTaskDismissedAction, updateTaskAction } from "@/app/(crm)/task-actions";

/** The header's main action: Complete an open task, Reopen a done one. */
export function TaskDoneButton({ taskId, done }: { taskId: string; done: boolean }) {
  const t = useTranslations("tasks.detail");
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      disabled={pending}
      onClick={() =>
        start(async () => {
          // The action redraws this page in its own answer; a refresh after it
          // drew the page twice. Only a failure, which redraws nothing, refreshes.
          try {
            await (done ? reopenTaskAction(taskId) : completeTaskAction(taskId));
          } catch (error) {
            toastError(t("menu.failed"), error);
            router.refresh();
          }
        })
      }
      className={buttonClass({ variant: done ? "secondary" : "primary", className: pending ? "opacity-60" : undefined })}
    >
      {done ? <RotateCcw className="size-4" aria-hidden /> : <Check className="size-4" aria-hidden />}
      {done ? t("reopen") : t("complete")}
    </button>
  );
}

/** The rare actions behind More: Dismiss an open task, Restore a dismissed one, each asked first. */
export function TaskMenu({ taskId, dismissed }: { taskId: string; dismissed: boolean }) {
  const t = useTranslations("tasks.detail.menu");
  const router = useRouter();
  const confirm = useConfirm();
  const [pending, start] = useTransition();
  const ask = () =>
    void confirm(
      dismissed
        ? { title: t("restoreTitle"), message: t("restoreMessage"), confirmLabel: t("restore") }
        : { title: t("dismissTitle"), message: t("dismissMessage"), confirmLabel: t("dismiss") },
    ).then((yes) => {
      if (!yes) return;
      start(async () => {
        const result = await setTaskDismissedAction(taskId, !dismissed);
        // A refusal redraws nothing, so it refreshes; a success came back drawn.
        if (result.error) {
          toastError(t("failed"), new Error(result.error));
          router.refresh();
        }
      });
    });
  return (
    <Menu>
      <MenuTrigger className={buttonClass({ className: pending ? "opacity-60" : undefined })} aria-label={t("label")} title={t("label")}>
        <Ellipsis className="size-4" aria-hidden />
      </MenuTrigger>
      <MenuContent align="end" aria-label={t("label")}>
        <MenuItem tone={dismissed ? undefined : "danger"} onSelect={ask}>
          {dismissed ? <ArchiveRestore size={15} aria-hidden /> : <EyeOff size={15} aria-hidden />}
          {dismissed ? t("restore") : t("dismiss")}
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}

/** The one Edit dialog: title, notes, due date (on the business clock) and owner. */
export function EditTaskForm({
  taskId,
  defaults,
  dueLocked,
  people,
}: {
  taskId: string;
  /** `due` is "YYYY-MM-DDTHH:MM" on the business clock, or "". */
  defaults: { title: string; body: string; due: string; ownerId: string };
  /** A first-response task: the SLA owns its date. */
  dueLocked: boolean;
  people: Array<{ id: string; name: string }>;
}) {
  const t = useTranslations("tasks.detail");
  const tc = useTranslations("common");
  const formRef = useRef<HTMLFormElement>(null);
  const [state, action, pending] = useActionState<ActionState, FormData>(updateTaskAction.bind(null, taskId), {});
  const toastWords = useTranslations("common.toast");
  useCloseDialogOnSuccess(formRef, pending, state.error, toastWords("taskSaved"));
  const zone = useZoneHint();
  return (
    <form ref={formRef} action={action} className="space-y-4">
      <Field label={t("fields.title")}>
        <Input name="title" required maxLength={300} defaultValue={defaults.title} data-autofocus />
      </Field>
      <Field label={t("fields.notes")}>
        <Textarea name="body" rows={5} maxLength={4000} defaultValue={defaults.body} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Field label={t("fields.due")} hint={dueLocked ? t("dueLocked") : zone}>
          <DateTimeField name="dueAt" defaultValue={defaults.due} disabled={dueLocked} />
        </Field>
        <Field label={t("fields.owner")}>
          <Select name="ownerId" defaultValue={defaults.ownerId}>
            <option value="">{tc("unassigned")}</option>
            {people.map((person) => (
              <option key={person.id} value={person.id}>
                {person.name}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      {dueLocked ? <input type="hidden" name="dueLocked" value="1" /> : null}
      <ModalFooter label={t("saveTask")} error={state.error} />
    </form>
  );
}
