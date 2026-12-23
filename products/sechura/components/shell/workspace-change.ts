"use client";

import { attempt } from "@/lib/ui/attempt";
import { useCallback } from "react";
import { useRouter } from "next/navigation";
import { toast } from "@/packages/brand/react/Toaster";
import { configureWorkspaceAction } from "@/app/(work)/settings/workspace/actions";
import { undoConfigAction } from "@/app/(work)/configure-actions";

export type WorkspaceChangeOutcome = { status: "applied" | "proposed" | "confirm" | "error"; error?: string };

const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

export function useWorkspaceChange() {
  const router = useRouter();
  return useCallback(async (operations: Array<Record<string, unknown>>, summary: string, opts: { quiet?: boolean } = {}): Promise<WorkspaceChangeOutcome> => {
    const res = await attempt(configureWorkspaceAction({ operations, summary }));
    if (!res.ok || !res.data) {
      if (res.code === "reauth_required") {
        toast("Confirm it's you to change the workspace.", { tone: "info", action: { label: "Sign in again", onClick: () => { window.location.href = `/reauth?next=${encodeURIComponent(window.location.pathname)}`; } } });
      } else if (!opts.quiet) toast(res.error ?? "That change didn't go through.", { tone: "danger", duration: 9_000 });
      return { status: "error", error: res.error ?? "That change didn't go through." };
    }
    const d = res.data;
    if (d.status === "applied") {
      router.refresh();
      const revision = d.revision;
      toast(`${summary}.`, {
        tone: "success", duration: 8_000,
        action: {
          label: "Undo",
          onClick: () => void attempt(undoConfigAction({ revision })).then((u) => {
            if (!u.ok || !u.data) toast(u.error ?? "That couldn't be undone.", { tone: "danger" });
            else if (u.data.status === "applied") { router.refresh(); toast(`Undone: ${lower(summary)}.`, { tone: "info" }); }
            else toast("The undo was sent for approval.", { tone: "info" });
          }),
        },
      });
    } else if (d.status === "proposed") {
      toast(`Proposed: ${lower(summary)}.`, { tone: "info", description: `It applies once ${d.needs.replace(/^A manager/, "a manager")} approves it.` });
    }
    return { status: d.status };
  }, [router]);
}
