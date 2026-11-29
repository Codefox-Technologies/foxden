"use client";
import { useEffect, useRef, useState } from "react";
import { ApiError, request, toastFailure, useResource } from "../admin/ui";
import { toast } from "@/packages/brand/react/Toaster";
import { PRIORITIES, priorityLabel } from "@/lib/engine/assign-rules";
import styles from "./Waiting.module.css";
import { CardHeader } from "@/packages/brand/react/Card";
import { Button, Chip } from "@/packages/brand/react/controls";
import { Avatar } from "@/packages/brand/react/Avatar";
import { hueFor } from "@/packages/brand/react/person-hues";
import { WaitGauge } from "@/packages/brand/react/Now";
import { Alert } from "@/packages/brand/react/Notice";

/** One waiting caller, as `GET /api/lead/queue` reads it (`lib/lead/queue.ts`). */
export type WaitingCaller = {
  visitId: string; interactionId: string; clientName: string; lineLabel: string | null; callerNumber: string | null;
  waitingSince: string; maxWaitAt: string; priority: number; state: "waiting" | "connecting" | "joining"; connectingTo: string | null;
  assignment: { id: string; kind: "assign" | "pull"; targetUserId: string; targetName: string; byName: string; delivered: boolean; deadline: string } | null;
};
/** Who may be picked in Assign…: the board's agents, Available ones only (the engine decides again). */
export type Pickable = { userId: string; name: string; available: boolean };

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.max(0, seconds) % 60).padStart(2, "0")}`;
/** A refusal, said as what the lead can do about it. */
function refusal(error: unknown, kind: "assign" | "pull" | "priority", name?: string): string {
  const code = error instanceof ApiError ? error.code : null;
  if (code === "not_waiting" || code === "not_found") return "That caller is no longer waiting.";
  if (code === "past_max_wait") return "That caller has reached the longest wait and is going to voicemail.";
  if (kind === "pull") return code === "target_busy" ? "You’re on a call or one is ringing for you. Take the next one when you’re free."
    : "Take call rings on your console: open Console and Go available first.";
  if (code === "target_busy") return `${name ?? "That agent"} is busy now. Pick someone else.`;
  if (code === "target_away") return `${name ?? "That agent"} is Away (missed calls).`;
  if (code === "target_offline") return `${name ?? "That agent"} is not taking calls now.`;
  return error instanceof ApiError ? error.message : "Couldn’t reach Cape. Try again.";
}

/**
 * The Waiting strip (plan 04 Phase 1): one row per caller waiting in a queue, in the order agents are offered them —
 * Urgent, then High, then the longest wait. Each row is an instrument: the wait in mono on the library's wait gauge
 * (neutral, then gold past half the queue's longest wait, then red past three quarters of it — act now, before the
 * caller goes to voicemail), the line and the caller, the priority as a word, and who it is offered to with the seconds left. Keys: Assign… (an Available agent), Take call (to the lead's own console), Priority. The list is
 * read every 2 s; the times run on this page's 1 s clock, corrected to the server's.
 */
export default function Waiting({ agents, now }: { agents: Pickable[]; now: number }) {
  const resource = useResource<{ now: string; callers: WaitingCaller[] }>("/api/lead/queue", 2000);
  const skew = useRef(0);
  const [picking, setPicking] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => { if (resource.data) skew.current = Date.parse(resource.data.now) - Date.now(); }, [resource.data]);
  const callers = resource.data?.callers ?? [];
  const at = now + skew.current;
  const secondsFrom = (iso: string) => Math.max(0, Math.floor((at - Date.parse(iso)) / 1000));
  const secondsTo = (iso: string) => Math.max(0, Math.ceil((Date.parse(iso) - at) / 1000));
  // A row that left the strip takes its picker with it.
  useEffect(() => {
    if (picking && !callers.some(c => c.visitId === picking)) setPicking(null);
  }, [callers, picking]);

  async function act(caller: WaitingCaller, kind: "assign" | "pull" | "priority", body: Record<string, unknown>, done: string, name?: string) {
    setBusy(caller.visitId);
    try {
      await request(`/api/lead/queue/${encodeURIComponent(caller.visitId)}/${kind}`, "POST", body);
      toast(done, { tone: "success" }); setPicking(null);
    } catch (error) {
      const who = caller.lineLabel ?? caller.clientName;
      toastFailure(kind === "assign" ? `${who} wasn’t assigned` : kind === "pull" ? "Call not taken" : `Priority for ${who} not changed`, error, e => refusal(e, kind, name));
    }
    finally { setBusy(null); resource.refresh(); }
  }

  const longest = callers.length ? Math.max(...callers.map(c => secondsFrom(c.waitingSince))) : 0;
  return <section className={`fx-card ${styles.strip}`} aria-label="Waiting" data-empty={callers.length === 0 || undefined}>
    <CardHeader title="Waiting" aside={<span className={styles.summary}>{!resource.data ? "Reading the queue…" : callers.length === 0 ? "Nobody is waiting."
      : <><strong>{callers.length}</strong> {callers.length === 1 ? "caller" : "callers"} · longest <strong>{clock(longest)}</strong></>}</span>} />
    {!!resource.error && <Alert size="sm" tone="warning">Updates have stopped; this list may be out of date.</Alert>}
    {callers.length > 0 && <ol className={styles.rows}>{callers.map(caller => {
      const waited = secondsFrom(caller.waitingSince), total = Math.max(1, (Date.parse(caller.maxWaitAt) - Date.parse(caller.waitingSince)) / 1000);
      const offered = caller.assignment, left = offered ? secondsTo(offered.deadline) : 0;
      const free = agents.filter(a => a.available && a.userId !== offered?.targetUserId);
      const label = caller.lineLabel ?? caller.clientName;
      const open = picking === caller.visitId, disabled = busy !== null || caller.state !== "waiting";
      return <li key={caller.visitId} className={styles.row} data-priority={caller.priority} data-state={caller.state}>
        <div className={styles.wait}><WaitGauge elapsed={waited} line={total / 2} breach={total * 0.75}>
          <time className={styles.age} dateTime={caller.waitingSince} aria-label={`Waiting ${clock(waited)}`}>{clock(waited)}</time></WaitGauge></div>
        <div className={styles.who}>
          <p className={styles.line}><strong>{label}</strong>{caller.lineLabel && caller.lineLabel !== caller.clientName && <span>{caller.clientName}</span>}</p>
          {/* Only a presented number comes back (`lib/lead/queue.ts`): none is also an unrecognised or missing one, not always withheld. */}
          <p className={styles.caller} data-caller-number>{caller.callerNumber ?? "Number not shown"}</p>
        </div>
        <div className={styles.status}>
          {/* Urgent is red (act now), High gold (needs doing): never the accent, which is not a priority. */}
          {caller.priority > 0 && <Chip size="sm" tone={caller.priority >= 100 ? "danger" : "warning"} data-priority={caller.priority}>{priorityLabel(caller.priority)}</Chip>}
          {offered ? <span className={styles.offered} data-delivered={offered.delivered || undefined}>
            {offered.kind === "pull" ? "Ringing your console" : <>Offered to <strong>{offered.targetName}</strong></>}
            <b className={styles.left}>{left}s</b></span>
            : caller.state === "connecting" ? <span className={styles.offered}>{caller.connectingTo ? `${caller.connectingTo} is answering` : "An agent is answering"}</span>
            : caller.state === "joining" ? <span className={styles.offered}>Joining the queue</span>
            // Every available agent is offered it — and with nobody available, it waits: the words hold either way.
            : <span className={styles.everyone}>Offered to every available agent</span>}
        </div>
        <div className={styles.keys}>
          <Button type="button" size="sm" aria-expanded={open} aria-controls={`assign-${caller.visitId}`} disabled={disabled}
            onClick={() => setPicking(open ? null : caller.visitId)}>Assign…</Button>
          <Button type="button" size="sm" variant="primary" disabled={disabled}
            onClick={() => act(caller, "pull", {}, "Ringing on your console now.")}>Take call</Button>
          <select className={`fx-select ${styles.prio}`} aria-label={`Priority for ${label}`} value={caller.priority} disabled={busy !== null || caller.state === "joining"}
            onChange={event => act(caller, "priority", { priority: Number(event.target.value) }, `Priority set to ${priorityLabel(Number(event.target.value))}.`)}>
            {PRIORITIES.map(p => <option key={p.value} value={p.value}>{p.label}</option>)}
          </select>
        </div>
        {open && <AssignPicker id={`assign-${caller.visitId}`} label={label} agents={free} busy={busy === caller.visitId}
          onCancel={() => setPicking(null)} onAssign={agent => act(caller, "assign", { userId: agent.userId }, `Offered to ${agent.name}. It comes back to everyone if they don’t answer.`, agent.name)} />}
      </li>;
    })}</ol>}
  </section>;
}

/** Assign…: the Available agents as a radio list, and one key. Nobody Available says so instead. */
function AssignPicker({ id, label, agents, busy, onCancel, onAssign }: { id: string; label: string; agents: Pickable[]; busy: boolean;
  onCancel: () => void; onAssign: (agent: Pickable) => void }) {
  const [chosen, setChosen] = useState<string | null>(null);
  const agent = agents.find(a => a.userId === chosen) ?? null;
  return <form id={id} className={styles.picker} onSubmit={event => { event.preventDefault(); if (agent) onAssign(agent); }}
    onKeyDown={event => { if (event.key === "Escape") onCancel(); }}>
    {agents.length === 0 ? <p className={styles.none}>No agent is available right now. Take the call yourself, or raise its priority.</p>
      : <fieldset><legend>Offer {label} to</legend>
        <div className={styles.choices}>{agents.map(a => <label key={a.userId} className={styles.choice}>
          <input type="radio" name={`${id}-agent`} value={a.userId} checked={chosen === a.userId} onChange={() => setChosen(a.userId)} />
          <Avatar name={a.name} hue={hueFor(a.userId)} size="sm" />{a.name}</label>)}</div></fieldset>}
    <div className={styles.pickerKeys}>
      <Button type="button" size="sm" onClick={onCancel}>Cancel</Button>
      {agents.length > 0 && <Button size="sm" variant="primary" disabled={!agent || busy}>{busy ? "Assigning…" : agent ? `Assign to ${agent.name}` : "Assign"}</Button>}
    </div>
  </form>;
}
