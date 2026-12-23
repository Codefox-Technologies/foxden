"use client";

import { useState } from "react";
import NextLink from "next/link";
import { useRouter } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { Link } from "@/packages/brand/react/Link";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { ReleaseCard } from "@/components/review/ReleaseCard";
import { RELEASE_SAYS } from "@/lib/outward/release-words";

/**
 * A person who can manage the app lets them in (without counting against today's limit); anyone may
 * leave them out. Neither is a tool's. `byTool`: how many of them a tool's change brought.
 */
export function HeldNotice({
  id,
  held,
  byTool,
  limit,
  manage,
  letIn,
  leaveOut,
}: {
  id: string;
  held: number;
  byTool: number;
  limit: number;
  manage: boolean;
  letIn: (id: string, pick: { count?: number; contactIds?: string[] }) => Promise<ActionState>;
  leaveOut: (id: string, contactIds?: string[]) => Promise<ActionState>;
}) {
  const router = useRouter();
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const people = held === 1 ? "1 person" : `${held.toLocaleString("en-GB")} people`;
  async function run(call: () => Promise<ActionState>) {
    setBusy(true);
    try {
      const done = await answerOf(call());
      if (done?.error) return toastError("That did not work", done.error);
      if (done?.notice) toast(done.notice, { tone: "success" });
      router.refresh();
    } finally {
      setBusy(false);
    }
  }
  return (
    <ReleaseCard
      id="held"
      heldBy={byTool > 0 ? "a tool's change" : "its daily entry limit"}
      // The number shown, no more: anyone held after this was drawn stays held.
      release={manage ? { says: RELEASE_SAYS.journeyHeld, release: { shape: "input", act: ((pick: { count: number }) => letIn(id, pick)) as (input: never) => Promise<ActionState>, input: { count: held } }, failWords: "Not let in", sendBack: null } : null}
    >
      <p className="growth-release-says">
        {`${people} ${held === 1 ? "waits" : "wait"} to enter`}
        {byTool > 0 ? (byTool === held ? ": a tool's change brought them in." : `: ${byTool.toLocaleString("en-GB")} from a tool's change, the rest past the daily limit of ${limit.toLocaleString("en-GB")}.`) : `: past the daily limit of ${limit.toLocaleString("en-GB")}.`}
      </p>
      <span className="growth-actions">
        <Link asChild>
          <NextLink href={`/journeys/${id}?people=held`}>See who</NextLink>
        </Link>
        <Button
          size="sm"
          variant="secondary"
          loading={busy}
          onClick={async () => {
            const ok = await confirm({ title: `Leave ${people} out?`, message: "They do not enter, and are recorded as left out.", confirmLabel: "Leave them out", cancelLabel: "Keep them waiting", tone: "danger" });
            if (ok) await run(() => leaveOut(id));
          }}
        >
          Leave them out
        </Button>
      </span>
    </ReleaseCard>
  );
}
