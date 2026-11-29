"use client";

import type { ActionState } from "@codefox/shared/http/action";
import { useState, useTransition } from "react";
import { Button } from "@/packages/brand/react/controls";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { PasswordInput } from "@/packages/brand/react/inputs";
import { Alert } from "@/packages/brand/react/Notice";
import { toastError } from "@/packages/brand/react/Toaster";
import { isRedirect } from "@/packages/brand/react/toast-store";

type Reauth = (password: string) => Promise<ActionState>;

/** How this person confirms: their password here, or (no password, signed in through Codefox) Codefox Admin. */
export type ReauthMethod = "password" | "codefox";

/** The page the person is on, without the step-up's own `reauth=failed`, to come back to. */
function here(): string {
  const url = new URL(window.location.href);
  url.searchParams.delete("reauth");
  return `${url.pathname}${url.search}`;
}

/**
 * Step-up (spec §9). Opened by a card when an action returns `reauth_required`.
 * With a password, on success the card re-submits the original action; the
 * password never lands in card state, it lives and dies here. Without one
 * (`method="codefox"`), the person signs in at Codefox Admin again
 * (`/api/auth/codefox/step-up`, a fresh sign-in the server checks) and comes
 * back to this page to try the action again.
 */
export function ReauthDialog({
  open,
  onOpenChange,
  reauth,
  onConfirmed,
  warning,
  method = "password",
  onLeave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  reauth: Reauth;
  onConfirmed: () => void;
  warning: string;
  method?: ReauthMethod;
  /** Called as the page is left for Codefox, so a card can keep what the person typed. */
  onLeave?: () => void;
}) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();

  function confirm() {
    setError(undefined);
    startTransition(async () => {
      try {
        const result = await reauth(password);
        if (result.error) {
          setError(result.error);
          return;
        }
        setPassword("");
        onOpenChange(false);
        onConfirmed();
      } catch (err) {
        if (isRedirect(err)) throw err;
        // Not the password's fault, so not under it.
        toastError("Could not check your password", err);
      }
    });
  }

  if (method === "codefox") {
    // Read while open, in the browser: the step-up came back here refused.
    const failed = open && new URLSearchParams(window.location.search).get("reauth") === "failed";
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent size="sm">
          <DialogTitle>Confirm it&apos;s you</DialogTitle>
          <DialogDescription>{warning}</DialogDescription>
          <form
            className="mt-4"
            method="post"
            action="/api/auth/codefox/step-up"
            onSubmit={(event) => {
              (event.currentTarget.elements.namedItem("next") as HTMLInputElement).value = here();
              onLeave?.();
            }}
          >
            <input type="hidden" name="next" defaultValue="" />
            {failed ? (
              <Alert tone="danger" size="sm" live="assertive">Foxden Admin could not confirm it was you. Sign in as yourself and try again.</Alert>
            ) : (
              <p className="text-sm text-muted">You sign in through Foxden Admin again, then come back to this page to try again.</p>
            )}
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="secondary">Cancel</Button>
              </DialogClose>
              <Button type="submit" variant="primary">Confirm through Foxden Admin</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setPassword("");
          setError(undefined);
        }
        onOpenChange(next);
      }}
    >
      <DialogContent size="sm">
        <DialogTitle>Confirm your password</DialogTitle>
        <DialogDescription>{warning}</DialogDescription>
        <form
          className="mt-4"
          onSubmit={(event) => {
            event.preventDefault();
            confirm();
          }}
        >
          <Field label="Password" error={error}>
            <PasswordInput
              autoComplete="current-password"
              value={password}
              onValueChange={(next) => {
                setPassword(next);
                setError(undefined);
              }}
            />
          </Field>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="secondary">Cancel</Button>
            </DialogClose>
            <Button type="submit" variant="primary" disabled={password.length === 0} loading={pending} loadingLabel="Checking…">
              Confirm
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
