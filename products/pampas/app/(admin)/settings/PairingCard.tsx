"use client";

import type { ActionState } from "@codefox/shared/http/action";
import { useRef, useState, useTransition } from "react";
import { Button } from "@/packages/brand/react/controls";
import { ConfirmDialog } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { SettingsGroup, SettingsRow } from "@/packages/brand/react/Frame";
import { Input, PasswordInput } from "@/packages/brand/react/inputs";
import { Alert } from "@/packages/brand/react/Notice";
import { errorMessage, toast, toastError } from "@/packages/brand/react/Toaster";
import { isRedirect } from "@/packages/brand/react/toast-store";
import { ReauthDialog, type ReauthMethod } from "@/components/ReauthDialog";

export interface PairingView {
  baseUrl: string;
  /** Pre-formatted on the server — the secret itself is never sent down. */
  pairedAt: string;
  lastOkAt: string | null;
  /** `server`: paired by this server's own settings (`foxden link set`), so there is nothing to pair or remove here. */
  source?: "settings" | "server";
}

export function PairingCard({
  pairing,
  setPairing,
  clearPairing,
  reauth,
  reauthMethod = "password",
}: {
  pairing: PairingView | null;
  setPairing: (baseUrl: string, secret: string) => Promise<ActionState>;
  clearPairing: () => Promise<ActionState>;
  reauth: (password: string) => Promise<ActionState>;
  reauthMethod?: ReauthMethod;
}) {
  const [baseUrl, setBaseUrl] = useState("");
  const [secret, setSecret] = useState("");
  const [error, setError] = useState<string>();
  const [reauthOpen, setReauthOpen] = useState(false);
  const [removeOpen, setRemoveOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const retryRef = useRef<() => void>(() => {});

  function run(failed: string, action: () => Promise<ActionState>, onDone: () => void) {
    setError(undefined);
    startTransition(async () => {
      try {
        const result = await action();
        if (result.error === "reauth_required") {
          retryRef.current = () => run(failed, action, onDone);
          setReauthOpen(true);
          return;
        }
        if (result.error) {
          setError(result.error);
          return;
        }
        onDone();
      } catch (err) {
        if (isRedirect(err)) throw err;
        setError(errorMessage(err));
        toastError(failed, err);
      }
    });
  }

  function pair() {
    run(
      "Could not pair Fennec",
      () => setPairing(baseUrl, secret),
      () => {
        setBaseUrl("");
        setSecret("");
        toast("Fennec paired", { tone: "success" });
      },
    );
  }

  function remove() {
    setRemoveOpen(false);
    run("Could not remove the pairing", () => clearPairing(), () => toast("Pairing removed", { tone: "success" }));
  }

  return (
    <SettingsGroup
      title="Fennec pairing"
      description={<>Send submissions to your Fennec site as leads. Pairing needs Fennec&apos;s address and its website secret, which whoever manages your Fennec server can give you. Connecting the products in Admin pairs them with no step here.</>}
    >
      {pairing?.source === "server" ? (
        <>
          <SettingsRow dense label="Base URL"><code className="fx-code">{pairing.baseUrl}</code></SettingsRow>
          <SettingsRow dense label="Paired" hint="Set up with the server, so Fennec destinations work with no step here.">By this server</SettingsRow>
        </>
      ) : pairing ? (
        <>
          <SettingsRow dense label="Base URL"><code className="fx-code">{pairing.baseUrl}</code></SettingsRow>
          <SettingsRow dense label="Paired"><LocalTime at={pairing.pairedAt} format="datetime" /></SettingsRow>
          <SettingsRow dense label="Last delivery OK">{pairing.lastOkAt ? <LocalTime at={pairing.lastOkAt} format="relative" /> : "Never"}</SettingsRow>
          <SettingsRow
            tone="danger"
            label="Remove pairing"
            hint="Fennec destinations on every form stop delivering until Fennec is paired again."
            control={<Button type="button" size="sm" variant="danger" disabled={pending} onClick={() => setRemoveOpen(true)}>Remove pairing</Button>}
          />
        </>
      ) : (
        <form
          className="grid justify-items-start gap-4 px-4 py-3"
          onSubmit={(event) => {
            event.preventDefault();
            pair();
          }}
        >
          <Field className="w-full max-w-md" label="Base URL">
            <Input
              type="url"
              spellCheck={false}
              placeholder="https://fennec.example.com"
              autoComplete="off"
              value={baseUrl}
              onValueChange={(next) => {
                setBaseUrl(next);
                setError(undefined);
              }}
            />
          </Field>
          <Field className="w-full max-w-md" label="Shared secret" hint="At least 16 characters. It is stored encrypted and never shown again.">
            <PasswordInput
              autoComplete="off"
              value={secret}
              onValueChange={(next) => {
                setSecret(next);
                setError(undefined);
              }}
            />
          </Field>
          <Button type="submit" disabled={pending}>Pair Fennec</Button>
        </form>
      )}

      {error ? (
        <div className="px-4 py-3">
          <Alert tone="danger" size="sm" live="assertive">{error}</Alert>
        </div>
      ) : null}

      <ConfirmDialog
        open={removeOpen}
        title="Remove the Fennec pairing?"
        message={pairing ? `Pampas forgets ${pairing.baseUrl} and its shared secret, and Fennec destinations on every form stop delivering until Fennec is paired again.` : undefined}
        confirmLabel="Remove pairing"
        onConfirm={remove}
        onCancel={() => setRemoveOpen(false)}
      />
      <ReauthDialog
        open={reauthOpen}
        onOpenChange={setReauthOpen}
        reauth={reauth}
        onConfirmed={() => retryRef.current()}
        method={reauthMethod}
        warning={reauthMethod === "codefox"
          ? "This change affects the whole instance, so confirm it's you to continue."
          : "This change affects the whole instance, so enter your password again to continue."}
      />
    </SettingsGroup>
  );
}
