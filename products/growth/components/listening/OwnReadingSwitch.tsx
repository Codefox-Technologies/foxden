"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { answerOf } from "@/components/shell/answers";
import { Switch } from "@/packages/brand/react/Choice";
import { toast } from "@/packages/brand/react/Toaster";
import { setOwnChannelReadingAction } from "@/app/(app)/inbox/actions";
import { OWN_WORDS } from "@/lib/listening/own/words";

export function OwnReadingSwitch({ accountId, handle, on }: { accountId: string; handle: string; on: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <Switch
      aria-label={OWN_WORDS.switchLabel(handle)}
      checked={on}
      readOnly={busy}
      onChange={async (event) => {
        setBusy(true);
        const done = await answerOf(setOwnChannelReadingAction(accountId, event.currentTarget.checked));
        setBusy(false);
        toast(done.error ?? done.notice ?? OWN_WORDS.on, { tone: done.error ? "danger" : "success" });
        if (!done.error) router.refresh();
      }}
    />
  );
}
