"use client";

import { useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/packages/brand/react/ActionForm";
import { Field, Input } from "@/packages/brand/react/controls";
import v from "../../visitor.module.css";
import g from "../gate.module.css";

type CodeState = ActionState<{ sentTo?: string }>;
type Action = (prev: CodeState, form: FormData) => Promise<CodeState>;

/**
 * Verify an email address, as the visitor takes it (lib/rooms/gate/steps/verify-email.ts): a code to the
 * address already on record for them, whether invited at it or given by them (`fixed`, shown masked), or to one they type that the step covers; then the
 * code. The same outsider codes, limits and mail as every share and room.
 */
export function VerifyAddress({ fixed, request, check }: { fixed: string | null; request: Action; check: Action }) {
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  if (!sentTo)
    return (
      <ActionForm<CodeState> action={request} className={g.form} errorClassName={g.error} onSuccess={(s) => setSentTo(s.sentTo ?? fixed ?? email)}>
        {fixed ? (
          <p className={v.lede}>We will send a six-digit code to <strong>{fixed}</strong>, the address we have for you.</p>
        ) : (
          <Field label="Your email address" hint="We send a code to it, to check it is yours.">
            <Input name="email" type="email" required autoComplete="email" inputMode="email" className="fx-input-touch" value={email} onChange={(e) => setEmail(e.currentTarget.value)} />
          </Field>
        )}
        <button type="submit" className={v.primary}>Send me a code</button>
      </ActionForm>
    );
  return (
    <div className={g.form}>
      <ActionForm<CodeState> action={check} className={g.form} errorClassName={g.error}>
        {!fixed && <input type="hidden" name="email" value={sentTo} />}
        <Field label={`The code we sent to ${sentTo}`} hint="It may take a minute to arrive.">
          <Input name="code" required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" maxLength={7} className="fx-input-touch" data-autofocus="" />
        </Field>
        <button type="submit" className={v.primary}>Check the code</button>
      </ActionForm>
      <button type="button" className={v.secondary} onClick={() => setSentTo(null)}>{fixed ? "Send another code" : "Use another address"}</button>
    </div>
  );
}
