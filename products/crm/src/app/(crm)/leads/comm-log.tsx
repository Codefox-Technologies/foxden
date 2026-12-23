"use client";

import { useRef, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Mail, MessageCircle, NotebookPen, Phone } from "lucide-react";
import { Button } from "@/components/ui";
import { SubmitChordHint, useChordFormSubmit } from "@brand/react/submit-chord";
import { useActionState, useCloseDialogOnSuccess } from "@/components/toasts";
import { logLeadCommAction, type LeadActionState } from "./actions";
import { Field, Input, Select } from "@brand/react/controls";
import { Choices } from "@/components/fields";
import { ModalFooter } from "@/components/modal";
import { cx } from "@/components/ui";

/** The channels with a word of their own on the button; any other logs with "Log it". */
const LOG_AS = new Set(["call", "email", "whatsapp", "note"]);

/**
 * A call requires an outcome, offered by the lead's stage. LinkedIn says which way it went instead, the
 * note optional.
 */
export function LeadCommLog({
  leadId,
  stage,
  channels,
  outcomes,
  editChannels,
  editList,
}: {
  leadId: string;
  stage: string;
  channels: Array<{ value: string; label: string }>;
  outcomes: Array<{ value: string; label: string }>;
  editChannels?: ReactNode;
  editList?: ReactNode;
}) {
  const t = useTranslations("leads.comm");
  const tc = useTranslations("composer");
  const [showFollowUp, setShowFollowUp] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const first = channels.some((c) => c.value === "call") ? "call" : (channels[0]?.value ?? "note");
  const [channel, setChannel] = useState<string>(first);
  const label = channels.find((c) => c.value === channel)?.label ?? channel;
  const [state, action, pending] = useActionState<LeadActionState, FormData>(
    async (prev, formData) => {
      const result = await logLeadCommAction(prev, formData);
      if (!result.error) {
        formRef.current?.reset();
        setChannel(first);
        setShowFollowUp(false);
      }
      return result;
    },
    {},
  );
  const onChordKeyDown = useChordFormSubmit(!pending);
  const toastWords = useTranslations("common.toast");
  useCloseDialogOnSuccess(formRef, pending, state.error, toastWords("logged"));

  return (
    <>
    {/* Outside the form: the list editor has forms of its own. */}
    {editChannels || (channel === "call" && editList) ? (
      <div className="mb-1 flex justify-end gap-1">
        {editChannels}
        {channel === "call" ? editList : null}
      </div>
    ) : null}
    <form ref={formRef} action={action} onKeyDown={onChordKeyDown} className="space-y-4">
      <input type="hidden" name="leadId" value={leadId} />

      <Choices
        name="channel"
        label={t("channel")}
        value={channel}
        onChange={setChannel}
        options={channels.map((c) => ({ value: c.value, label: c.label, icon: <ChannelIcon channel={c.value} /> }))}
      />

      <Field label={t("body")} className="[&>.fx-label]:sr-only">
        <textarea
          name="body"
          required={channel !== "linkedin"}
          rows={4}
          data-autofocus
          placeholder={t("placeholder", { channel: label })}
          className="fx-textarea block w-full"
        />
      </Field>
      {channel === "call" ? (
        <>
          <Field label={t("outcomeLabel")}>
            <Select key={stage} name="outcome" required defaultValue="">
              <option value="" disabled>
                {t("outcomePlaceholder")}
              </option>
              {outcomes.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          </Field>
        </>
      ) : channel === "linkedin" ? null : (
        <Field label={t("outcome")}>
          <Input name="outcome" />
        </Field>
      )}

      {showFollowUp ? (
        <div className="grid gap-3 rounded-lg border border-[var(--fx-line-soft)] bg-[var(--fx-surface-tint)] p-3 sm:grid-cols-[minmax(0,1fr)_auto]">
          <Field label={tc("followUpTitle")}>
            <Input name="followUpTitle" required data-autofocus />
          </Field>
          <Field label={tc("followUpDue")}>
            <span className="flex items-center gap-2 text-sm text-muted-foreground">
              <Input name="followUpDays" type="number" min={0} max={90} defaultValue={1} inputMode="numeric" className="w-20" aria-label={tc("followUpDue")} />
              {tc("followUpDays")}
            </span>
          </Field>
        </div>
      ) : null}

      {channel === "linkedin" ? (
        <ModalFooter
          label={
            <>
              {t("logOutreach")}
              <SubmitChordHint className="fx-kbd" />
            </>
          }
          error={state.error}
          extra={
            <button
              type="button"
              onClick={() => setShowFollowUp((v) => !v)}
              className={cx("fx-press text-xs font-medium pointer-coarse:min-h-10", showFollowUp ? "text-accent-700" : "text-muted-foreground hover:text-accent-700")}
            >
              {showFollowUp ? tc("removeFollowUp") : tc("addFollowUp")}
            </button>
          }
          secondary={
            <Button type="submit" name="direction" value="reply" variant="secondary">
              {t("logReply")}
            </Button>
          }
        />
      ) : (
        <ModalFooter
          label={
            <>
              {LOG_AS.has(channel) ? t(`logAs.${channel}`) : t("logAsOther")}
              <SubmitChordHint className="fx-kbd" />
            </>
          }
          error={state.error}
          extra={
            <button
              type="button"
              onClick={() => setShowFollowUp((v) => !v)}
              className={cx("fx-press text-xs font-medium pointer-coarse:min-h-10", showFollowUp ? "text-accent-700" : "text-muted-foreground hover:text-accent-700")}
            >
              {showFollowUp ? tc("removeFollowUp") : tc("addFollowUp")}
            </button>
          }
        />
      )}
    </form>
    </>
  );
}

function ChannelIcon({ channel }: { channel: string }) {
  if (channel === "linkedin") return <span aria-hidden className="text-[11px] font-bold">in</span>;
  const Icon = ({ call: Phone, email: Mail, note: NotebookPen } as Record<string, typeof Phone>)[channel] ?? MessageCircle;
  return <Icon aria-hidden />;
}
