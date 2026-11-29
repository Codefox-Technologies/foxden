"use client";

import {
  createContext,
  startTransition,
  useActionState,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
  type RefObject,
} from "react";
import type { ActionState } from "../../shared/src/http/action";
import { useLocale } from "./locale";
import { useChordFormSubmit } from "./submit-chord";
import { errorMessage, isRedirect, reloadForStaleBuild } from "./toast-store";

/**
 * A `<form>` bound to a server action: a second submit while one is in flight
 * does nothing (enforced on the form, so it holds for any button and the ⌘↩
 * chord); a refusal takes focus, a notice stays passive. Headless on the look,
 * since Fennec and Admin do not wear the chassis. A refusal keeps what was typed
 * (G7): React 19 resets a `<form action>` after every submission, so the submit
 * runs the action in a transition of its own, which React does not reset, and
 * the form is reset here only when a submission settles without an `error`.
 * `action` stays on the form, so it still posts before hydration.
 */

export interface ActionMessage {
  /** Whether this message is a focused error or a passive notice. */
  tone: "error" | "notice";
  /** Message text returned by the action. */
  text: string;
  /** An error is focused through it: the element needs `tabIndex={-1}` and a `role`. */
  ref: RefObject<HTMLElement | null>;
}

export interface ActionFormProps<S extends ActionState> {
  /** Server action receiving the previous state and submitted form data. */
  action: (prev: S, formData: FormData) => Promise<S>;
  /** Initial action state; defaults to an empty object. */
  initialState?: S;
  /** Content rendered inside the component. */
  children?: ReactNode;
  /** Additional CSS classes joined to the component classes. */
  className?: string;
  /** DOM ID assigned to the form. */
  id?: string;
  /** CSS classes for the default error message. */
  errorClassName?: string;
  /** CSS classes for the default notice message. */
  noticeClassName?: string;
  /** Places the action message before or after the children; defaults to "start". */
  messageAt?: "start" | "end";
  /** Draw the message yourself; see `ActionMessage.ref` for the contract. */
  renderMessage?: (message: ActionMessage) => ReactNode;
  /** Content rendered after the children and action message. */
  footer?: ReactNode;
  /** Runs once per submission that settled without an `error`. */
  onSuccess?: (state: S, form: HTMLFormElement) => void;
  /** Runs once per submission that settled with an `error`, after the message takes focus (a toast of the refusal). */
  onError?: (state: S) => void;
  /** Closes the nearest dialog after an error-free submission; defaults to false. */
  closeDialogOnSuccess?: boolean;
  /** `preventDefault()` stops the submission (a confirm gate, then `requestSubmit()`). */
  onSubmit?: (event: FormEvent<HTMLFormElement>) => void;
  /** Enables Cmd/Ctrl+Enter submission while idle; defaults to true. */
  submitChord?: boolean;
}

const PendingContext = createContext(false);

