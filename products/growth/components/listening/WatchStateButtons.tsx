"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { answerOf, useHeld } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { toast } from "@/packages/brand/react/Toaster";
import type { WatchState } from "@/lib/db/schema/listening";
import type { WatchFormState } from "./WatchForm";

/** A manager's. Archive asks first. */
export function WatchStateButtons({ state, setState }: { state: WatchState; setState: (state: WatchState) => Promise<WatchFormState> }) {
  const router = useRouter();
  const confirm = useConfirm();
  const [pending, start] = useTransition();
  const held = useHeld(pending);
  const run = (next: WatchState) =>
    start(async () => {
      const done = await answerOf(setState(next));
      if (done.error) toast(done.error, { tone: "danger" });
      else {
        toast(done.notice ?? "Saved.", { tone: "success" });
        if (done.href) router.push(done.href);
        else router.refresh();
      }
    });
  return (
    <div className="growth-watch-state">
      {state === "on" ? (
        <Button type="button" {...held("paused", () => run("paused"))}>
          Pause
        </Button>
      ) : (
        <Button type="button" {...held("on", () => run("on"))}>
          {state === "archived" ? "Bring it back" : "Resume"}
        </Button>
      )}
      {state !== "archived" ? (
        <Button
          type="button"
          {...held("archived", async () => {
            if (await confirm({ title: "Archive this watch item?", message: "Nothing more is heard for it. Its counts stay, and you can bring it back.", confirmLabel: "Archive" })) run("archived");
          })}
        >
          Archive
        </Button>
      ) : null}
    </div>
  );
}
