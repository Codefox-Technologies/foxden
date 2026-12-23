"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf } from "@/components/shell/answers";
import { Button, buttonClass } from "@/packages/brand/react/controls";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { Icon } from "@/packages/brand/react/icons";
import { toast, toastError } from "@/packages/brand/react/Toaster";

export function OutcomeActions({ outcomeLabel, exportHref, makeSegment }: { outcomeLabel: string | null; exportHref: string | null; makeSegment: (() => Promise<ActionState & { href?: string }>) | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <>
      {makeSegment && outcomeLabel ? (
        <Button
          size="sm"
          variant="secondary"
          loading={busy}
          leading={<Icon name="list-filter" />}
          onClick={async () => {
            setBusy(true);
            try {
              const done = await answerOf(makeSegment());
              if (done?.error) return toastError("No segment was made", done.error);
              toast(done.notice ?? "Segment made.", { tone: "success", ...(done.href ? { action: { label: "Open it", onClick: () => router.push(done.href!) } } : {}) });
            } finally {
              setBusy(false);
            }
          }}
        >
          Make a segment of these
        </Button>
      ) : null}
      {exportHref ? (
        <a className={buttonClass({ size: "sm", variant: "ghost" })} href={exportHref} download>
          <Icon name="download" />
          Export
        </a>
      ) : null}
    </>
  );
}

export function PickWinner({ rest, noun = "subject", versions, pick }: { rest: string; noun?: "subject" | "version"; versions: Partial<Record<"a" | "b" | "c", string>>; pick: (variant: "a" | "b" | "c") => Promise<ActionState> }) {
  const router = useRouter();
  const confirm = useConfirm();
  const [busy, setBusy] = useState<"a" | "b" | "c" | null>(null);
  const keys = (["a", "b", "c"] as const).filter((k) => versions[k] !== undefined);
  const choose = async (variant: "a" | "b" | "c") => {
    const ok = await confirm({
      title: `Send ${noun} ${variant.toUpperCase()} to the rest?`,
      message: `${noun === "subject" ? `"${versions[variant]}"` : `Version ${variant.toUpperCase()} (${versions[variant]})`} goes to the other ${rest}. Mail that goes cannot be called back.`,
      confirmLabel: `Send ${noun} ${variant.toUpperCase()}`,
      cancelLabel: "Not yet",
      tone: "primary",
    });
    if (!ok) return;
    setBusy(variant);
    try {
      const done = await answerOf(pick(variant));
      if (done?.error) return toastError("That did not work", done.error);
      if (done?.notice) toast(done.notice, { tone: "success" });
      router.refresh();
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="growth-actions">
      {keys.map((k) => (
        <Button key={k} variant="secondary" loading={busy === k} onClick={() => choose(k)}>
          Send {noun} {k.toUpperCase()} to the rest
        </Button>
      ))}
    </div>
  );
}