/** Binds a form to a server action with pending protection, focused errors and submit-chord support. */
export function ActionForm<S extends ActionState>({
  action,
  initialState,
  children,
  className,
  id,
  errorClassName,
  noticeClassName,
  messageAt = "start",
  renderMessage,
  footer,
  onSuccess,
  onError,
  closeDialogOnSuccess = false,
  onSubmit,
  submitChord = true,
}: ActionFormProps<S>) {
  // `Awaited<S>` is S for any object state; a generic S just cannot prove it.
  const errors = useLocale().messages.errors;
  // An action that throws (the network, a 500, a refusal it did not expect)
  // would otherwise reach the error boundary and take the page with it: it
  // lands in the form's own alert instead, with what was typed kept. A
  // redirect is not a failure and passes through.
  const caught = useMemo(
    () => async (prev: Awaited<S>, formData: FormData) => {
      try {
        return await (action as (prev: Awaited<S>, formData: FormData) => Promise<S>)(prev, formData);
      } catch (error) {
        if (isRedirect(error)) throw error;
        // A tab left open across a deploy: reload into the new build, keeping the form as it was meanwhile.
        if (reloadForStaleBuild(error)) return prev;
        return { ...prev, ok: undefined, notice: undefined, error: errorMessage(error, errors) } as Awaited<S>;
      }
    },
    [action, errors],
  );
  // The server render, and the first render in the browser, hand React the
  // action itself. Only a server action carries what React needs to render the
  // form so it posts without JavaScript (`$$FORM_ACTION`); a wrapper does not,
  // and a form drawn around one posts nowhere until scripts run. Admin's
  // no-JS row fallback (a withdrawal confirmed by a checkbox) did nothing for
  // that reason. Once hydrated, React takes the wrapper for every submit after.
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  const [state, formAction, pending] = useActionState<S, FormData>(
    hydrated ? caught : (action as (prev: Awaited<S>, formData: FormData) => Promise<S>),
    (initialState ?? {}) as Awaited<S>,
  );
  const formRef = useRef<HTMLFormElement>(null);
  const messageRef = useRef<HTMLElement | null>(null);
  const first = useRef(state);
  const onChord = useChordFormSubmit(submitChord && !pending);

  useEffect(() => {
    // Every settled submission is a new object, even `{}` after `{}`: identity is the edge.
    if (state === first.current) return;
    if (state.error) {
      messageRef.current?.focus();
      onError?.(state);
      return;
    }
    const form = formRef.current;
    if (!form) return;
    form.reset();
    onSuccess?.(state, form);
    if (closeDialogOnSuccess) form.closest("dialog")?.close();
    // Only the new state is an event; the callbacks are configuration.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

  const text = state.error ?? state.notice;
  const message: ActionMessage | null = text
    ? { tone: state.error ? "error" : "notice", text, ref: messageRef }
    : null;
  const rendered = message
    ? renderMessage
      ? renderMessage(message)
      : (
          <p
            ref={messageRef as RefObject<HTMLParagraphElement>}
            role={message.tone === "error" ? "alert" : "status"}
            tabIndex={-1}
            className={message.tone === "error" ? errorClassName : noticeClassName}
          >
            {message.text}
          </p>
        )
    : null;

  return (
    <form
      ref={formRef}
      id={id}
      action={formAction}
      className={className}
      aria-busy={pending || undefined}
      data-pending={pending ? "" : undefined}
      onKeyDown={onChord}
      onSubmit={(event) => {
        if (pending) {
          event.preventDefault();
          return;
        }
        onSubmit?.(event);
        if (event.defaultPrevented) return;
        // A submit React runs itself is reset even when refused; one it finds
        // already in a transition is not (react-dom's form action listener).
        event.preventDefault();
        const submitter = (event.nativeEvent as SubmitEvent).submitter;
        const data = new FormData(event.currentTarget, submitter);
        startTransition(() => formAction(data));
      }}
    >
      <PendingContext.Provider value={pending}>
        {messageAt === "start" && rendered}
        {children}
        {messageAt === "end" && rendered}
        {footer}
      </PendingContext.Provider>
    </form>
  );
}

/** Reads pending via context, not `useFormStatus`: Corsac ships no react-dom types. */
export function SubmitButton({
  children,
  pendingLabel,
  className,
}: {
  /** Button label while the enclosing ActionForm is idle. */
  children: ReactNode;
  /** Button label while the enclosing ActionForm is submitting. */
  pendingLabel: ReactNode;
  /** Additional CSS classes joined to the component classes. */
  className?: string;
}) {
  const pending = useContext(PendingContext);
  return (
    <button type="submit" className={className} disabled={pending}>
      {pending ? pendingLabel : children}
    </button>
  );
}

/**
 * `closeDialogOnSuccess` for a hand-rolled `useActionState` form. Only the
 * pending -> settled edge counts: `{}` is both the untouched and the saved state.
 */
export function useCloseDialogOnSuccess(
  formRef: RefObject<HTMLFormElement | null>,
  pending: boolean,
  error?: string,
): void {
  const wasPending = useRef(false);
  useEffect(() => {
    if (wasPending.current && !pending && !error) {
      formRef.current?.closest("dialog")?.close();
    }
    wasPending.current = pending;
  }, [pending, error, formRef]);
}
