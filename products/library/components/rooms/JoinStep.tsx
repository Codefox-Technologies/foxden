"use client";

import { useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/packages/brand/react/ActionForm";
import { dismissToast, toastError } from "@/packages/brand/react/toast-store";
import { toastRefusal } from "./failed";
import { Field, Input } from "@/packages/brand/react/controls";
import { codeError, joinErrors, type JoinFields } from "@/lib/rooms/join-form";
import styles from "./visitor.module.css";

type JoinState = ActionState<{ sentTo?: string; name?: string }>;

/** One toast for a refused code: a later code that went out takes it away, rather than leaving it over the next step. */
const NO_CODE = "room-join-no-code";
type Action = (prev: JoinState, form: FormData) => Promise<JoinState>;

/**
 * Inviting yourself to a room (design §11.3): your name and work address, then the code sent to it. A
 * passed code makes you a link of your own, mails it to you, and opens the room at it.
 */
export function JoinStep({ request, check }: { request: Action; check: Action }) {
  const [sent, setSent] = useState<{ email: string; name: string } | null>(null);
  // Held here, not in the form: React empties a form after its action, and a refused address must not cost the name.
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  // What a field is missing is said under it, in the room's own words: the browser's bubble is never shown (no
  // `required`, no `type="email"`), and nothing is sent until both are there.
  const [errors, setErrors] = useState<Partial<Record<keyof JoinFields, string>>>({});
  const [badCode, setBadCode] = useState<string | null>(null);
  if (!sent) {
    return (
      <ActionForm<JoinState>
        action={request}
        className={styles.article}
        onError={(s) => s.error && toastError("No code was sent", new Error(s.error), { id: NO_CODE })}
        onSuccess={(s) => {
          dismissToast(NO_CODE);
          setSent({ email: s.sentTo ?? "", name: s.name ?? "" });
        }}
        onSubmit={(event) => {
          const found = joinErrors({ name, email }, { work: true });
          setErrors(found);
          if (Object.keys(found).length) event.preventDefault();
        }}
      >
        <Field label="Your name" error={errors.name}>
          <Input name="name" aria-required="true" autoComplete="name" maxLength={120} className="fx-input-touch" data-autofocus="" value={name} onChange={(e) => setName(e.currentTarget.value)} />
        </Field>
        <Field label="Your work email address" hint="We send a code to it, to check it is yours. The people who made this room see who opened it." error={errors.email}>
          <Input name="email" type="text" aria-required="true" autoComplete="email" inputMode="email" autoCapitalize="none" spellCheck={false} className="fx-input-touch" value={email} onChange={(e) => setEmail(e.currentTarget.value)} />
        </Field>
        <button type="submit" className={styles.primary}>Send me a code</button>
      </ActionForm>
    );
  }
  return (
    <div className={styles.article}>
      <ActionForm<JoinState>
        action={check}
        className={styles.article}
        onError={toastRefusal("The room did not open")}
        onSubmit={(event) => {
          const said = codeError(String(new FormData(event.currentTarget).get("code") ?? ""));
          setBadCode(said);
          if (said) event.preventDefault();
        }}
      >
        <input type="hidden" name="email" value={sent.email} />
        <input type="hidden" name="name" value={sent.name} />
        <Field label={`The code we sent to ${sent.email}`} error={badCode}>
          <Input name="code" aria-required="true" inputMode="numeric" autoComplete="one-time-code" maxLength={7} className="fx-input-touch" data-autofocus="" />
        </Field>
        <button type="submit" className={styles.primary}>Open the room</button>
      </ActionForm>
      <button type="button" className={styles.secondary} onClick={() => setSent(null)}>Use another address</button>
    </div>
  );
}

/**
 * Arriving by an open room link (0090): who is reading, then straight in. One step, no code. What they give is
 * what the people who made the room see, which the hint says.
 */
export function OpenJoinStep({ join, organisation }: { join: Action; organisation: string }) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [errors, setErrors] = useState<Partial<Record<keyof JoinFields, string>>>({});
  return (
    <ActionForm<JoinState>
      action={join}
      className={styles.article}
      onSubmit={(event) => {
        const found = joinErrors({ name, email });
        setErrors(found);
        if (Object.keys(found).length) event.preventDefault();
      }}
    >
      <Field label="Your name" error={errors.name}>
        <Input name="name" aria-required="true" autoComplete="name" maxLength={120} className="fx-input-touch" data-autofocus="" value={name} onChange={(e) => setName(e.currentTarget.value)} />
      </Field>
      <Field label="Your email address" hint={`So ${organisation} knows who opened it, and can answer if you ask something. No account, and nothing to confirm.`} error={errors.email}>
        <Input name="email" type="text" aria-required="true" autoComplete="email" inputMode="email" autoCapitalize="none" spellCheck={false} className="fx-input-touch" value={email} onChange={(e) => setEmail(e.currentTarget.value)} />
      </Field>
      <button type="submit" className={styles.primary}>Open the room</button>
    </ActionForm>
  );
}
