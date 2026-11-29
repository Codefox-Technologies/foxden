"use client";

import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/packages/brand/react/ActionForm";
import { toastRefusal } from "../../failed";
import { Field, Input } from "@/packages/brand/react/controls";
import v from "../../visitor.module.css";
import g from "../gate.module.css";
import c from "./corsac.module.css";

type Action = (prev: ActionState, form: FormData) => Promise<ActionState>;

/** One button bound to a server action: open the document to sign, or ask for it. A refusal is said beside it. */
export function ActionButton({ action, label, hint }: { action: Action; label: string; hint?: string }) {
  return (
    <ActionForm<ActionState> action={action} className={g.form} errorClassName={g.error} onError={toastRefusal("That did not work")}>
      <button type="submit" className={v.primary}>{label}</button>
      {hint && <p className={g.small}>{hint}</p>}
    </ActionForm>
  );
}

/** Someone else signs for everyone, where the room's owner allows an invitee to say so. */
export function Nominate({ action, signatory }: { action: Action; signatory: string }) {
  return (
    <section className={c.other} aria-labelledby="corsac-nominate">
      <h2 id="corsac-nominate" className={c.otherTitle}>Someone else signs for you?</h2>
      <ActionForm<ActionState> action={action} className={g.form} errorClassName={g.error} onError={toastRefusal("It was not sent to them")}>
        <Field label="Their name">
          <Input name="name" required maxLength={200} autoComplete="off" className="fx-input-touch" data-autofocus="" />
        </Field>
        <Field label="Their email" hint={`The document goes to them in Corsac instead of ${signatory}.`}>
          <Input name="email" type="email" required autoComplete="off" inputMode="email" className="fx-input-touch" />
        </Field>
        <button type="submit" className={v.secondary}>Send it to them instead</button>
      </ActionForm>
    </section>
  );
}
