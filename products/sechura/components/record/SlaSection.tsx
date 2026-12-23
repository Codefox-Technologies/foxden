"use client";

import { useEffect, useState } from "react";
import { Timer } from "lucide-react";
import type { Id } from "@/lib/core/types";
import { LoadFailed } from "@/components/ui/LoadFailed";
import { formatDateTime, formatRelativeTime } from "@codefox/shared/format/index.ts";
import { Popover, PopoverContent, PopoverTrigger } from "@/packages/brand/react/Popover";

/**
 * Loads from the session route, which answers only for a record the viewer can read. Nothing is drawn when no
 * SLA applies.
 */
/** `warned`: one of the policy's warning thresholds has passed (absent from an older server: not warned). */
interface Target { target: "response" | "resolution"; state: "pending" | "met"; dueAt: string | null; metAt: string | null; breached: boolean; warned?: boolean }
interface Clock { clockId: Id; policy: string; state: string; paused: boolean; pauseReason: string | null; startedAt: string; targets: Target[] }

const STATE: Record<string, string> = { active: "Running", completed: "Completed", stopped: "Stopped", cancelled: "Cancelled" };
const nameOf = (t: Target) => (t.target === "response" ? "Response" : "Resolution");

function targetLine(t: Target): string {
  if (t.state === "met") return `${nameOf(t)}: met ${formatDateTime(new Date(t.metAt!))}${t.breached ? " (late)" : ""}`;
  if (!t.dueAt) return `${nameOf(t)}: paused`;
  const due = new Date(t.dueAt);
  return `${nameOf(t)}: ${t.breached ? "breached" : "due"} ${formatRelativeTime(due)} (${formatDateTime(due)})`;
}

function summary(clocks: Clock[], now: number): { text: string; tone: "late" | "soon" | "ok" | "paused" | "met" | "done" } {
  const running = clocks.filter((c) => c.state === "active");
  const pending = running.flatMap((c) => c.targets.filter((t) => t.state === "pending").map((t) => ({ c, t })));
  const late = pending.find(({ t }) => t.breached || (t.dueAt && new Date(t.dueAt).getTime() < now));
  if (late) return { text: `${nameOf(late.t)} overdue${late.t.dueAt ? `, ${formatRelativeTime(new Date(late.t.dueAt))}` : ""}`, tone: "late" };
  const timed = pending.filter(({ t }) => t.dueAt).sort((a, b) => new Date(a.t.dueAt!).getTime() - new Date(b.t.dueAt!).getTime())[0];
  if (timed && !timed.c.paused) {
    // At risk by the policy's own warning thresholds (warnAt), as the SLA queue and Home say it.
    return { text: `${nameOf(timed.t)} due ${formatRelativeTime(new Date(timed.t.dueAt!))}`, tone: timed.t.warned ? "soon" : "ok" };
  }
  if (pending.length) return { text: "Paused", tone: "paused" };
  const ended = clocks.flatMap((c) => c.targets);
  if (ended.some((t) => t.breached)) return { text: "Breached", tone: "late" };
  if (ended.length && ended.every((t) => t.state === "met")) return { text: "Met", tone: "met" };
  return { text: STATE[clocks[0]!.state] ?? "Stopped", tone: "done" };
}

export function SlaSection({ recordId, tick = 0 }: { recordId: Id; tick?: number }) {
  const [clocks, setClocks] = useState<Clock[] | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [failed, setFailed] = useState(false);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let live = true;
    void fetch(`/api/records/${recordId}/sla`).then(async (res) => {
      const j = await res.json().catch(() => null);
      if (!live) return;
      setFailed(!res.ok || !j);
      if (res.ok && j) setClocks(j.clocks);
    }).catch(() => live && setFailed(true));
    return () => { live = false; };
  }, [recordId, tick, tries]);
  useEffect(() => {
    if (!clocks?.some((c) => c.state === "active")) return;
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, [clocks]);

  if (failed && !clocks) return <LoadFailed what="The SLA" onRetry={() => setTries((n) => n + 1)} />;
  if (!clocks?.length) return null;
  const s = summary(clocks, now);
  return (
    <div className="sx-fact">
      <span className="sx-fact-label" aria-hidden>SLA</span>
      <span className="sx-fact-value">
        <Popover>
          <PopoverTrigger className="sx-sla-badge" data-tone={s.tone} aria-label={`SLA: ${s.text}`}>
            <Timer size={16} strokeWidth={2} aria-hidden />{s.text}
          </PopoverTrigger>
          <PopoverContent className="sx-sla-pop" align="start" aria-label="SLA clocks">
            <ul className="sx-sla-list">
              {clocks.map((c) => (
                <li key={c.clockId}>
                  <strong>{c.policy}</strong>
                  <span className="wl-muted"> · {c.state === "active" && c.paused ? `Paused${c.pauseReason ? `: ${c.pauseReason}` : ""}` : STATE[c.state] ?? c.state} · started {formatDateTime(new Date(c.startedAt))}</span>
                  {c.targets.map((t) => <div key={t.target} className="sx-sla-target" data-breached={t.breached || undefined}>{targetLine(t)}</div>)}
                </li>
              ))}
            </ul>
          </PopoverContent>
        </Popover>
      </span>
    </div>
  );
}
