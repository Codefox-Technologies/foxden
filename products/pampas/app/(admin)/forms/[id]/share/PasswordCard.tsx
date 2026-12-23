"use client";

import { useRef, useState, useTransition } from "react";
import { Button } from "@/packages/brand/react/controls";
import { ConfirmDialog } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { SettingsRow } from "@/packages/brand/react/Frame";
import { PasswordInput } from "@/packages/brand/react/inputs";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { isRedirect } from "@/packages/brand/react/toast-store";

type SetPassword = (password: string | null) => Promise<{ error?: string }>;

/** The form's one shared password: its state as a settings row, then the field that sets or replaces it. */
export function PasswordCard({
  passwordSet,
  setPassword,
}: {
  passwordSet: boolean;
  setPassword: SetPassword;
}) {
  const [enabled, setEnabled] = useState(passwordSet);
  const [input, setInput] = useState("");
  const [error, setError] = useState<string>();
  const [editing, setEditing] = useState(false);
  const [removeOpen, setRemoveOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const inputRef = useRef<HTMLInputElement>(null);

  function save() {
    setError(undefined);
    startTransition(async () => {
      try {
        const result = await setPassword(input);
        if (result.error) {
          setError(result.error);
          inputRef.current?.focus();
          return;
        }
        setEnabled(true);
        setEditing(false);
        setInput("");
        toast("Password saved", { tone: "success" });
      } catch (err) {
        if (isRedirect(err)) throw err;
        toastError("Password not saved", err);
      }
    });
  }

  function remove() {
    setRemoveOpen(false);
    setError(undefined);
    startTransition(async () => {
      try {
        const result = await setPassword(null);
        // Not the new-password field's fault, so not under it.
        if (result.error) {
          toastError("Password not removed", result.error);
          return;
        }
        setEnabled(false);
        setInput("");
        toast("Password removed", { tone: "success" });
      } catch (err) {
        if (isRedirect(err)) throw err;
        toastError("Password not removed", err);
      }
    });
  }

  return (
    <>
      <SettingsRow
        label="Password"
        hint={enabled ? "On: respondents must enter the password" : "Off: anyone with the link can open this form"}
        control={(
          <span className="flex flex-wrap gap-2">
            <Button type="button" size="sm" aria-expanded={editing} disabled={pending} onClick={() => setEditing((open) => !open)}>
              {editing ? "Cancel" : enabled ? "Change" : "Set a password"}
            </Button>
            {enabled ? (
              <Button type="button" size="sm" variant="danger" disabled={pending} onClick={() => setRemoveOpen(true)}>
                Remove
              </Button>
            ) : null}
          </span>
        )}
      />
      {editing ? <form
        className="grid justify-items-start gap-3 px-4 py-3"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <Field
          className="w-full max-w-md"
          label="New password"
          hint="Between 6 and 200 characters. Respondents share this one password."
          error={error}
        >
          <PasswordInput
            ref={inputRef}
            autoFocus
            autoComplete="off"
            value={input}
            onValueChange={(next) => {
              setInput(next);
              setError(undefined);
            }}
          />
        </Field>
        <Button type="submit" variant="primary" disabled={pending}>
          Save password
        </Button>
      </form> : null}
      <ConfirmDialog
        open={removeOpen}
        title="Remove the password?"
        message="Anyone with the link will be able to open this form without a password. To protect it again you will set a new one."
        confirmLabel="Remove password"
        onConfirm={remove}
        onCancel={() => setRemoveOpen(false)}
      />
    </>
  );
}
