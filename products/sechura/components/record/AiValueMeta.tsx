"use client";

import { attempt } from "@/lib/ui/attempt";
import { useState } from "react";
import { Sparkles } from "lucide-react";
import type { AiValueDetails } from "@/lib/ai/columns/read";
import { recomputeAiValueAction } from "@/app/(work)/ai-column-actions";
import { formatRelativeTime } from "@codefox/shared/format/index.ts";
import { toast } from "@/packages/brand/react/Toaster";
import { useAiAvailability } from "@/components/shell/WorkspaceContext";

export function AiValueMeta({ detail, recordId, canRecompute, onDone }: { detail: AiValueDetails | undefined; recordId: string; canRecompute: boolean; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const ai = useAiAvailability();
  if (!detail) return null;
  async function again() {
    setBusy(true);
    const r = await attempt(recomputeAiValueAction({ recordId, field: detail!.field }));
    setBusy(false);
    if (!r.ok) return void toast(r.error ?? "That didn't go through.", { tone: "danger" });
    toast("Computing it again.", { tone: "info" });
    onDone();
  }
  const when = detail.computedAt ? formatRelativeTime(detail.computedAt) : null;
  return (
    <div className="sx-ai-meta">
      <span className="sx-ai-mark"><Sparkles size={12} strokeWidth={1.75} aria-hidden />AI</span>
      {detail.state === "ok" && <span>{detail.model ? `${detail.model} · ` : ""}{detail.tier === "best" ? "best" : "fast"}{when ? ` · ${when}` : ""}</span>}
      {detail.state === "ok" && detail.stale && <span>Made with an older set-up</span>}
      {detail.state === "pending" && <span>Computing…</span>}
      {detail.state === "missing" && <span>Not computed yet</span>}
      {detail.state === "error" && <span>{detail.message ?? "Couldn't compute."}</span>}
      {canRecompute && ai?.column[detail.tier] === null && detail.state !== "pending" && <button type="button" disabled={busy} onClick={() => void again()}>{busy ? "Starting…" : detail.state === "missing" ? "Compute" : "Compute again"}</button>}
    </div>
  );
}
