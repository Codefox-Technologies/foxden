"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { answerOf } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { toast } from "@/packages/brand/react/Toaster";
import { readItemAgainAction } from "@/app/(app)/inbox/actions";
import { OWN_WORDS } from "@/lib/listening/own/words";

/** For an item whose network's keeping window has passed (LinkedIn's 48 hours). */
export function ReadAgainButton({ id }: { id: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      size="sm"
      variant="secondary"
      loading={busy}
      onClick={async () => {
        setBusy(true);
        const done = await answerOf(readItemAgainAction(id));
        setBusy(false);
        toast(done.error ?? done.notice ?? OWN_WORDS.readAgainDone, { tone: done.error ? "danger" : "success" });
        if (!done.error) router.refresh();
      }}
    >
      {OWN_WORDS.readAgain}
    </Button>
  );
}
