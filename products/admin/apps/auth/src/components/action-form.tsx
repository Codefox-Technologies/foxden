"use client";

import { Checkbox } from "@brand/react/Choice";

import { useEffect, useMemo, useRef, useState } from "react";
import { useFormStatus } from "react-dom";
import type { ActionState } from "@codefox/shared/http/action";
import { ActionForm as SuiteActionForm } from "@brand/react/ActionForm";
import { useConfirm } from "@brand/react/Dialog";
import { errorMessage, isRedirect, toast, toastError } from "@brand/react/toast-store";
import { Button, Notice } from "@/components/ui";
import { appMessageForDisplay } from "@/components/app-mark";

/**
 * The suite form (`@brand/react/ActionForm` — the in-flight guard, focus on a
 * refusal, the submit chord) wearing the console: `Notice` for the result, a
 * pending-aware submit button, and a confirm dialog for the destructive ones.
 *
 * The pending state is not polish. Every action in this console changes who can
 * reach a production system, and a button that looks idle after a click invites
 * a second click — which for `grantApp` hits the partial unique index and shows
 * a confusing "already granted", and for `revokeApp` shows "no live grant".
 * Disabling while in flight makes both unreachable.
 *
 * A refusal, or a throw, also answers with the suite's error toast (the den rule: every failed action toasts),
 * while the inline notice stays beside the control. A form in a drawer or below the fold is otherwise silent.
 */
export function ActionForm({
  action,
  children,
  submitLabel,
  tone = "default",
  size = "md",
  confirm,
  className = "",
  hideSubmit = false,
  inline = false,
  secondaryAction,
  submitAriaLabel,
  plainConfirm = false,
  noticeAsToast = false,
}: {
  action: (state: ActionState, form: FormData) => Promise<ActionState>;
  children?: React.ReactNode;
  submitLabel: string;
  tone?: "default" | "primary" | "danger" | "ghost";
  size?: "sm" | "md";
  /**
   * Confirmation text for the destructive actions, as a headline, a blank
   * line, and the consequence — `"Suspend alex@acme.com?\n\nThis revokes …"`.
   *
   * Asked through the suite's `useConfirm()`, a modal `<dialog>`. It was `window.confirm`
   * until the People and Organizations panels became drawers: `window.confirm`
   * called from inside a modal dialog is a second blocking layer, and
   * dismissing it drops focus somewhere the drawer does not control. The
   * properties that made the browser prompt the right call — focus trap, Esc,
   * announced as a dialog, no accidental outside-click dismissal of the
   * *action* — are all `showModal()` behaviours, so styling it costs nothing.
   *
   * Without JavaScript the same text becomes a required checkbox inside the
   * form (see the `<noscript>` below), so a destructive action still cannot be
   * submitted without being confirmed.
   */
  confirm?: string;
  className?: string;
  /**
   * Hide the submit button while the form has nothing to submit.
   *
   * For the inline role controls: a permanently-visible "Change to member" next
   * to a select already reading `member` is a button that does nothing, and a
   * row of those trains an operator to click without reading. The button
   * appearing *is* the signal that something is now pending.
   *
   * It hides the control, it does not disable the action — `requireOwner()` in
   * the action is the authority, and this is presentation.
   */
  hideSubmit?: boolean;
  /** Align a control and its actions without the stacked form margin. */
  inline?: boolean;
  secondaryAction?: React.ReactNode;
  submitAriaLabel?: string;
  /**
   * The form is the CSS-hidden fallback in `ConsoleRowActions`. Draw its
   * confirmation directly, since the whole form appears only without scripts.
   */
  plainConfirm?: boolean;
  /**
   * Say a successful save in a toast instead of the form's own notice: for a form the save itself moves or removes
   * (the first AI key turns the AI page from its setup state into its spend state, so the card is drawn anew and a
   * notice inside it is gone before anyone reads it).
   */
  noticeAsToast?: boolean;
}) {
  const formRef = useRef<HTMLFormElement | null>(null);
  // The server action itself until hydration, so the form still posts without JavaScript (as the suite form does).
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  const answered = useMemo(
    () => toastFailures(noticeAsToast ? savedThenClose(action, () => {}) : action, submitLabel),
    [action, submitLabel, noticeAsToast],
  );
  const ask = useConfirm();
  // Set for exactly one `requestSubmit()`, so the submit handler below lets
  // the confirmed submission through instead of asking a second time. A piece
  // of state would re-render the form between the two, which is how a
  // half-typed role select loses its value on the way to being saved.
  const confirmed = useRef(false);

  // The headline is the first line, the consequence is the rest. One string at
  // the call site keeps the two from drifting apart as separate props.
  const [confirmTitle, ...confirmRest] = (confirm ?? "").split("\n\n");

  const noscriptConfirm = (
    <Checkbox
        name="confirmed"
        required label={<> <span className="whitespace-pre-line">
        <span className="font-medium text-fg">{confirmTitle}</span>
        {confirmRest.length > 0 && `\n${confirmRest.join("\n\n")}`}
      </span> </>} />
  );

  return (
    <SuiteActionForm<ActionState>
      action={hydrated ? answered : action}
      className={className}
      messageAt="end"
      renderMessage={({ tone: result, text, ref }) => (
        <div className="admin-form-message mt-3">
          <Notice ref={ref as React.RefObject<HTMLDivElement>} tone={result === "error" ? "bad" : "good"}>
            {/* `whitespace-pre-line` so the invitation URL lands on its own
                line rather than running into the sentence before it. */}
            <span className="whitespace-pre-line break-words">{appMessageForDisplay(text)}</span>
          </Notice>
        </div>
      )}
      onSubmit={(event) => {
        formRef.current = event.currentTarget;
        if (!confirm || confirmed.current) {
          confirmed.current = false;
          return;
        }
        event.preventDefault();
        void ask({
          title: confirmTitle ?? "",
          message: confirmRest.join("\n\n"),
          confirmLabel: submitLabel,
          tone: tone === "danger" ? "danger" : "primary",
        }).then((ok) => {
          if (!ok) return;
          confirmed.current = true;
          formRef.current?.requestSubmit();
        });
      }}
      footer={inline ? <div className="admin-inline-actions">{!hideSubmit && <Submit label={submitLabel} ariaLabel={submitAriaLabel} tone={tone} size={size} inline />}{secondaryAction}</div> : !hideSubmit && <Submit label={submitLabel} ariaLabel={submitAriaLabel} tone={tone} size={size} />}
    >
      {children}
      {confirm && (
        // The same question for a browser that runs no scripts, where the
        // dialog above never opens and the form would otherwise post on the
        // first press. A required checkbox is enforced by the browser's own
        // constraint validation, so the submit is still refused until the
        // operator has read the consequence and ticked it. React renders
        // `<noscript>` children on the server only, so with scripts on this
        // is never drawn and the dialog stays the one confirmation.
        plainConfirm ? noscriptConfirm : <noscript>{noscriptConfirm}</noscript>
      )}
    </SuiteActionForm>
  );
}

