"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { allowAddressAction } from "@/app/(dashboard)/documents/actions";
import { attempt } from "@/lib/attempt";
import { Button } from "@/packages/brand/react/controls";
import { toast } from "@/packages/brand/react/toast-store";

/** It sends nothing itself, so the toast says what is `next`. */
export default function AllowAddress({ docId, recipientId, name, next }: { docId: string; recipientId: string; name: string; next?: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  async function allow() {
    setBusy(true);
    const res = await attempt(`Could not allow ${name}'s address`, () => allowAddressAction(docId, recipientId));
    setBusy(false);
    if (res.error) return;
    toast(`${name} can be emailed again`, { tone: "success", description: next });
    router.refresh();
  }
  return (
    <Button size="sm" loading={busy} onClick={() => void allow()}>
      Allow this address again
      <span className="fx-sr-only"> for {name}</span>
    </Button>
  );
}
