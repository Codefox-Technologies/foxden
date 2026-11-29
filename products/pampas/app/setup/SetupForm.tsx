"use client";

import { useEffect, useRef, useState, type FocusEvent, type FormEvent } from "react";
import { Fox } from "@/packages/brand/react/Fox";
import {
  fieldOf,
  setupErrorMessage,
  setupErrors,
  setupFieldError,
  SETUP_FIELDS,
  type PasswordLimits,
  type SetupErrorCode,
  type SetupField,
} from "./rules";

const LABEL: Record<SetupField, string> = { name: "Name", email: "Email", password: "Password", confirm: "Confirm password" };
const INPUT: Record<SetupField, { type: string; autoComplete: string }> = {
  name: { type: "text", autoComplete: "name" },
  email: { type: "email", autoComplete: "email" },
  password: { type: "password", autoComplete: "new-password" },
  confirm: { type: "password", autoComplete: "new-password" },
};

type Errors = Partial<Record<SetupField, SetupErrorCode>>;

/**
 * The password first boot's form, still a plain POST to /api/auth/setup (so the
 * session cookie and the redirect are the route's, and the form works without
 * JS). With JS it checks each field on blur and every field on submit, puts the
 * message under the field, and moves focus to the first one that is wrong. A
 * refusal from the route arrives as `refused` and lands on its field the same way.
 *
 * The fox under the form listens while the den waits for its first admin, and
 * hops once when every field is right: the moment the person made happen.
 */
export function SetupForm({ next, token, limits, refused }: {
  next?: string;
  token?: string;
  limits: PasswordLimits;
  refused?: SetupErrorCode;
}) {
  const [values, setValues] = useState<Record<SetupField, string>>({ name: "", email: "", password: "", confirm: "" });
  const [errors, setErrors] = useState<Errors>(() => (refused ? { [fieldOf(refused)]: refused } : {}));
  const [cheer, setCheer] = useState(0);
  const submitted = useRef(false);
  const cheered = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (refused) focusField(fieldOf(refused));
    // A refusal is read once, on arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function focusField(field: SetupField) {
    const el = formRef.current?.elements.namedItem(field);
    if (el instanceof HTMLInputElement) el.focus();
  }

  function recheck(fields: SetupField[], v: Record<SetupField, string>) {
    setErrors((prev) => {
      const out = { ...prev };
      for (const f of fields) {
        const code = setupFieldError(f, v, limits);
        if (code) out[f] = code;
        else delete out[f];
      }
      return out;
    });
  }

  function onChange(field: SetupField, value: string) {
    const v = { ...values, [field]: value };
    setValues(v);
    // Once a field has said something is wrong, it says when it is right again, as you type.
    const live: SetupField[] = [];
    if (errors[field] || submitted.current) live.push(field);
    if (field === "password" && errors.confirm) live.push("confirm");
    if (live.length) recheck(live, v);
    if (!cheered.current && Object.keys(setupErrors(v, limits)).length === 0) {
      cheered.current = true;
      setCheer(Date.now());
    }
  }

  function onBlur(e: FocusEvent<HTMLInputElement>) {
    const field = e.currentTarget.name as SetupField;
    // Tabbing through an empty form is not a mistake yet; leaving a field you typed in is a moment to say.
    if (values[field] || submitted.current) recheck([field], values);
  }

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    const all = setupErrors(values, limits);
    const first = SETUP_FIELDS.find((f) => all[f]);
    if (!first) return; // the browser posts it
    e.preventDefault();
    submitted.current = true;
    setErrors(all);
    focusField(first);
  }

  return (
    <form ref={formRef} method="post" action="/api/auth/setup" noValidate onSubmit={onSubmit}>
      {next ? <input type="hidden" name="next" value={next} /> : null}
      {token ? <input type="hidden" name="token" value={token} /> : null}
      {SETUP_FIELDS.map((field) => {
        const code = errors[field];
        const id = `setup-${field}`;
        const errorId = code ? `${id}-error` : undefined;
        const hintId = field === "password" && !code ? `${id}-hint` : undefined;
        return (
          <div key={field} className="fx-screen-field">
            <label className="fx-label" htmlFor={id}>{LABEL[field]}</label>
            <input
              id={id}
              className="fx-input fx-input-touch"
              name={field}
              {...INPUT[field]}
              spellCheck={field === "email" ? false : undefined}
              value={values[field]}
              aria-invalid={code ? true : undefined}
              aria-describedby={errorId ?? hintId}
              onChange={(e) => onChange(field, e.currentTarget.value)}
              onBlur={onBlur}
            />
            {code ? (
              <p id={errorId} className="fx-error">{setupErrorMessage(code, limits)}</p>
            ) : hintId ? (
              <p id={hintId} className="fx-hint">At least {limits.min} characters. A short sentence is easier to remember.</p>
            ) : null}
          </div>
        );
      })}
      <button type="submit" className="fx-btn fx-btn-touch fx-btn-primary fx-screen-submit">
        Create manager
      </button>
      <div className="fx-screen-foot flex items-center justify-center gap-2">
        <Fox moment="waiting" size={30} cheer={cheer} />
        <span>The den is waiting for its first manager.</span>
      </div>
    </form>
  );
}
