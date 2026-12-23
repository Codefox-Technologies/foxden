"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "@/packages/brand/react/Toaster";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { personOptions } from "@/components/people/Who";
import { Select } from "@/components/ui/Select";
import { setBoardOwnerAction } from "@/app/(work)/configure-actions";
import { attempt } from "@/lib/ui/attempt";
import type { Person } from "@/lib/ui/directory";

export function BoardOwner({ board, people, mine = false }: { board: { id: string; name: string }; people: Person[]; mine?: boolean }) {
  const confirm = useConfirm();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  async function name(id: string) {
    const p = people.find((x) => x.id === id);
    if (!p) return;
    const who = p.me ? "You" : p.name;
    if (!(await confirm({
      title: p.me ? `Become the owner of ${board.name}?` : `Make ${p.name} the owner of ${board.name}?`,
      message: `${who} will decide who can see the board and who is on it.${mine ? " You stay on it and can edit everything, but only the new owner can hand it back." : ""}`,
      confirmLabel: p.me ? "Become the owner" : "Make them the owner",
      tone: mine ? "danger" : "primary",
    }))) return;
    setBusy(true);
    const r = await attempt(setBoardOwnerAction({ boardId: board.id, ownerId: id }));
    setBusy(false);
    if (r.ok) { toast(`${who} now ${p.me ? "own" : "owns"} ${board.name}.`, { tone: "success" }); router.refresh(); }
    else if (r.code === "reauth_required") toast("Confirm it's you to change the board's owner.", { tone: "info", action: { label: "Sign in again", onClick: () => { window.location.href = `/reauth?next=${encodeURIComponent(window.location.pathname + window.location.search)}`; } } });
    else toast(r.error ?? "That didn't go through.", { tone: "danger", duration: 9_000 });
  }
  return <Select label={mine ? "Hand this board to" : `New owner of ${board.name}`} value="" placeholder={mine ? "Hand this board to…" : "New owner…"} disabled={busy}
    options={personOptions(people.filter((p) => p.kind === "member" && !(mine && p.me)))} onChange={(id) => void name(id)} />;
}
