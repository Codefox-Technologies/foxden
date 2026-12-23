"use client";

import { Mail, Phone } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { createTaskAction } from "@/app/(crm)/task-actions";
import { cx } from "@/components/ui";
import type { ActionState } from "@codefox/shared/http/action";
import { useActionState, useCloseDialogOnSuccess } from "@/components/toasts";
import { Field, Input } from "@brand/react/controls";
import { Choices, DateTimeField, useZoneHint } from "@/components/fields";
import { ModalFooter } from "@/components/modal";

export interface TaskItem {
  id: string;
  title: string;
  kind: string | null; // 'call' | 'email' | null
  isSla: boolean;
  isRebook: boolean;
  dueLabel: string | null;
  dueDay?: string | null;
  owner?: string | null;
  about?: { href: string; label: string } | null;
  overdue: boolean;
  completed: boolean;
}

export function LogTaskForm({
  contactId,
  dealId,
  partnerId,
  companyId,
  onDone,
  className,
}: {
  contactId?: string;
  dealId?: string;
  partnerId?: string;
  companyId?: string;
  onDone?: () => void;
  className?: string;
}) {
  const t = useTranslations("taskPanel");
  const formRef = useRef<HTMLFormElement>(null);
  const [kind, setKind] = useState<"call" | "email">("call");
  const [state, action, pending] = useActionState<ActionState, FormData>(
    async (prev, formData) => {
      const result = await createTaskAction(prev, formData);
      if (result.ok) {
        formRef.current?.reset();
        setKind("call");
        onDone?.();
      }
      return result;
    },
    {},
  );
  const toastWords = useTranslations("common.toast");
  useCloseDialogOnSuccess(formRef, pending, state.error, toastWords("taskAdded"));
  const zone = useZoneHint();
  return (
    <form
      ref={formRef}
      action={action}
      className={cx("space-y-4 rounded-xl border border-accent-200/60 bg-accent-50/50 p-3 v9:border-[var(--fx-line)] v9:bg-[var(--fx-panel)]", className)}
    >
      {contactId ? <input type="hidden" name="contactId" value={contactId} /> : null}
      {dealId ? <input type="hidden" name="dealId" value={dealId} /> : null}
      {partnerId ? <input type="hidden" name="partnerId" value={partnerId} /> : null}
      {companyId ? <input type="hidden" name="companyId" value={companyId} /> : null}

      <Field label={t("what")}>
        <Input name="description" required maxLength={300} placeholder={t("descriptionPlaceholder")} data-autofocus />
      </Field>
      <div className="grid gap-4 sm:grid-cols-[auto_minmax(0,1fr)]">
        <div className="fx-field">
          <span className="fx-label">{t("kind")}</span>
          <Choices
            name="kind"
            label={t("kind")}
            value={kind}
            onChange={setKind}
            options={[
              { value: "call", label: t("call"), icon: <Phone aria-hidden /> },
              { value: "email", label: t("email"), icon: <Mail aria-hidden /> },
            ]}
          />
        </div>
        <Field label={t("dueAt")} hint={t("dueHint", { zone })}>
          <DateTimeField name="dueAt" required />
        </Field>
      </div>
      <ModalFooter label={t("schedule")} error={state.error} />
    </form>
  );
}
