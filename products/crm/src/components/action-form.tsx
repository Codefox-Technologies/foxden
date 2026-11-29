"use client";

import { useEffect, useState, type RefObject } from "react";
import { useFormStatus } from "react-dom";
import type { ActionState } from "@codefox/shared/http/action";
import { ActionForm as SuiteActionForm, type ActionFormProps } from "@brand/react/ActionForm";
import { Button as SuiteButton, type ButtonProps } from "@brand/react/controls";
import { answered, useToastWords } from "@/components/toasts";

/**
 * The suite's `Button`, which also knows when its own form is saving (Dorian,
 * "every click needs a proper loading state"). A submit button inside a
 * `<form action={serverAction}>` spins and is disabled from the click until the
 * action settles, so a second click cannot write twice; `loading` still works
 * for a button the caller drives itself. `@/components/ui` exports this one, so
 * every page that imports `Button` from there gets it. Pending comes from
 * `useFormStatus`, the reason this is a client component and the suite's is not.
 */
export function Button({ loading, ...props }: ButtonProps) {
  const { pending, action } = useFormStatus();
  // Every submit of a saving form is disabled; the spinner goes on the one that
  // sent it when it carries its own `formAction`. `type` defaults to submit.
  const submit = (props.type ?? "submit") === "submit";
  const mine = submit && pending && (!props.formAction || action === props.formAction);
  return <SuiteButton {...props} disabled={props.disabled || (submit && pending)} loading={loading || mine} />;
}

/**
 * The suite's `ActionForm` (`@brand/react/ActionForm`) wearing Fennec's
 * message colours, so the settings pages bind the look once rather than at
 * every call site. The fields stay in the server component as `children`.
 *
 * A save answers with the suite toast (FNC-537): the action's `notice` when it
 * returns one, else `saved` ("Saved" by default; `false` where the page change
 * already says it). A refusal stays inline under the fields, focused, with no
 * toast; a throw toasts and lands there too.
 *
 * What it does not do is keep what you typed: React 19 resets a `<form action>`
 * on submit, and every field lands back on its `defaultValue`. Here that is the
 * stored row, because each settings field is rendered from one. A form whose
 * fields have no stored default has to echo the submission back through its
 * own state to survive the reset — see `lib/form-values`.
 */
export function ActionForm<S extends ActionState>({ saved, action, ...props }: ActionFormProps<S> & { saved?: string | false }) {
  const { t, words } = useToastWords();
  // The server action itself until hydration, so the form posts without
  // JavaScript (the suite form makes the same switch).
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  const answer = hydrated ? answered(action, { failed: t("failed"), saved: saved ?? t("saved"), words }) : action;
  return (
    <SuiteActionForm
      errorClassName="text-sm text-danger-600"
      // The toast says a notice now; only a refusal is drawn in the form.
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
