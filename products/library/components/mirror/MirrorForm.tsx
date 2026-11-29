"use client";

import { ActionForm } from "@/packages/brand/react/ActionForm";
import { toastRefusal } from "@/components/settings/saved";
import { Field, Input, Textarea } from "@/packages/brand/react/controls";
import { guardSubmit, useConfirm } from "@/packages/brand/react/Dialog";
import { rotateWebhookSecretAction, setMirrorAction } from "@/app/(app)/actions";

/**
 * Setting up a mirrored space's mirror (§5.7), for an admin who manages it. The credential is written
 * once and never shown again. When anyone else can read the space, the admin makes the explicit
 * choice §5.7 asks for (`readersWords`), or nothing is saved.
 */
export function MirrorForm({
  spaceId,
  current,
  hasCredential,
  readersWords,
}: {
  spaceId: string;
  current: { repository: string; branch: string; paths: string[] } | null;
  hasCredential: boolean;
  /** The choice's words when others can read the space; null when only the admin can. */
  readersWords: string | null;
}) {
  return (
    <ActionForm action={setMirrorAction} onError={toastRefusal("Could not save what the mirror follows.")} className="lib-stack">
      <input type="hidden" name="spaceId" value={spaceId} />
      <Field label="Repository" hint="https://github.com/owner/name.git, git@github.com:owner/name.git, or a path on this server.">
        <Input name="repository" required defaultValue={current?.repository ?? ""} autoComplete="off" spellCheck={false} />
      </Field>
      <Field label="Branch">
        <Input name="branch" required defaultValue={current?.branch ?? "main"} autoComplete="off" spellCheck={false} />
      </Field>
      <Field label="Paths" hint="One per line, from the repository's root: README.md, docs/**, products/*/README.md. * stays in one folder; ** crosses folders.">
        <Textarea name="paths" required rows={6} defaultValue={current?.paths.join("\n") ?? ""} spellCheck={false} />
      </Field>
      <Field
        label="Credential"
        hint={`${hasCredential ? "One is set: leave this empty to keep it. " : ""}For a private repository: a token for an https address, a deploy key's private half for an ssh one. It is never shown again.`}
      >
        <Textarea name="credential" rows={3} autoComplete="off" spellCheck={false} />
      </Field>
      {hasCredential && (
        <label className="lib-row">
          <input type="checkbox" name="removeCredential" />
          <span>Remove the credential</span>
        </label>
      )}
      {readersWords && (
        <Field label="Who reads it" hint={readersWords}>
          <label className="lib-row">
            <input type="checkbox" name="readersChosen" />
            <span>Let them read it here, whoever can read the repository</span>
          </label>
        </Field>
      )}
      <div><button type="submit" className="fx-btn fx-btn-primary">Save what it follows</button></div>
    </ActionForm>
  );
}

/** A new webhook secret, for an admin who manages the mirror: the old one stops working at once. */
export function RotateWebhookSecret({ spaceId }: { spaceId: string }) {
  const confirm = useConfirm();
  return (
    <ActionForm action={rotateWebhookSecretAction} onError={toastRefusal("Could not make a new secret.")}>
      <input type="hidden" name="spaceId" value={spaceId} />
      <button
        type="submit"
        className="fx-btn fx-btn-sm"
        onClick={guardSubmit(confirm, {
          title: "Make a new webhook secret?",
          message: "Deliveries signed with the current one are refused from now on, until you paste the new one into the webhook's settings in GitHub. Until then Vulpes still checks the branch every 30 seconds.",
          confirmLabel: "Make a new secret",
        })}
      >
        Make a new secret
      </button>
    </ActionForm>
  );
}
