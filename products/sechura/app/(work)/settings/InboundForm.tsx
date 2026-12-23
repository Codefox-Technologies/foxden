"use client";

import Link from "next/link";
import { keepDraftOnError } from "@/components/config/keep-draft";
import { useActionState, type ReactNode } from "react";
import { CopyField, SecretReveal } from "@/packages/brand/react/copy";
import { inboundAction, type InboundState } from "./inbound-actions";
import { attempting } from "@/lib/ui/attempt";
import { Alert } from "@/packages/brand/react/Notice";

export function InboundForm({ action: doing, label, submit, hidden = {}, children, inline = false, ghost = false }: {
  action: string; label: string; submit: string; hidden?: Record<string, string>; children?: ReactNode; inline?: boolean; ghost?: boolean;
}) {
  const [state, action, pending] = useActionState<InboundState, FormData>(attempting(inboundAction), {});
  return (
    <form action={action} onReset={keepDraftOnError(state)} className={inline ? undefined : "wl-form"} style={inline ? { display: "inline" } : undefined} aria-label={label}>
      <input type="hidden" name="do" value={doing} />
      {Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      {children}
      <button className={ghost ? "fx-btn fx-btn-ghost fx-btn-sm" : inline ? "fx-btn fx-btn-sm" : "fx-btn fx-btn-primary"} type="submit" disabled={pending}>{submit}</button>
      {state.error && <Alert tone="danger" live="assertive">{state.error}{state.reauth && <> <Link href="/reauth" target="_blank">Confirm it&apos;s you</Link></>}</Alert>}
      {state.notice && <Alert tone="success">{state.notice}</Alert>}
      {state.secret && !state.revealed && <SecretReveal secret={state.secret} note={state.secretNote} />}
      {state.secret && state.revealed && <div role="status"><p className="wl-muted">{state.secretNote}</p><CopyField value={state.secret} label="Signing key" /></div>}
    </form>
  );
}
