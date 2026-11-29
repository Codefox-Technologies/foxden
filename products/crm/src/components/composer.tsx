"use client";

import { useRef, useState } from "react";
import { useActionState } from "@/components/toasts";
import { useTranslations } from "next-intl";
import { logActivityAction, type ComposerState } from "@/app/(crm)/timeline-actions";
import { cx } from "@/components/ui";
import { CalendarDays, NotebookPen, Phone } from "lucide-react";
import { SubmitChordHint, useChordFormSubmit } from "@brand/react/submit-chord";
import { TemplatePicker } from "@/components/template-picker";
import { Field, Input } from "@brand/react/controls";
import { Choices } from "@/components/fields";
import { ModalFooter } from "@/components/modal";

/** Flatten a template's HTML body into plain text for the activity note. */
function htmlToText(html: string): string {
  if (typeof document === "undefined") return html;
  const el = document.createElement("div");
  el.innerHTML = html
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<\/(p|div|li|h[1-6])>/gi, "\n");
  return (el.textContent ?? "").replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * Enriched activity composer: note / meeting / call with optional
 * participants, duration, outcome — and a linked follow-up task
 * spawned straight from the composer.
 */
export function Composer({
  contactId,
  dealId,
  companyId,
  dialog = false,
}: {
  contactId?: string;
  dealId?: string;
  /** The company page: logged against the company itself. */
  companyId?: string;
  /** Opt-in: drawn inside a dialog (the opportunity page), so the note takes the focus and a logged activity closes it. */
  dialog?: boolean;
}) {
  const t = useTranslations("composer");
  const [state, action, pending] = useActionState<ComposerState, FormData>(
    async (prev, formData) => {
      const result = await logActivityAction(prev, formData);
      if (result.ok) {
        formRef.current?.reset();
        setKind("note");
        setShowFollowUp(false);
        if (dialog) formRef.current?.closest("dialog")?.close();
      }
      return result;
    },
    {},
  );
  const formRef = useRef<HTMLFormElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const [kind, setKind] = useState<"note" | "meeting" | "call">("note");
  const [showFollowUp, setShowFollowUp] = useState(false);

  const enriched = kind !== "note";
  // Cmd/Ctrl+Enter logs the activity. Bound on the form, so it fires from the
  // participants and outcome fields too, not only from the note body.
  const onChordKeyDown = useChordFormSubmit(!pending);

  return (
    <form
      ref={formRef}
      action={action}
      onKeyDown={onChordKeyDown}
      className={dialog ? "space-y-4" : "space-y-4 rounded-xl border bg-card p-4"}
    >
      {contactId ? <input type="hidden" name="contactId" value={contactId} /> : null}
      {dealId ? <input type="hidden" name="dealId" value={dealId} /> : null}
      {companyId ? <input type="hidden" name="companyId" value={companyId} /> : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Choices
          name="kind"
          label={t("kind")}
          value={kind}
          onChange={setKind}
          options={[
            { value: "note", label: t("note"), icon: <NotebookPen aria-hidden /> },
            { value: "meeting", label: t("meeting"), icon: <CalendarDays aria-hidden /> },
            { value: "call", label: t("call"), icon: <Phone aria-hidden /> },
          ]}
        />
        <TemplatePicker
          onSelect={(tpl) => {
            const field = bodyRef.current;
            if (!field) return;
            field.value = htmlToText(tpl.bodyHtml);
            field.focus();
          }}
        />
      </div>

      <Field label={t(kind)} className="[&>.fx-label]:sr-only">
        <textarea
          ref={bodyRef}
          name="body"
          required
          rows={4}
          data-autofocus={dialog || undefined}
          placeholder={
            kind === "note"
              ? t("notePlaceholder")
              : kind === "meeting"
                ? t("meetingPlaceholder")
                : t("callPlaceholder")
          }
          className="fx-textarea block w-full"
        />
      </Field>

      {enriched ? (
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label={t("participants")} className="sm:col-span-2">
            <Input name="participants" />
          </Field>
          <Field label={t("duration")}>
            <Input name="durationMinutes" type="number" min={0} inputMode="numeric" />
          </Field>
          <Field label={t("outcome")} className="sm:col-span-3">
            <Input name="outcomeSummary" />
          </Field>
        </div>
      ) : null}

      {showFollowUp ? (
        <div className="grid gap-3 rounded-lg border border-[var(--fx-line-soft)] bg-[var(--fx-surface-tint)] p-3 sm:grid-cols-[minmax(0,1fr)_auto]">
          <Field label={t("followUpTitle")}>
            <Input name="followUpTitle" data-autofocus />
          </Field>
          <Field label={t("followUpDue")}>
            <span className="flex items-center gap-2 text-sm text-muted-foreground">
              <Input name="followUpDays" type="number" min={0} max={90} defaultValue={1} inputMode="numeric" className="w-20" aria-label={t("followUpDue")} />
              {t("followUpDays")}
            </span>
          </Field>
        </div>
      ) : null}

      <ModalFooter
        label={
          <>
            {t("logActivity")}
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
            {showFollowUp ? t("removeFollowUp") : t("addFollowUp")}
          </button>
        }
      />
    </form>
  );
}
