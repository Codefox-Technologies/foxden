"use client";

import { useId, useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/packages/brand/react/ActionForm";
import { toastRefusal } from "../../failed";
import { Field, Input } from "@/packages/brand/react/controls";
import { DeliveredBody } from "@/components/shares/DeliveredBody";
import v from "../../visitor.module.css";
import g from "../gate.module.css";

type Action = (prev: ActionState, form: FormData) => Promise<ActionState>;

/**
 * Accept terms, as the visitor takes it (lib/rooms/gate/steps/accept-terms.ts): the terms as published,
 * drawn read only; their full name, filled in; the box with the words they agree to. What is recorded is said
 * under the button, before they press it. The version accepted is recorded, never shown: a visitor reads terms,
 * not a version number.
 */
export function AcceptTerms({ doc, title, statement, defaultName, submitLabel = "Accept", action }: { doc: unknown; title: string; statement: string; defaultName: string; submitLabel?: string; action: Action }) {
  // Held here: React empties a form after its action, and a refusal must not cost what they typed.
  const [name, setName] = useState(defaultName);
  const [agreed, setAgreed] = useState(false);
  const statementId = useId();
  return (
    <div className={g.form}>
      <section className={g.terms} aria-label={title}>
        <DeliveredBody doc={doc} />
      </section>
      <ActionForm<ActionState> action={action} className={g.form} errorClassName={g.error} onError={toastRefusal("The terms were not accepted")}>
        <Field label="Your full name">
          <Input name="name" required autoComplete="name" maxLength={120} className="fx-input-touch" value={name} onChange={(e) => setName(e.currentTarget.value)} data-autofocus="" />
        </Field>
        <label className={g.agree}>
          <input type="checkbox" name="agreed" checked={agreed} onChange={(e) => setAgreed(e.currentTarget.checked)} required aria-labelledby={statementId} />
          <span id={statementId}>{statement}</span>
        </label>
        <button type="submit" className={v.primary}>{submitLabel}</button>
        <p className={g.small}>This records that you accepted these terms, with your name, your email address and the time.</p>
      </ActionForm>
    </div>
  );
}
