"use client";

import Link from "next/link";
import { keepDraftOnError } from "@/components/config/keep-draft";
import { useActionState, type ReactNode } from "react";
import { configChangeAction, type ConfigFormState } from "./cfg-actions";
import { attempting } from "@/lib/ui/attempt";
import { Alert } from "@/packages/brand/react/Notice";

export function ConfigForm({ form, label, submit, children, hidden = {} }: {
  form: string; label: string; submit: string; children?: ReactNode; hidden?: Record<string, string>;
}) {
  const [state, action, pending] = useActionState<ConfigFormState, FormData>(attempting(configChangeAction), {});
  return (
    <form action={action} onReset={keepDraftOnError(state)} className="wl-form" aria-label={label}>
      <input type="hidden" name="form" value={form} />
      {Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      {children}
      <div className="wl-row">
        <button className="fx-btn fx-btn-primary" type="submit" disabled={pending}>{pending ? "Saving…" : submit}</button>
      </div>
      {state.error && <Alert tone="danger" live="assertive" style={{ whiteSpace: "pre-wrap" }}>{state.error}{state.reauth && <> <Link href="/reauth" target="_blank">Confirm it&apos;s you</Link></>}</Alert>}
      {state.notice && <Alert tone="success">{state.notice}</Alert>}
    </form>
  );
}

export function LifecycleButton({ op, keyName, label }: { op: string; keyName: string; label: string }) {
  const [state, action, pending] = useActionState<ConfigFormState, FormData>(attempting(configChangeAction), {});
  return (
    <form action={action} style={{ display: "inline" }}>
      <input type="hidden" name="form" value="lifecycle" />
      <input type="hidden" name="op" value={op} />
      <input type="hidden" name="key" value={keyName} />
      <button className="fx-btn fx-btn-ghost fx-btn-sm" type="submit" disabled={pending}>{label}</button>
      {state.error && <Alert tone="danger" live="assertive">{state.error}{state.reauth && <> <Link href="/reauth" target="_blank">Confirm it&apos;s you</Link></>}</Alert>}
      {state.notice && !state.applied && <span role="status" className="wl-muted"> {state.notice}</span>}
    </form>
  );
}
