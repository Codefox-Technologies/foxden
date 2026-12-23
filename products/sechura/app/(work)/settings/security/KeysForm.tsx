"use client";

import Link from "next/link";
import { useActionState, type ReactNode } from "react";
import { guardSubmit, useConfirm } from "@/packages/brand/react/Dialog";
import { keysAction, type KeysState } from "./actions";
import { attempting } from "@/lib/ui/attempt";
import { Alert } from "@/packages/brand/react/Notice";
import { keepDraftOnError } from "@/components/config/keep-draft";

export function KeysForm({ action: doing, label, submit, hidden = {}, children, inline = false, ghost = false }: {
  action: string; label: string; submit: string; hidden?: Record<string, string>; children?: ReactNode; inline?: boolean; ghost?: boolean;
}) {
  const [state, action, pending] = useActionState<KeysState, FormData>(attempting(keysAction), {});
  const confirm = useConfirm();
  const prompt = doing === "revoke"
    ? { title: `${label}?`, message: "Anything using this key will lose access on its next call. This cannot be undone.", confirmLabel: "Revoke" }
      : null;
  return (
    <form action={action} onReset={keepDraftOnError(state)} className={inline ? undefined : "wl-form"} style={inline ? { display: "inline" } : undefined} aria-label={label}>
      <input type="hidden" name="do" value={doing} />
      {Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      {children}
      <button className={ghost ? "fx-btn fx-btn-ghost fx-btn-sm" : inline ? "fx-btn fx-btn-sm" : "fx-btn fx-btn-primary"} type="submit" disabled={pending}
        onClick={prompt ? guardSubmit(confirm, prompt) : undefined}>{submit}</button>
      {state.error && <Alert tone="danger" live="assertive">{state.error}{state.reauth && <> <Link href="/reauth" target="_blank">Confirm it&apos;s you</Link></>}</Alert>}
      {state.notice && <Alert tone="success">{state.notice}</Alert>}
    </form>
  );
}
