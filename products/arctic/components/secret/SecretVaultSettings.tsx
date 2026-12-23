"use client";
import { useState } from "react";
import { useSession } from "next-auth/react";
import { KeyRound, RefreshCw } from "lucide-react";
import { Button, Card } from "@brand/react/controls";
import { Alert } from "@brand/react/Notice";
import { toast } from "@brand/react/Toaster";
import { addSecretPasskey, newSecretRecoveryCode, secretPasskeyCount } from "@/lib/secret/client";
import { RecoveryCode } from "./RecoveryCode";

const message = (e: unknown) => (e instanceof Error ? e.message : "That didn't work. Try again.");

/** Shown only while the vault is open. */
export function SecretVaultSettings() {
  const { data: session } = useSession();
  const [count, setCount] = useState(secretPasskeyCount);
  const [busy, setBusy] = useState<"passkey" | "code" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState<string | null>(null);

  if (code) return <RecoveryCode code={code} doneLabel="Done" onDone={() => setCode(null)} />;

  const run = async (kind: "passkey" | "code", fn: () => Promise<void>) => {
    setBusy(kind);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card className="flex flex-col gap-4 p-4 sm:p-5">
      <div>
        <h2 className="text-sm font-semibold text-foreground">Your keys</h2>
        <p className="mt-1 text-sm leading-relaxed text-muted">
          {count === 1 ? "One passkey opens" : `${count} passkeys open`} your encrypted meetings, and so does your recovery code. Add a second passkey on another
          device so losing one doesn&apos;t lose everything.
        </p>
      </div>
      {error && (
        <Alert size="sm" tone="danger">
          {error}
        </Alert>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="secondary"
          loading={busy === "passkey"}
          loadingLabel="Waiting for your passkey…"
          disabled={busy !== null}
          onClick={() =>
            void run("passkey", async () => {
              await addSecretPasskey(session?.user?.email ?? "you");
              setCount(secretPasskeyCount());
              toast("Passkey added", { tone: "success" });
            })
          }
        >
          <KeyRound aria-hidden="true" /> Add another passkey
        </Button>
        <Button
          size="sm"
          variant="secondary"
          loading={busy === "code"}
          disabled={busy !== null}
          onClick={() => void run("code", async () => setCode(await newSecretRecoveryCode()))}
        >
          <RefreshCw aria-hidden="true" /> Make a new recovery code
        </Button>
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">A new recovery code makes the old one stop working.</p>
    </Card>
  );
}
