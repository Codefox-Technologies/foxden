"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/packages/brand/react/ActionForm";
import { Field, Input } from "@/packages/brand/react/controls";

type Action<S extends ActionState> = (prev: S, form: FormData) => Promise<S>;
type CodeState = ActionState<{ sentTo?: string }>;

const ERROR = "fx-form-error";

export function PasswordStep({ action }: { action: Action<ActionState> }) {
  const router = useRouter();
  return (
    <ActionForm action={action} className="lib-stack" errorClassName={ERROR} onSuccess={() => router.refresh()}>
      <Field label="Password" hint="The person who shared it gave it to you separately.">
        <Input name="password" type="password" required autoComplete="off" data-autofocus="" />
      </Field>
      <button type="submit" className="fx-btn fx-btn-primary fx-btn-touch">Open</button>
    </ActionForm>
  );
}

/** `hint` under the address, and `sent` once a code was asked for, where the usual words would not be true. */
export function VerifyStep({ bound, request, check, hint, sent }: { bound: string | null; request: Action<CodeState>; check: Action<CodeState>; hint?: string; sent?: string }) {
  const router = useRouter();
  const [sentTo, setSentTo] = useState<string | null>(null);
  if (!sentTo) {
    return (
      <ActionForm<CodeState> action={request} className="lib-stack" onSuccess={(s) => setSentTo(s.sentTo ?? bound ?? "")} errorClassName={ERROR}>
        {bound ? (
          <p>We will send a six-digit code to <strong>{bound}</strong>, the address this was shared with.</p>
        ) : (
          <Field label="Your email address" hint={hint ?? "We send a code to it, to check it is yours. The person who shared this sees who opened it."}>
            <Input name="email" type="email" required autoComplete="email" inputMode="email" data-autofocus="" />
          </Field>
        )}
        <button type="submit" className="fx-btn fx-btn-primary fx-btn-touch">Send me a code</button>
      </ActionForm>
    );
  }
  return (
    <div className="lib-stack">
      <ActionForm<CodeState> action={check} className="lib-stack" errorClassName={ERROR} onSuccess={() => router.refresh()}>
        {!bound && <input type="hidden" name="email" value={sentTo} />}
        {sent ? <p>{sent}</p> : <p>We sent a code to <strong>{bound ?? sentTo}</strong>. It may take a minute to arrive.</p>}
        <Field label="Code">
          <Input name="code" required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" maxLength={7} data-autofocus="" className="lib-code-input" />
        </Field>
        <button type="submit" className="fx-btn fx-btn-primary fx-btn-touch">Open</button>
      </ActionForm>
      <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm" onClick={() => setSentTo(null)}>
        {bound ? "Send another code" : "Use another address, or send another code"}
      </button>
    </div>
  );
}
