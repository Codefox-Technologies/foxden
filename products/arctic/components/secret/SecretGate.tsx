"use client";
import { useEffect, useState, type ReactNode } from "react";
import { useSession } from "next-auth/react";
import { KeyRound, Lock, LockKeyhole } from "lucide-react";
import { Button, Card } from "@brand/react/controls";
import { Input } from "@brand/react/inputs";
import { Field } from "@brand/react/Form";
import { Alert } from "@brand/react/Notice";
import { Spinner } from "@brand/react/Spinner";
import {
  loadSecretVault,
  lockSecretVault,
  setUpSecretVault,
  unlockWithPasskey,
  unlockWithRecoveryCode,
  useSecretVault,
} from "@/lib/secret/client";
import { HowItStaysPrivate } from "./HowItStaysPrivate";
import { RecoveryCode } from "./RecoveryCode";

const message = (e: unknown) => (e instanceof Error ? e.message : "That didn't work. Try again.");

function Header({ open }: { open: boolean }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h1 className="flex items-center gap-2 font-display text-xl font-semibold text-foreground">
          <LockKeyhole className="h-5 w-5" aria-hidden="true" /> Encrypted meetings
        </h1>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted-foreground">
          Private notes for sensitive calls. Everything is transcribed on your own computer and locked with your passkey before it is saved, so only you can read it.
        </p>
      </div>
      {open && (
        <Button size="sm" variant="secondary" onClick={lockSecretVault}>
          <Lock aria-hidden="true" /> Lock
        </Button>
      )}
    </div>
  );
}

/** Nothing inside opens until the vault is open. */
export function SecretGate({ children }: { children: ReactNode }) {
  const { phase, passkeysLikely } = useSecretVault();
  const { data: session } = useSession();
  const [loadError, setLoadError] = useState<string | null>(null);
  // Held here, not in SetUp: setting up opens the vault, which unmounts SetUp, and the code must still be shown
  // once.
  const [newCode, setNewCode] = useState<string | null>(null);

  useEffect(() => {
    loadSecretVault().catch((e) => setLoadError(message(e)));
  }, []);

  return (
    <>
      <Header open={phase === "open"} />
      {loadError && (
        <Alert tone="danger" title="The server could not be reached" live="assertive">
          {loadError}
        </Alert>
      )}
      {phase === "unknown" && !loadError && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner size="sm" /> Checking your encrypted meetings…
        </p>
      )}
      {newCode ? (
        <RecoveryCode code={newCode} onDone={() => setNewCode(null)} />
      ) : (
        <>
          {phase === "none" && <SetUp email={session?.user?.email ?? "you"} passkeysLikely={passkeysLikely} onCode={setNewCode} />}
          {phase === "locked" && <Unlock />}
          {phase === "open" && children}
          {phase === "open" ? <HowItStaysPrivate folded /> : phase !== "unknown" && <HowItStaysPrivate />}
        </>
      )}
    </>
  );
}

function SetUp({ email, passkeysLikely, onCode }: { email: string; passkeysLikely: boolean; onCode: (code: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  return (
    <Card className="flex flex-col gap-4 p-4 sm:p-5">
      <div>
        <h2 className="text-sm font-semibold text-foreground">Set up encrypted meetings in a minute</h2>
        <p className="mt-1 text-sm leading-relaxed text-muted">
          Create a passkey with Touch ID, Windows Hello or your phone. It becomes the key to your encrypted meetings. You also get a recovery code to keep somewhere safe, in case you ever lose the passkey.
        </p>
      </div>
      {!passkeysLikely && (
        <Alert size="sm" tone="warning" live="off">
          This browser can&apos;t make a passkey. Use a recent Chrome, Edge or Safari on a computer or phone with passkeys.
        </Alert>
      )}
      {error && (
        <Alert size="sm" tone="danger">
          {error}
        </Alert>
      )}
      <div>
        <Button
          variant="primary"
          loading={busy}
          loadingLabel="Waiting for your passkey…"
          disabled={!passkeysLikely}
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              onCode(await setUpSecretVault(email));
            } catch (e) {
              setError(message(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          <KeyRound aria-hidden="true" /> Create a passkey
        </Button>
      </div>
    </Card>
  );
}

function Unlock() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState("");

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="flex flex-col gap-4 p-4 sm:p-5">
      <div>
        <h2 className="text-sm font-semibold text-foreground">Your encrypted meetings are locked</h2>
        <p className="mt-1 text-sm leading-relaxed text-muted">Use your passkey to open them. They lock again after 30 minutes without use.</p>
      </div>
      {error && (
        <Alert size="sm" tone="danger">
          {error}
        </Alert>
      )}
      <div>
        <Button variant="primary" loading={busy} loadingLabel="Waiting for your passkey…" onClick={() => void run(unlockWithPasskey)}>
          <KeyRound aria-hidden="true" /> Unlock with passkey
        </Button>
      </div>
      <details className="text-sm">
        <summary className="cursor-pointer text-muted hover:text-foreground">Use recovery code</summary>
        <form
          className="mt-3 flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => unlockWithRecoveryCode(code));
          }}
        >
          <Field label="Recovery code">
            <Input value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" spellCheck={false} className="font-mono" />
          </Field>
          <div>
            <Button type="submit" variant="secondary" size="sm" disabled={!code.trim() || busy}>
              Unlock with code
            </Button>
          </div>
        </form>
      </details>
    </Card>
  );
}
