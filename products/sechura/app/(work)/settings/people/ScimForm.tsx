"use client";

import Link from "next/link";
import { useActionState, type ReactNode } from "react";
import { SecretReveal } from "@/packages/brand/react/copy";
import { scimAction, type ScimState } from "./scim-actions";
import { attempting } from "@/lib/ui/attempt";
import { Alert } from "@/packages/brand/react/Notice";
import { keepDraftOnError } from "@/components/config/keep-draft";

/** A token it mints is shown here once. */
export function ScimForm({ action: doing, label, submit, hidden = {}, children, inline = false, ghost = false }: {
  action: "mint" | "revoke" | "reactivate"; label: string; submit: string; hidden?: Record<string, string>; children?: ReactNode; inline?: boolean; ghost?: boolean;
}) {
  const [state, action, pending] = useActionState<ScimState, FormData>(attempting(scimAction), {});
  return (
    <form action={action} onReset={keepDraftOnError(state)} className={inline ? undefined : "wl-form"} style={inline ? { display: "inline" } : undefined} aria-label={label}>
      <input type="hidden" name="do" value={doing} />
      {Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      {children}
      <button className={ghost ? "fx-btn fx-btn-ghost fx-btn-sm" : inline ? "fx-btn fx-btn-sm" : "fx-btn fx-btn-primary"} type="submit" disabled={pending}>{submit}</button>
      {state.error && <Alert tone="danger" live="assertive">{state.error}{state.reauth && <> <Link href="/reauth" target="_blank">Confirm it&apos;s you</Link></>}</Alert>}
      {state.notice && <Alert tone="success">{state.notice}</Alert>}
      {state.secret && <SecretReveal secret={state.secret} note="The identity provider sends it as a bearer token." />}
    </form>
  );
}
