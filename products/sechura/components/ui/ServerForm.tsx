"use client";

import Link from "next/link";
import { useActionState, type ComponentProps } from "react";
import { keepDraftOnError } from "@/components/config/keep-draft";
import { attempting } from "@/lib/ui/attempt";
import { Alert } from "@/packages/brand/react/Notice";

type Answer = { error?: string; reauth?: boolean };

/**
 * An action that answers `{ error }`, or whose request never got through, is said on the form, which keeps
 * what was typed. A redirect passes through. Its button is a `PendingButton` or a `ConfirmSubmit`.
 */
export function ServerForm({ action, children, ...props }: Omit<ComponentProps<"form">, "action" | "onReset"> & { action: (form: FormData) => Promise<Answer | void> }) {
  const [state, send] = useActionState<Answer, FormData>(attempting(async (_: Answer, form: FormData) => (await action(form)) ?? {}), {});
  return (
    <form {...props} action={send} onReset={keepDraftOnError(state)}>
      {children}
      {state.error && <Alert tone="danger" size="sm" live="assertive" style={{ flexBasis: "100%", minWidth: "min(300px, 72vw)", whiteSpace: "pre-wrap" }}>{state.error}{state.reauth && <> <Link href="/reauth" target="_blank">Confirm it&apos;s you</Link></>}</Alert>}
    </form>
  );
}
