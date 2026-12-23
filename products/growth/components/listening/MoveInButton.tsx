"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { answerOf } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { toast } from "@/packages/brand/react/Toaster";
import { moveToInboxAction } from "@/app/(app)/inbox/actions";
import { INBOX_COPY } from "@/lib/listening/inbox-words";

export function MoveInButton({ id }: { id: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      size="sm"
      variant="secondary"
      loading={busy}
      onClick={async () => {
        setBusy(true);
        const done = await answerOf(moveToInboxAction(id));
        setBusy(false);
        toast(done.error ?? done.notice ?? INBOX_COPY.movedIn, { tone: done.error ? "danger" : "success" });
        if (!done.error) router.refresh();
      }}
    >
      {INBOX_COPY.moveIn}
    </Button>
  );
}
