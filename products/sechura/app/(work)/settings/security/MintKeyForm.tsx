"use client";

import Link from "next/link";
import { useActionState } from "react";
import { SecretReveal } from "@/packages/brand/react/copy";
import { mintKeyAction, type MintState } from "./mint-actions";
import { attempting } from "@/lib/ui/attempt";
import { Alert } from "@/packages/brand/react/Notice";
import { Field } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { Select } from "@/packages/brand/react/controls";
import { keepDraftOnError } from "@/components/config/keep-draft";

/** The key is shown once. */
export function MintKeyForm({ liveIds }: { liveIds?: string[] }) {
  const [state, action, pending] = useActionState<MintState, FormData>(attempting(mintKeyAction), {});
  return (
    <form action={action} onReset={keepDraftOnError(state)} className="wl-form" aria-label="Create a key">
      <Field label="Name it after the client"><Input id="key-label" name="label" maxLength={100} placeholder="Reporting script" /></Field>
      <Field label="What it may do">
<Select id="key-scope" name="scope" defaultValue="readwrite">
          <option value="readwrite">Read and change records, as you can</option>
          <option value="read">Read only</option>
        </Select>
</Field>
      <div><button className="fx-btn fx-btn-primary" type="submit" disabled={pending}>Create a key</button></div>
      {state.error && <Alert tone="danger" live="assertive">{state.error}{state.reauth && <> <Link href="/reauth" target="_blank">Confirm it&apos;s you</Link></>}</Alert>}
      {state.key && state.keyId && (liveIds && !liveIds.includes(state.keyId) ? (
        <Alert tone="success">Key revoked. It can no longer be used.</Alert>
      ) : (
        <>
          <SecretReveal secret={state.key} note={`Your key "${state.label}".`} />
        </>
      ))}
    </form>
  );
}
