"use client";

import { useActionState as useReactActionState, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useTranslations } from "next-intl";
import { useLocale } from "@brand/react/locale";
import { errorMessage, isRedirect, toast, toastError } from "@brand/react/toast-store";
import type { ErrorsMessages } from "@brand/react/messages/errors";

/**
 * How Fennec answers an action with the suite toast (FNC-537), as Corsac,
 * Pampas, Culpeo and Cape do: a save says so, a form's refusal is toasted and
 * still shown inline under its fields, and anything that threw names what
 * failed and why.
 */

type Settled = { error?: string; notice?: string };

export type Answer = {
  /** Toast title when the action throws. */
  failed: string;
  /** Success toast when it settles without an `error`; a returned `notice` wins. `false` says nothing. */
  saved?: string | false;
  words?: Partial<ErrorsMessages>;
  /** `false` where `error` is a code the form translates: a throw is then only toasted. */
  inline?: boolean;
};

/**
 * Wraps a form action so a throw cannot take the page to the error boundary:
 * it toasts and comes back as the form's `error`, with what was typed kept. A
 * refusal (a returned `error`) is toasted too and stays the form's to show
 * beside its fields, unless `inline: false` says it is a code only the form can
 * word. A redirect is a navigation and passes through.
 */
export function answered<S, P>(action: (prev: S, payload: P) => S | Promise<S>, answer: Answer) {
  return async (prev: S, payload: P): Promise<S> => {
    let next: S;
    try {
      next = await action(prev, payload);
    } catch (error) {
      if (isRedirect(error)) throw error;
      toastError(answer.failed, error, { words: answer.words });
      if (answer.inline === false) return prev;
      return { ...prev, ok: undefined, notice: undefined, error: errorMessage(error, answer.words) } as S;
    }
    const settled = (next ?? {}) as Settled;
    if (settled.error && answer.inline !== false) toastError(answer.failed, settled.error, { words: answer.words });
    if (!settled.error && answer.saved !== false) {
      const said = settled.notice ?? answer.saved;
      if (said) toast(said, { tone: "success" });
    }
    return next;
  };
}

/** The words every toast here falls back on. */
export function useToastWords() {
  const t = useTranslations("common.toast");
  const words = useLocale().messages.errors;
  return useMemo(() => ({ t, words }), [t, words]);
}

/** `toastError` in Fennec's words, for a button, menu or drag that failed. */
export function useToastError() {
  const { words } = useToastWords();
  return useCallback((title: string, error: unknown) => toastError(title, error, { words }), [words]);
}

/**
 * React's `useActionState`, answered: a throw toasts `failed` (default "Could
 * not save that") and lands in `state.error`; `saved` adds a success toast.
 * Before hydration the server action itself is used, so the form still posts
 * without JavaScript.
 */
export function useActionState<S, P = FormData>(
  action: (prev: Awaited<S>, payload: P) => S | Promise<S>,
  initialState: Awaited<S>,
  options: { failed?: string; saved?: string | false; inline?: boolean } = {},
) {
  const { t, words } = useToastWords();
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  const wrapped = answered<Awaited<S>, P>(action as (prev: Awaited<S>, payload: P) => Promise<Awaited<S>>, {
    failed: options.failed ?? t("failed"),
    saved: options.saved ?? false,
    inline: options.inline,
    words,
  });
  return useReactActionState<S, P>((hydrated ? wrapped : action) as (prev: Awaited<S>, payload: P) => Promise<S>, initialState);
}

/**
 * The suite's `useCloseDialogOnSuccess`, which also says the save landed:
 * closing the dialog was the only answer, and a closed dialog says nothing.
 * `saved` names it ("Contact saved"); the default is "Saved"; `false` is for a
 * dialog whose page change already answers.
 */
export function useCloseDialogOnSuccess(
  formRef: RefObject<HTMLFormElement | null>,
  pending: boolean,
  error?: string,
  saved?: string | false,
): void {
  const { t } = useToastWords();
  const fallback = t("saved");
  const wasPending = useRef(false);
  useEffect(() => {
    if (wasPending.current && !pending && !error) {
      formRef.current?.closest("dialog")?.close();
      if (saved !== false) toast(saved ?? fallback, { tone: "success" });
    }
    wasPending.current = pending;
  }, [pending, error, formRef, saved, fallback]);
}

/**
 * For a button whose action answers `{ status, message }` (Enrich, Refresh the
 * brand kit): the message is the toast, so nothing is drawn beside the button.
 * `empty` is news, not a failure.
 */
export function useStatusToast(state: { status?: "ok" | "empty" | "error"; message?: string }, failed: string): void {
  const fail = useToastError();
  const first = useRef(state);
  useEffect(() => {
    if (state === first.current || !state.message) return;
    if (state.status === "ok") toast(state.message, { tone: "success" });
    else if (state.status === "empty") toast(state.message);
    else fail(failed, new Error(state.message));
    // Each settled run is a new state object; the title and words are configuration.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);
}
