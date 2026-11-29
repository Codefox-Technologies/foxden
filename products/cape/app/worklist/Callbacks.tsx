"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlarmClock, CheckCircle2, PhoneOutgoing } from "lucide-react";
import { callbackRefusalText, type CallbackRow } from "@/lib/outbound/callbacks";
import { dueOffset, dueWords } from "./due-words";
import { PURPOSE_WORDS } from "@/lib/outbound/rule-words";
import { useConsoleDial } from "../console/dial-bridge";
import { refusalText } from "../console/DialPad";
import { callerHref } from "../calls/caller-links";
import type { useCallbacks } from "./useCallbacks";
import RowsSkeleton from "./RowsSkeleton";
import { EmptyState, LoadFailed } from "../components/States";
import styles from "./Worklist.module.css";
import { Button, Chip } from "@/packages/brand/react/controls";
import { Alert } from "@/packages/brand/react/Notice";
import { Link as TextLink } from "@/packages/brand/react/Link";
import { Icon } from "@/packages/brand/react/icons";
import { toast } from "@/packages/brand/react/Toaster";
import own from "./Callbacks.module.css";

/**
 * Plan 03 P5: the Callbacks tab — the calls this agent or her team booked at wrap-up ("Call back later"), due first,
 * then the ones being called, then later ones. Each row says when, in the callee's own time and how late it is in
 * mono; who it belongs to ("Yours" or "Team"); whether they asked for that time (the `requested-time` evidence); the
 * note it was booked with; and how often it has been tried. **Call now** (a due one she may call: hers, or the team's)
 * claims it and dials in one engine decision through the console (`dial-bridge.ts`), from the line it was booked on;
 * **Mark done** closes it without a call. Refusals are said under the row, never as an alert.
 */
