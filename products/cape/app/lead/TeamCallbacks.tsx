"use client";
import { useEffect, useState } from "react";
import { ApiError, request, toastFailure, useResource } from "../admin/ui";
import { toast } from "@/packages/brand/react/Toaster";
import type { CallbackRow } from "@/lib/outbound/callbacks";
import { dueOffset, dueWords } from "../worklist/due-words";
import styles from "./TeamCallbacks.module.css";
import { CardHeader } from "@/packages/brand/react/Card";
import { Button, Chip } from "@/packages/brand/react/controls";
import { Person } from "@/packages/brand/react/Avatar";
import { hueFor } from "@/packages/brand/react/person-hues";
import { Alert } from "@/packages/brand/react/Notice";
import { ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import { IdentCell, Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { Icon } from "@/packages/brand/react/icons";
import { ReaderTimeline, type ReaderTimelineEvent } from "@/packages/brand/react/ReaderTimeline";
import { ViewFrame, ViewPane, ViewSwitch } from "@/packages/brand/react/ViewSwitch";

type Reassign = { kind: "team" } | { kind: "user"; userId: string };

function refusal(error: unknown): string {
  const code = error instanceof ApiError ? error.code : null;
  if (code === "not_reassignable") return "Some of those are being called or already done, so nothing was moved. The list has been refreshed.";
  if (code === "unknown_agent") return "That agent isn’t on this team any more. Pick someone else.";
  return error instanceof ApiError ? error.message : "Couldn’t reach the server. Try again.";
}

export default function TeamCallbacks() {
  const resource = useResource<{ callbacks: CallbackRow[]; agents: { userId: string; name: string }[] }>("/api/lead/callbacks", 10_000);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [target, setTarget] = useState("team");
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const rows = resource.data?.callbacks ?? [];
  const agents = resource.data?.agents ?? [];
  const movable = rows.filter(row => row.state !== "dialled");
  useEffect(() => {
    setChosen(current => { const ids = new Set(movable.map(r => r.id)); const next = new Set([...current].filter(id => ids.has(id))); return next.size === current.size ? current : next; });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resource.data]);
  const due = rows.filter(row => row.state === "due").length;
  const all = movable.length > 0 && movable.every(row => chosen.has(row.id));
  const toggle = (id: string, on: boolean) => setChosen(current => { const next = new Set(current); if (on) next.add(id); else next.delete(id); return next; });

  async function move(ids: string[], to: Reassign, name: string, from: Reassign | null): Promise<boolean> {
    try {
      const result = await request<{ reassigned: number }>("/api/lead/callbacks/reassign", "POST", { ids, to });
      toast(`${result.reassigned} ${result.reassigned === 1 ? "callback" : "callbacks"} moved to ${name}.`, { tone: "success",
        ...(from ? { action: { label: "Undo", onClick: () => void move(ids, from, from.kind === "team" ? "the team" : agents.find(a => a.userId === from.userId)?.name ?? "that agent", null).then(() => resource.refresh()) } } : {}) });
      return true;
    } catch (error) { toastFailure(`Callbacks not moved to ${name}`, error, refusal); return false; }
  }
  async function reassign() {
    if (!chosen.size || busy) return;
    const to: Reassign = target === "team" ? { kind: "team" } : { kind: "user", userId: target };
    const name = target === "team" ? "the team" : agents.find(a => a.userId === target)?.name ?? "that agent";
    const owners = new Set(rows.filter(row => chosen.has(row.id)).map(row => row.owner.kind === "team" ? "team" : row.owner.userId));
    const only = owners.size === 1 ? [...owners][0] : null;
    const from: Reassign | null = only === null ? null : only === "team" ? { kind: "team" } : { kind: "user", userId: only };
    setBusy(true);
    try { if (await move([...chosen], to, name, from)) setChosen(new Set()); }
    finally { setBusy(false); resource.refresh(); }
  }

  const toolbar = <ToolbarBand label="Reassign callbacks">
      <label className={styles.to}>Reassign selected to<select className={`fx-select fx-btn-sm ${styles.pick}`} value={target} disabled={busy} onChange={event => setTarget(event.target.value)}>
        <option value="team">Team (anyone free)</option>{agents.map(a => <option key={a.userId} value={a.userId}>{a.name}</option>)}</select></label>
      <Button type="button" size="sm" variant="primary" disabled={!chosen.size || busy} title={!chosen.size ? "Tick the callbacks to move first." : undefined} onClick={() => void reassign()}>
        {busy ? "Reassigning…" : chosen.size ? `Reassign ${chosen.size}` : "Reassign"}</Button>
    </ToolbarBand>;
  const pick = (row: CallbackRow) => <input type="checkbox" className={styles.pickBox} aria-label={`Select the callback to ${row.callerNumber}`} checked={chosen.has(row.id)}
            disabled={row.state === "dialled" || busy} onChange={event => toggle(row.id, event.target.checked)} />;
  const whose = (row: CallbackRow) => row.owner.kind === "team" ? <Chip size="sm" tone="quiet" icon={<Icon name="users" size={12} />}>Team</Chip>
            : <Person name={row.owner.name} hue={hueFor(row.owner.userId)} size="xs" />;
  const state = (row: CallbackRow, late: boolean) => row.state === "dialled" ? <Chip size="sm" tone="info" icon={<Icon name="phone-outgoing" size={12} />}>{`${row.takenBy?.name ?? "Someone"} is calling`}</Chip>
            : row.state === "due" ? <Chip size="sm" tone={late ? "danger" : "warning"}>Due</Chip> : <Chip size="sm" tone="quiet">Later</Chip>;
  const byDue = [...rows].sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt));

  return <section className={`fx-card ${styles.panel}`} aria-label="Team callbacks"><ViewFrame storageKey="cape.team-callbacks.view" defaultView="table">
    <CardHeader title="Team callbacks" aside={<span className={styles.summary}>{!resource.data ? "Checking callbacks…" : rows.length === 0 ? "No callbacks booked. Callbacks anyone on the team books show here."
      : <><strong>{rows.length}</strong> booked · <strong>{due}</strong> due</>}</span>} actions={rows.length > 0 ? <ViewSwitch /> : undefined} />
    {!!resource.error && <div className={styles.pad}><Alert size="sm" tone="warning">Updates have stopped; this list may be out of date.</Alert></div>}
    {rows.length > 0 && <>
      <ViewPane view="timeline">
        <ReaderTimeline order="ascending" groupBy="day" aria-label="The team’s callbacks" now={{ at: now, label: "Now" }} filters={toolbar}
          events={byDue.map((row): ReaderTimelineEvent => {
            const late = row.state === "due" && Date.parse(row.dueAt) < now - 60_000;
            return { key: row.id, at: row.dueAt, when: dueWords(row, new Date(now)), title: <span className={styles.number}>{row.callerNumber}</span>,
              children: <div className={styles.event}>
                <span className={styles.line}><span className={styles.offset} data-late={late || undefined}>{dueOffset(row.dueAt, now)}</span>{whose(row)}{state(row, late)}</span>
                <span className={styles.sub}>{row.numberLabel || "Unlabelled number"} · {row.clientLabel}{row.note && <span className={styles.note}> · “{row.note}”</span>}</span>
                <label className={styles.line}>{pick(row)}Select</label>
              </div> };
          })} />
      </ViewPane>
      <ViewPane view="table">
    <Table caption="The team’s callbacks" toolbar={toolbar}>
      <THead><Tr><Th width={44}><input type="checkbox" className={styles.pickBox} aria-label="Select all" checked={all} disabled={!movable.length || busy}
        onChange={event => setChosen(event.target.checked ? new Set(movable.map(r => r.id)) : new Set())} /></Th>
        <Th>Due</Th><Th>Number</Th><Th>Whose</Th><Th>State</Th></Tr></THead>
      <TBody>{rows.map(row => {
        const late = row.state === "due" && Date.parse(row.dueAt) < now - 60_000;
        return <Tr key={row.id} data-state={row.state} data-callback={row.id} picked={chosen.has(row.id)}>
          <Td>{pick(row)}</Td>
          <Td><IdentCell title={dueWords(row, new Date(now))} sub={<span className={styles.offset} data-late={late || undefined}>{dueOffset(row.dueAt, now)}</span>} /></Td>
          <Td><IdentCell title={<span className={styles.number}>{row.callerNumber}</span>} titleText={row.callerNumber}
            sub={<>{row.numberLabel || "Unlabelled number"} · {row.clientLabel}{row.note && <span className={styles.note}> · “{row.note}”</span>}</>} /></Td>
          <Td>{whose(row)}</Td>
          <Td>{state(row, late)}</Td>
        </Tr>;
      })}</TBody>
    </Table>
      </ViewPane>
    </>}
  </ViewFrame></section>;
}
