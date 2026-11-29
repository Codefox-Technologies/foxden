"use client";

import { useEffect, useId, useRef, useState, type ComponentProps, type FocusEvent, type FormEvent, type ReactNode } from "react";
import { cx } from "./cx";
import { useLocale } from "./locale";
import type { SignInMessages } from "./messages/signIn";
import { EMAIL_PATTERN } from "./email-input";
import { screenFieldProblem } from "./sign-in-fields";

/**
 * A field on the standing card (`SignInScreen`, and the forms a product draws in
 * its children slot: first boot, an invitation, a reset). The input keeps the
 * browser's own constraints (`required`, `type="email"`, `minLength`), so the
 * form still refuses before hydration; once hydrated, the browser's bubble is
 * replaced by a sentence under the field, in the library's field-error pattern
 * (`aria-invalid`, `aria-describedby`, `.fx-error`):
 *
 * - on a submit attempt, every invalid field says what is wrong and the first
 *   one takes the focus; nothing typed is touched;
 * - after that attempt, leaving a field checks it again, and typing clears a
 *   sentence as soon as the field is right.
 *
 * `match` names another field of the same form whose value this one repeats
 * ("Repeat password"); it never needs a `name` of its own, so it is not sent.
 * From a server component, pass `words` as strings only (a function cannot
 * cross to the client); otherwise the words come from LocaleProvider.
 */
export interface ScreenFieldProps extends Omit<ComponentProps<"input">, "children" | "ref"> {
  /** The visible label; the control's accessible name. */
  label: ReactNode;
  /** One line under the label, read with the field ("At least 12 characters."). */
  hint?: ReactNode;
  /** The name of the field in the same form this one must repeat. */
  match?: string;
  /** The empty-field sentence for a field that is neither an address nor a password. */
  missing?: string;
  /** This field's words, over LocaleProvider's `signIn` messages. */
  words?: Partial<SignInMessages>;
  /** Classes on the field's wrapper (the input is always the card's touch field). */
  className?: string;
}

const ATTEMPTED = "data-attempted";
const CONTROLS = "input:invalid, select:invalid, textarea:invalid";

