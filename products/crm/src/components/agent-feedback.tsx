"use client";

import { useEffect, useRef } from "react";
import { useTranslations } from "next-intl";
import { BotMessageSquare } from "lucide-react";
import { useActionState, useCloseDialogOnSuccess } from "@/components/toasts";
import { buttonClass, Field, Textarea } from "@brand/react/controls";
import {
  Dialog,
  DialogClose,
  DialogFooter,
  DialogTrigger,
} from "@brand/react/Dialog";
import { ModalContent } from "@/components/modal";
import { SubmitChordHint, SUBMIT_CHORD_ARIA, useChordFormSubmit } from "@brand/react/submit-chord";
import { toast } from "@brand/react/Toaster";
import { sendAgentFeedbackAction, type AgentFeedbackState } from "@/app/(crm)/leads/actions";

/**
 * Feedback to the outbound agents on one lead: a button where the lead's
 * message is, a dialog to write it in, and a toast with the post in Slack once
 * it is there. The page draws it only while the agents' channel is connected.
 */
export function AgentFeedbackButton({ leadId, name }: { leadId: string; name: string }) {
  const t = useTranslations("leads.agentFeedback");
  return (
    <Dialog>
      <DialogTrigger className={buttonClass({ size: "sm" })}>
        <BotMessageSquare className="size-4" aria-hidden />
        {t("button")}
      </DialogTrigger>
      <ModalContent title={t("title")} description={t("description", { name })} closeLabel={t("close")} icon={<BotMessageSquare />}>
        <FeedbackForm leadId={leadId} />
      </ModalContent>
    </Dialog>
  );
}

function FeedbackForm({ leadId }: { leadId: string }) {
  const t = useTranslations("leads.agentFeedback");
  const formRef = useRef<HTMLFormElement>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const [state, action, pending] = useActionState<AgentFeedbackState, FormData>(
    sendAgentFeedbackAction.bind(null, leadId),
    {},
  );
  useCloseDialogOnSuccess(formRef, pending, state.error, false);
  const onChord = useChordFormSubmit(!pending);

  // Each settled send is a new state object, so this runs once per send; the
  // translator is configuration, not an event.
  useEffect(() => {
    if (state.error) {
      errorRef.current?.focus();
      return;
    }
    if (!state.ok) return;
    const permalink = state.permalink;
    toast(state.alreadySent ? t("alreadySent") : t("sent"), {
      tone: "success",
      description: t("sentDescription"),
      action: permalink
        ? { label: t("openInSlack"), onClick: () => window.open(permalink, "_blank", "noopener,noreferrer") }
        : undefined,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

  return (
    <form ref={formRef} action={action} onKeyDown={onChord} aria-busy={pending || undefined} className="mt-4 space-y-3">
      <Field label={t("label")} hint={t("hint")}>
        <Textarea
          name="text"
          rows={5}
          required
          maxLength={4000}
          placeholder={t("placeholder")}
          defaultValue={state.values?.text ?? ""}
          data-autofocus
        />
      </Field>
      {state.error ? (
        <p ref={errorRef} role="alert" tabIndex={-1} className="text-sm text-danger-600">
          {state.error}
        </p>
      ) : null}
      <DialogFooter>
        <DialogClose className={buttonClass({ variant: "ghost" })}>{t("cancel")}</DialogClose>
        <button
          type="submit"
          disabled={pending}
          aria-keyshortcuts={SUBMIT_CHORD_ARIA}
          className={buttonClass({ variant: "primary" })}
        >
          {pending ? t("sending") : t("send")}
          {!pending && <SubmitChordHint className="fx-kbd" />}
        </button>
      </DialogFooter>
    </form>
  );
}
