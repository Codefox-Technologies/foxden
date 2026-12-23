"use client";

import { Button } from "@/packages/brand/react/controls";
import { useWorkspaceChange } from "@/components/shell/workspace-change";
import { useState } from "react";

export function RestoreBoard({ board, instant }: { board: { key: string; name: string }; instant: boolean }) {
  const change = useWorkspaceChange();
  const [busy, setBusy] = useState(false);
  const label = instant ? "Restore" : "Propose restoring";
  return <Button size="sm" loading={busy} aria-label={`${label} ${board.name}`} onClick={async () => {
    setBusy(true);
    await change([{ op: "restore_board", key: board.key }], `Restored ${board.name}`);
    setBusy(false);
  }}>{label}</Button>;
}