/**
 * The action, answering a refusal or a throw with the suite's error toast titled after the button
 * ("Save brand did not go through"). The refusal is returned as it came, for the inline notice; a throw
 * comes back as the form's `error` with what was typed kept. A redirect is a navigation and passes through.
 */
export function toastFailures(action: (state: ActionState, form: FormData) => Promise<ActionState>, label: string) {
  return async (prev: ActionState, form: FormData): Promise<ActionState> => {
    const failed = `${label} did not go through`;
    try {
      const next = await action(prev, form);
      if (next.error) toastError(failed, appMessageForDisplay(next.error));
      return next;
    } catch (error) {
      if (isRedirect(error)) throw error;
      toastError(failed, error);
      return { ...prev, notice: undefined, error: errorMessage(error) };
    }
  };
}

/**
 * The action of a form that lives in a dialog: when it answers without a refusal, `saved` is called (the dialog
 * closes there) and what the action said is toasted, so the person is told it worked where they can still see it. A
 * notice drawn inside a dialog that stays open is a save nobody sees confirmed ("Edit the brand").
 * A refusal comes back as it is, for the form's own notice, and the dialog stays open on what was typed.
 */
export function savedThenClose(action: (state: ActionState, form: FormData) => Promise<ActionState>, saved: () => void, said = "Saved.") {
  return async (prev: ActionState, form: FormData): Promise<ActionState> => {
    const next = await action(prev, form);
    if (next.error) return next;
    saved();
    toast(appMessageForDisplay(next.notice ?? said), { tone: "success" });
    return {};
  };
}

/** Split out because `useFormStatus` only reports the status of the form it is
 *  rendered *inside* — read in `ActionForm` itself it would always be idle. */
function Submit({
  label,
  tone,
  size,
  inline,
  ariaLabel,
}: {
  label: string;
  inline?: boolean;
  ariaLabel?: string;
  tone: "default" | "primary" | "danger" | "ghost";
  size: "sm" | "md";
}) {
  const { pending } = useFormStatus();
  return (
    <div className={inline || size === "sm" ? "" : "mt-4"}>
      <Button
        aria-label={ariaLabel}
        variant={tone === "default" ? "secondary" : tone}
        size={size === "sm" ? "sm" : "default"}
        loading={pending}
        loadingLabel="Working…"
      >
        {label}
      </Button>
    </div>
  );
}