export default function Callbacks({ userId, standalone = false, reader }: { userId: string; standalone?: boolean; reader: ReturnType<typeof useCallbacks> }) {
  const { rows, dueCount, error, refused, refresh } = reader;
  const dial = useConsoleDial();
  const router = useRouter();
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  async function callNow(row: CallbackRow) {
    if (busy) return;
    setBusy(row.id);
    try {
      await dial.callBack({ id: row.id, kind: "callback", callerNumber: row.callerNumber });
      if (standalone) router.push("/console");
      else refresh();
    } catch (failure) {
      const f = failure as { code?: string; detail?: string; message?: string };
      // Placed, the console's call is the answer; refused, the toast says why.
      toast(`${row.callerNumber} not called`, { tone: "danger", description: f.code === "not_available" ? (f.message ?? "Go available on the console to call.") : callbackRefusalText(f.code, f.detail) ?? refusalText(f.code, f.detail) });
      refresh();
    } finally { setBusy(null); }
  }
  async function markDone(row: CallbackRow) {
    if (busy) return;
    setBusy(row.id);
    const failed = (description: string) => toast(`Callback to ${row.callerNumber} not marked done`, { tone: "danger", description });
    try {
      const response = await fetch(`/api/callbacks/${encodeURIComponent(row.id)}/done`, { method: "POST", credentials: "same-origin", cache: "no-store" });
      if (!response.ok) {
        const data = await response.json().catch(() => ({})) as { code?: string };
        failed(callbackRefusalText(data.code) ?? "Couldn’t mark this callback done. Try again.");
      } else toast(`Callback to ${row.callerNumber} marked done`, { tone: "success" });
    } catch { failed("Couldn’t reach Cape. Try again."); }
    finally { setBusy(null); refresh(); }
  }

  const list = rows ?? [];
  const later = list.findIndex(row => row.state === "pending");
  return <section className={`${styles.panel} ${standalone ? styles.standalone : ""}`} aria-label="Callbacks booked">
    <header className={styles.header}>
      <div className={styles.titleBlock}>
        {(!standalone || dueCount !== null || !error) && <div className={styles.titleRow}>{!standalone && <h2 className={styles.title}>Callbacks</h2>}{dueCount !== null && <span className={styles.count}>{dueCount} due</span>}</div>}
        <p className={styles.secondary}>Calls you or your team promised at wrap-up, in the callee’s own time. Due first.</p>
      </div>
      <div className={styles.tools}><Button size="sm" onClick={refresh} leading={<Icon name="refresh-cw" />}>Refresh callbacks</Button></div>
    </header>
    {list.some(row => row.state === "due") && !dial.ready && dial.reason && <p className={styles.callBackWhy}><PhoneOutgoing size={14} aria-hidden />{dial.reason}</p>}
    {error && rows && <Alert tone="danger" live="assertive" className={styles.alert}>{error}</Alert>}
    {error && !rows && <LoadFailed bare={!standalone} message={error} onRetry={refused ? undefined : refresh} />}
    {!rows && !error && <RowsSkeleton label="Loading callbacks…" />}
    {rows?.length === 0 && <EmptyState bare={!standalone} headingLevel={standalone ? 2 : 3} icon={standalone ? undefined : CheckCircle2}
      title="No callbacks booked." hint="Choose “Call back later” at wrap-up to book one." />}
    <ol className={styles.list}>
      {list.map((row, index) => {
        const callable = row.state === "due" && (row.mine || row.owner.kind === "team");
        const owner = row.state === "dialled" ? `${row.takenBy?.userId === userId ? "You are" : `${row.takenBy?.name ?? "Someone"} is`} calling`
          : row.owner.kind === "team" ? "Team" : row.mine ? "Yours" : row.owner.name;
        return [index === later && <li key="later" className={own.group} aria-hidden>Later</li>,
          <li key={row.id} className={styles.item} data-callback={row.id} data-state={row.state}>
          <span className={`${styles.mark} ${own.mark}`} data-due={row.state === "due" || undefined} aria-hidden><AlarmClock size={18} /></span>
          <div className={styles.identity}>
            <p className={styles.meta}><span>Callback</span><span>{PURPOSE_WORDS[row.purpose] ?? row.purpose}</span>
              <span>Booked by {row.createdBy.userId === userId ? "you" : row.createdBy.name}</span>
              {row.attempts > 0 && <span>Tried {row.attempts === 1 ? "once" : `${row.attempts} times`}</span>}</p>
            <h3 className={`${styles.brand} ${styles.number}`}>{row.callerNumber}</h3>
            <p className={styles.caller}><span>{row.numberLabel || "Unlabelled number"}</span><span className={styles.client}>{row.clientLabel}</span>
              <TextLink asChild><Link className={styles.history} href={callerHref(row.interactionId)} target={standalone ? undefined : "cape-caller"} aria-label={`Caller history for ${row.callerNumber}`}><Icon name="history" size={14} />Caller history</Link></TextLink></p>
            {row.note && <p className={own.note}>“{row.note}”</p>}
          </div>
          <div className={styles.side}>
            <span className={own.due} title={row.zoneSource === "line" ? "The line’s time (their number’s country has several time zones)" : "Their time"}>
              <b>{dueWords(row, new Date(now))}</b><small data-late={row.state === "due" && Date.parse(row.dueAt) < now - 60_000 || undefined}>{dueOffset(row.dueAt, now)}</small></span>
            {row.requested && <Chip tone="quiet" className={own.asked}>They asked for this time</Chip>}
            {/* Whose it is, in words on a quiet chip: "Yours" is never the accent, which is never "you" (canon 6). */}
            <Chip tone="quiet" className={styles.owner}>{owner}</Chip>
            {callable && <Button variant="primary" disabled={!!busy || !dial.ready} onClick={() => void callNow(row)}>
              <PhoneOutgoing size={15} aria-hidden />{busy === row.id ? "Calling…" : "Call now"}</Button>}
            {row.state !== "dialled" && (row.mine || row.owner.kind === "team") && <Button disabled={!!busy} onClick={() => void markDone(row)}>Mark done</Button>}
          </div>
        </li>];
      })}
    </ol>
  </section>;
}