/** A labelled sign-in field that says what is wrong under itself. */
export function ScreenField({
  label,
  hint,
  match,
  missing,
  words,
  id: suppliedId,
  className,
  type = "text",
  required = true,
  onInvalid,
  onBlur,
  onInput,
  "aria-describedby": describedBy,
  ...props
}: ScreenFieldProps) {
  const m = { ...useLocale().messages.signIn, ...words };
  const auto = useId();
  const id = suppliedId ?? auto;
  const hintId = hint != null ? `${id}-hint` : undefined;
  const errorId = `${id}-error`;
  const ref = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);

  const problem = (input: HTMLInputElement) =>
    screenFieldProblem(input.validity, { type: input.type, minLength: input.minLength, missing, repeats: !!match, message: input.validationMessage }, m);

  // The repeated value is a custom validity, kept current on every keystroke in the form, so the browser's own
  // submit check refuses a mismatch like any other constraint.
  const mismatch = m.passwordMismatch;
  useEffect(() => {
    const input = ref.current;
    const form = input?.form;
    if (!match || !input || !form) return;
    const sync = () => {
      const other = form.elements.namedItem(match);
      const value = other instanceof HTMLInputElement ? other.value : "";
      input.setCustomValidity(input.value && input.value !== value ? mismatch : "");
    };
    sync();
    form.addEventListener("input", sync);
    return () => form.removeEventListener("input", sync);
  }, [match, mismatch]);

  return (
    <div className={cx("fx-form-field fx-screen-field", className)}>
      <label className="fx-label" htmlFor={id}>
        {label}
      </label>
      {hint != null && (
        <p id={hintId} className="fx-hint">
          {hint}
        </p>
      )}
      <input
        ref={ref}
        id={id}
        type={type}
        pattern={type === "email" ? EMAIL_PATTERN : undefined}
        required={required}
        className="fx-input fx-input-touch"
        aria-invalid={error ? true : undefined}
        aria-describedby={[describedBy, hintId, error ? errorId : undefined].filter(Boolean).join(" ") || undefined}
        onInvalid={(event: FormEvent<HTMLInputElement>) => {
          onInvalid?.(event);
          // Our sentence, not the browser's bubble.
          event.preventDefault();
          const input = event.currentTarget;
          input.form?.setAttribute(ATTEMPTED, "");
          setError(problem(input));
          // Fired for every invalid control in the form, in order: the first one takes the focus.
          if (input.form?.querySelector(CONTROLS) === input) input.focus();
        }}
        onBlur={(event: FocusEvent<HTMLInputElement>) => {
          onBlur?.(event);
          const input = event.currentTarget;
          if (input.form?.hasAttribute(ATTEMPTED)) setError(problem(input));
        }}
        onInput={(event) => {
          onInput?.(event);
          const input = event.currentTarget;
          // Typing answers a sentence already showing; it never raises a new one mid-word.
          if (error) setError(problem(input));
        }}
        {...props}
      />
      {error && (
        <p id={errorId} className="fx-error fx-field-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * A box the card's form needs ticked ("I agree to the terms"), refusing the way a
 * `ScreenField` does: the browser's `required` still holds the form before
 * hydration, and once hydrated its bubble becomes `missing`, a sentence under
 * the box in the field-error pattern, which ticking the box clears. `error`
 * draws that sentence from the server, for a form that came back refused.
 */
export function ScreenCheck({
  label,
  name,
  value = "yes",
  missing,
  error: given = null,
  id: suppliedId,
  className,
}: {
  /** The box's label; its accessible name. */
  label: ReactNode;
  /** The field's name in what the form sends. */
  name: string;
  /** What the form sends when ticked. */
  value?: string;
  /** The sentence for an attempt with the box empty. */
  missing: string;
  /** A refusal the server already gave, drawn on arrival. */
  error?: string | null;
  /** The box's id; one is made when left out. */
  id?: string;
  /** Extra classes on the field's wrapper. */
  className?: string;
}) {
  const auto = useId();
  const id = suppliedId ?? auto;
  const errorId = `${id}-error`;
  const [error, setError] = useState<string | null>(given);
  return (
    <div className={cx("fx-form-field fx-screen-field", className)}>
      <label className="fx-choice" htmlFor={id} data-size="default">
        <input
          id={id}
          type="checkbox"
          className="fx-checkbox"
          name={name}
          value={value}
          required
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          onInvalid={(event: FormEvent<HTMLInputElement>) => {
            event.preventDefault();
            const input = event.currentTarget;
            input.form?.setAttribute(ATTEMPTED, "");
            setError(missing);
            if (input.form?.querySelector(CONTROLS) === input) input.focus();
          }}
          onChange={(event) => setError(event.currentTarget.checked ? null : event.currentTarget.form?.hasAttribute(ATTEMPTED) ? missing : error)}
        />
        <span className="fx-choice-content"><span className="fx-choice-label">{label}</span></span>
      </label>
      {error && (
        <p id={errorId} className="fx-error fx-field-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * The card's submit button for a form that posts natively (`<form method="post">`):
 * once the browser lets the form go, the button says so (`pendingLabel`) and a
 * second press does nothing until the page answers. A form bound to a server
 * action has `ActionForm`'s `SubmitButton` instead.
 */
export function ScreenSubmit({
  children,
  pendingLabel,
  className,
}: {
  /** The button's label, and its accessible name, while idle. */
  children: ReactNode;
  /** The label while the form is on its way. */
  pendingLabel: ReactNode;
  /** Extra classes over the card's full-width primary. */
  className?: string;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    const form = ref.current?.form;
    if (!form) return;
    let sent = false;
    const submit = (event: SubmitEvent) => {
      if (sent) event.preventDefault();
      else if (!event.defaultPrevented) {
        sent = true;
        setPending(true);
      }
    };
    // Back from the next page through the cache: the form is idle again.
    const shown = (event: PageTransitionEvent) => {
      if (event.persisted) {
        sent = false;
        setPending(false);
      }
    };
    form.addEventListener("submit", submit);
    window.addEventListener("pageshow", shown);
    return () => {
      form.removeEventListener("submit", submit);
      window.removeEventListener("pageshow", shown);
    };
  }, []);
  return (
    <button
      ref={ref}
      type="submit"
      className={cx("fx-btn fx-btn-touch fx-btn-primary fx-screen-submit", className)}
      aria-disabled={pending || undefined}
    >
      {pending ? pendingLabel : children}
    </button>
  );
}
