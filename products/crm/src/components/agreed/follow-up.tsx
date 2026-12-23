"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Field, Input, Select } from "@brand/react/controls";
import { sendFollowUpAction } from "@/app/(crm)/task-actions";
import { ModalFooter } from "@/components/modal";
import { useActionState, useCloseDialogOnSuccess } from "@/components/toasts";
import type { AgreedOn } from "@/modules/meetings/agreed";

interface Draft {
  contactId: string;
  name: string;
  email: string;
  unsubscribed: boolean;
  subject: string;
  message: string;
}

export function FollowUpForm({ on, meetingId, drafts, again, answersTo, off }: {
  on: AgreedOn; meetingId: string; drafts: Draft[]; again: boolean; answersTo: string; off: string | null;
}) {
  const t = useTranslations("agreed.followUp");
  const formRef = useRef<HTMLFormElement>(null);
  const first = drafts.find((d) => !d.unsubscribed) ?? drafts[0];
  const [message, setMessage] = useState(first?.message ?? "");
  const [state, action, pending] = useActionState<{ error?: string; notice?: string }, FormData>(sendFollowUpAction.bind(null, on, meetingId, again), {});
  useCloseDialogOnSuccess(formRef, pending, state.error, state.notice);
  const why = off ?? (!first ? t("nobody") : first.unsubscribed ? t("unsubscribed", { name: first.name }) : null);
  if (why) return <p className="text-sm text-muted-foreground">{why}</p>;
  return (
    <form ref={formRef} action={action} className="space-y-3">
      <Field label={t("to")}>
        <Select
          name="contactId"
          defaultValue={first!.contactId}
          onChange={(e) => {
            const next = drafts.find((d) => d.contactId === e.target.value);
            if (next && drafts.some((d) => d.message === message)) setMessage(next.message);
          }}
        >
          {drafts.map((d) => (
            <option key={d.contactId} value={d.contactId} disabled={d.unsubscribed}>
              {d.unsubscribed ? t("toUnsubscribed", { name: d.name }) : `${d.name} (${d.email})`}
            </option>
          ))}
        </Select>
      </Field>
      <Field label={t("subjectLabel")}>
        <Input name="subject" defaultValue={first!.subject} required maxLength={200} />
      </Field>
      <Field label={t("messageLabel")}>
        <textarea name="message" className="fx-textarea w-full" rows={14} maxLength={10_000} required value={message} onChange={(e) => setMessage(e.target.value)} />
      </Field>
      <p className="text-xs text-muted-foreground">{t("answers", { email: answersTo })}</p>
      <ModalFooter label={t("send")} error={state.error} />
    </form>
  );
}
