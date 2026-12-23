"use client";
import { useState } from "react";
import { Check, Copy, Download } from "lucide-react";
import { Button, Card } from "@brand/react/controls";
import { Checkbox } from "@brand/react/Choice";
import { copyText } from "@brand/react/copy";
import { Alert } from "@brand/react/Notice";
import { toast } from "@brand/react/Toaster";
import { normalizeRecoveryCode } from "@/lib/secret/vault";

const grouped = (code: string) => normalizeRecoveryCode(code).replace(/(.{4})/g, "$1 ").trim();

/** Shown once, so the person confirms they saved it before going on. */
export function RecoveryCode({ code, onDone, doneLabel = "Continue" }: { code: string; onDone: () => void; doneLabel?: string }) {
  const [saved, setSaved] = useState(false);
  const text = grouped(code);

  const copy = async () => {
    if (await copyText(text)) toast("Recovery code copied", { tone: "success" });
    else toast("Couldn't copy. Select the code and copy it by hand.", { tone: "danger" });
  };

  const download = () => {
    const blob = new Blob([`Arctic encrypted meetings recovery code\n\n${text}\n\nKeep this somewhere safe. It is the only way back to your encrypted meetings without a passkey.\n`], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "arctic-encrypted-meetings-recovery-code.txt";
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Card className="flex flex-col gap-4 p-4 sm:p-5">
      <div>
        <h2 className="text-sm font-semibold text-foreground">Your recovery code</h2>
        <p className="mt-1 text-sm leading-relaxed text-muted">
          This is shown once. If you lose every passkey and this code, your encrypted meetings are gone for good, and nobody can bring them back.
        </p>
      </div>
      <p className="select-all break-words rounded-md border border-border bg-surface-2 px-4 py-3 font-mono text-base tracking-wider text-foreground">{text}</p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" type="button" onClick={() => void copy()}>
          <Copy aria-hidden="true" /> Copy
        </Button>
        <Button size="sm" variant="secondary" type="button" onClick={download}>
          <Download aria-hidden="true" /> Download .txt
        </Button>
      </div>
      <Alert size="sm" tone="warning" live="off">
        Store it in a password manager or print it. Don&apos;t keep it here.
      </Alert>
      <Checkbox checked={saved} onChange={(e) => setSaved(e.target.checked)} label="I saved my recovery code somewhere safe" />
      <div>
        <Button variant="primary" disabled={!saved} onClick={onDone}>
          <Check aria-hidden="true" /> {doneLabel}
        </Button>
      </div>
    </Card>
  );
}
