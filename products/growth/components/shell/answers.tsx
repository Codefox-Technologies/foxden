"use client";

import { useEffect, useMemo, useState, type RefObject } from "react";
import { unstable_rethrow } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { Button, type ButtonProps } from "@/packages/brand/react/controls";
import { ActionForm as SuiteActionForm, type ActionFormProps } from "@/packages/brand/react/ActionForm";
import { errorMessage, isRedirect, toast } from "@/packages/brand/react/toast-store";

/**
 * A server action's answer, whatever happened to its request. An action that refuses answers `{ error }`; one whose
 * request never got through (no network, a 5xx, a tab older than the last deploy) rejects instead, which took the page
 * to its error screen and lost what was typed. This turns that into the same `{ error }`, in the suite's words, so the
 * caller's one refusal branch covers both. A stale tab is told to reload, never reloaded: that would lose the words.
 * An action that worked by moving to another page answers nothing here: `done` is what to say over that page.
 */
export async function answerOf<R>(run: Promise<R>, done?: string): Promise<R> {
  try {
    return await run;
  } catch (err) {
    if (done && isRedirect(err)) toast(done, { tone: "success" });
    unstable_rethrow(err);
    return { error: errorMessage(err) } as R;
  }
}

/** A refusal said as a toast, and handed back for the place on the page that shows it too. */
export function refused(state: { error?: string }, otherwise = "That did not work. Try again."): string {
  const words = state.error ?? otherwise;
  toast(words, { tone: "danger" });
  return words;
}

/** A button that asks the server: busy from the press until `onPress` has its answer, so a second press does nothing. */
export function PressButton({ onPress, ...props }: Omit<ButtonProps, "onClick" | "loading"> & { onPress: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      {...props}
      loading={busy}
      onClick={() => {
        setBusy(true);
        void onPress().finally(() => setBusy(false));
      }}
    />
  );
}

/**
 * Several buttons that share one busy state: the pressed one is busy and keeps the focus, the others are off until it
 * ends. Spread `held(key, press)` on each.
 */
export function useHeld(pending: boolean) {
  const [at, setAt] = useState<string | undefined>();
  return (key: string | undefined, press: () => unknown): Pick<ButtonProps, "loading" | "disabled" | "onClick"> => ({
    loading: pending && at === key,
    disabled: pending,
    onClick: () => {
      setAt(key);
      void press();
    },
  });
}

/**
 * The suite's ActionForm as Swift's signed-in screens use it: a refusal is a toast as well as the form's own alert, and
 * a form with an `onSuccess` says its success there, once, not in the form too. `done` is what to say when the action
 * worked by moving to another page.
 */
export function ActionForm<S extends ActionState>({ action, done, ...props }: ActionFormProps<S> & { done?: string }) {
  // The server action itself until hydration, so the form still posts without scripts (as the suite's form does).
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  const answered = useMemo(() => (prev: S, form: FormData) => answerOf(action(prev, form), done), [action, done]);
  const { onSuccess, renderMessage, errorClassName } = props;
  return (
    <SuiteActionForm<S>
      onError={(state) => void refused(state)}
      {...props}
      action={hydrated ? answered : action}
      renderMessage={
        renderMessage ??
        (onSuccess
          ? (message) =>
              message.tone === "error" ? (
                <p ref={message.ref as RefObject<HTMLParagraphElement>} role="alert" tabIndex={-1} className={errorClassName}>
                  {message.text}
                </p>
              ) : null
          : undefined)
      }
    />
  );
}
