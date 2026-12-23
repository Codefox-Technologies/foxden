"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { retryStuckWorkAction } from "@/app/(dashboard)/documents/actions";
import { attempt } from "@/lib/attempt";
import type { StuckSubject } from "@/lib/jobs/stuck";
import { Button } from "@/packages/brand/react/controls";
import { Alert } from "@/packages/brand/react/Notice";
import { toast } from "@/packages/brand/react/toast-store";

export default function StuckWork({ subject, undone }: { subject: StuckSubject; undone: string[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  async function retry() {
    setBusy(true);
    const res = await attempt("Could not try again", () => retryStuckWorkAction(subject));
    setBusy(false);
    if (res.error) return;
    toast("Trying again", { tone: "success", description: "Give it a minute, then reload the page." });
    router.refresh();
  }
  return (
    <Alert
      data-testid="stuck-work"
      tone="warning"
      live="off"
      title="Something did not finish"
      action={
        <Button loading={busy} onClick={() => void retry()}>
          Try again
        </Button>
      }
    >
      {[...new Set(undone)].join(". ")}. It was tried several times and then stopped.
    </Alert>
  );
}
