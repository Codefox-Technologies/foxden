"use client";

import { useEffect, useState, type RefObject } from "react";
import { useFormStatus } from "react-dom";
import type { ActionState } from "@codefox/shared/http/action";
import { ActionForm as SuiteActionForm, type ActionFormProps } from "@brand/react/ActionForm";
import { Button as SuiteButton, type ButtonProps } from "@brand/react/controls";
import { answered, useToastWords } from "@/components/toasts";

/**
 * Knows when its own form is saving: a submit button is disabled from the click until the action settles,
 * so a second click cannot write twice. `loading` is for a button the caller drives itself. A client
 * component because of `useFormStatus`.
 */
export function Button({ loading, ...props }: ButtonProps) {
  const { pending, action } = useFormStatus();
  // Every submit of a saving form is disabled; the spinner goes on the one that sent it when it carries its
  // own `formAction`. `type` defaults to submit.
  const submit = (props.type ?? "submit") === "submit";
  const mine = submit && pending && (!props.formAction || action === props.formAction);
  return <SuiteButton {...props} disabled={props.disabled || (submit && pending)} loading={loading || mine} />;
}

/**
 * A save answers with a toast: the action's `notice`, else `saved` ("Saved" by default, `false` for none).
 * A refusal stays inline, focused. It does not keep what you typed: React 19 resets a `<form action>` on
 * submit, so a form whose fields have no stored default must echo the submission back (`lib/form-values`).
 */
export function ActionForm<S extends ActionState>({ saved, action, ...props }: ActionFormProps<S> & { saved?: string | false }) {
  const { t, words } = useToastWords();
  // The server action itself until hydration, so the form posts without JavaScript.
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  const answer = hydrated ? answered(action, { failed: t("failed"), saved: saved ?? t("saved"), words }) : action;
  return (
    <SuiteActionForm
      errorClassName="text-sm text-danger-600"
      // The toast says a notice; only a refusal is drawn in the form.
      renderMessage={(message) =>
        message.tone === "error" ? (
          <p ref={message.ref as RefObject<HTMLParagraphElement>} role="alert" tabIndex={-1} className="text-sm text-danger-600">
            {message.text}
          </p>
        ) : null
      }
      {...props}
      action={answer}
    />
  );
}
