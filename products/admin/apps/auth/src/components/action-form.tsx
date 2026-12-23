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
 * The button is disabled while in flight because a second click shows a confusing refusal ("already granted",
 * "no live grant"). A refusal or a throw also toasts: a form in a drawer or below the fold is otherwise
 * silent.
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
   * The headline, a blank line, then the consequence. Asked through `useConfirm()`, not `window.confirm`, which
   * breaks focus inside a drawer. Without JavaScript the same text becomes a required checkbox (the `<noscript>`
   * below), so a destructive action is always confirmed.
   */
  confirm?: string;
  className?: string;
  /**
   * Hides the button while there is nothing to submit. Presentation only: `requireOwner()` in the action is the
   * authority.
   */
  hideSubmit?: boolean;
  inline?: boolean;
  secondaryAction?: React.ReactNode;
  submitAriaLabel?: string;
  /**
   * The form is the CSS-hidden fallback in `ConsoleRowActions`, shown only without scripts, so its confirmation
   * is drawn directly.
   */
  plainConfirm?: boolean;
  /** For a form the save itself moves or removes: a notice inside it would be gone before anyone reads it. */
  noticeAsToast?: boolean;
}) {
  const formRef = useRef<HTMLFormElement | null>(null);
  // The server action itself until hydration, so the form still posts without JavaScript.
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  const answered = useMemo(
    () => toastFailures(noticeAsToast ? savedThenClose(action, () => {}) : action, submitLabel),
    [action, submitLabel, noticeAsToast],
  );
  const ask = useConfirm();
  // Set for exactly one `requestSubmit()`, so the confirmed submission passes. State would re-render the form in
  // between and lose a half-typed value.
  const confirmed = useRef(false);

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
            {/* `whitespace-pre-line` puts the invitation URL on its own line. */}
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
        // For a browser with no scripts, where the dialog never opens and the form would post on the first press. The
        // browser enforces a required checkbox. React renders `<noscript>` children on the server only.
        plainConfirm ? noscriptConfirm : <noscript>{noscriptConfirm}</noscript>
      )}
    </SuiteActionForm>
  );
}

/**
 * A throw comes back as the form's `error`, with what was typed kept. A redirect is a navigation and passes
 * through.
 */
function toastFailures(action: (state: ActionState, form: FormData) => Promise<ActionState>, label: string) {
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
 * For a form in a dialog: a save closes the dialog and is toasted, because a notice inside it would not be
 * seen. A refusal stays in the form.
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

/** Split out because `useFormStatus` only reports the form it is rendered *inside*. */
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
