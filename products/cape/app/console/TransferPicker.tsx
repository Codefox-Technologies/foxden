"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { ListOrdered, PhoneForwarded } from "lucide-react";
import { Skeleton } from "@/packages/brand/react/Skeleton";
import { Button } from "@/packages/brand/react/controls";
import { Alert } from "@/packages/brand/react/Notice";
import { Avatar } from "@/packages/brand/react/Avatar";
import { Dot } from "@/packages/brand/react/Marks";
import { Field } from "@/packages/brand/react/Form";
import { SearchInput, Textarea } from "@/packages/brand/react/inputs";
import { Kbd } from "@/packages/brand/react/Kbd";
import styles from "./TransferPicker.module.css";

export type TransferTarget = { kind: "agent"; userId: string } | { kind: "queue"; queueId: string } | { kind: "external"; destinationId: string };
export type TransferTargets = {
  agents: { userId: string; name: string; state: "available" | "busy" | "away" | "offline" }[];
  queues: { id: string; name: string }[];
  external?: { id: string; label: string; e164: string; maxMinutes?: number; display?: string }[];
};

export type PickerWords = {
  form: string;
  title: string;
  intro: string;
  action: string;
  cancel: string;
  pending: string;
  external: (label: string) => string;
  /** The defaults below are the names both real-call harnesses drive. */
  group?: string;
  note?: string;
  search?: string;
};
const TRANSFER_WORDS: PickerWords = {
  form: "Transfer",
  title: "Transfer the caller",
  intro: "Choose who takes the caller. Then you write up the call.",
  action: "Transfer call",
  cancel: "Cancel transfer",
  pending: "Transferring the caller…",
  external: label => `The caller hears hold music while ${label} rings. If nobody answers, the caller comes back to you.`,
};

const STATE_WORD = { available: "Available", busy: "Busy", away: "Away", offline: "Offline" } as const;
const STATE_WHY = { available: null, busy: "On a call or writing one up", away: "Missed calls in a row", offline: "Not taking calls" } as const;
const ORDER = ["available", "busy", "away", "offline"];

/**
 * Each radio is named by what it shows ("Alex (available)"), which the real-call harnesses drive. `words` carries the copy;
 * `withExternal`/`withNote` drop what a use doesn't offer.
 */
export default function TransferPicker({ load, onError, onTransfer, onCancel, pending, reload = 0, alert = null, words = TRANSFER_WORDS, withExternal = true, withQueues = true, withNote = true }: {
  load: () => Promise<TransferTargets>;
  onError: (error: unknown) => void;
  onTransfer: (target: TransferTarget, note: string) => void;
  onCancel: () => void;
  pending: boolean;
  reload?: number;
  alert?: string | null;
  words?: PickerWords;
  withExternal?: boolean;
  withQueues?: boolean;
  withNote?: boolean;
}) {
  const [targets, setTargets] = useState<TransferTargets | null>(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState("");
  const [note, setNote] = useState("");
  const list = useRef<HTMLDivElement | null>(null);
  const id = useId();
  useEffect(() => {
    let mounted = true;
    setFailed(false);
    void load().then(result => { if (mounted) setTargets(result); }).catch(error => {
      if (mounted) { setFailed(true); onError(error); }
    });
    return () => { mounted = false; };
    // This picker belongs to one call/session; retry and a refused choice reload its targets explicitly.
  }, [retry, reload]);
  useEffect(() => { list.current?.querySelector("input:checked")?.closest("label")?.scrollIntoView({ block: "nearest" }); }, [selected]);
  const needle = search.trim().toLocaleLowerCase(), digits = search.replace(/[\s()-]/g, "");
  const matches = (name: string) => name.toLocaleLowerCase().includes(needle);
  const agents = [...(targets?.agents ?? [])].filter(agent => matches(agent.name)).sort((a, b) =>
    ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || a.name.localeCompare(b.name));
  const queues = withQueues ? (targets?.queues ?? []).filter(queue => matches(queue.name)) : [];
  const external = withExternal ? (targets?.external ?? []).filter(item => matches(item.label) || (!!digits && item.e164.includes(digits))) : [];
  const agent = agents.find(item => selected === `agent:${item.userId}` && item.state === "available");
  const queue = queues.find(item => selected === `queue:${item.id}`);
  const destination = external.find(item => selected === `external:${item.id}`);
  const target: TransferTarget | null = agent ? { kind: "agent", userId: agent.userId } : queue ? { kind: "queue", queueId: queue.id }
    : destination ? { kind: "external", destinationId: destination.id } : null;
  const free = (targets?.agents ?? []).filter(item => item.state === "available").length;
  const intoList = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "ArrowDown") return;
    const radios = [...(list.current?.querySelectorAll<HTMLInputElement>("input[type=radio]:not(:disabled)") ?? [])];
    const to = radios.find(radio => radio.checked) ?? radios[0];
    if (to) { event.preventDefault(); to.focus(); }
  };
  // Every control is off while a transfer is pending (a <fieldset disabled> would do it, but cannot be the sheet's flex column).
  const radio = (value: string, name: string, disabled = false, describedBy?: string) => <input type="radio" className={styles.radio} name={`${id}-target`}
    value={value} aria-label={name} aria-describedby={describedBy} disabled={disabled || pending} checked={selected === value} onChange={() => setSelected(value)} />;

  return <form className={styles.sheet} aria-label={words.form} data-pending={pending || undefined} onSubmit={event => {
    event.preventDefault();
    if (target && !pending) onTransfer(target, note.trim());
  }}>
    <div className={styles.head}>
      <div><h3 className={styles.title}>{words.title}</h3><p className={styles.intro}>{words.intro}</p></div>
      <span className={styles.esc} aria-hidden><Kbd>Esc</Kbd> cancels</span>
    </div>
    {!targets && !failed && <div className={styles.fields} aria-busy="true"><span className={styles.srOnly}>{withQueues ? "Loading who you can transfer to…" : "Loading your colleagues…"}</span>
      <Skeleton height={40} />{[0, 1, 2].map(i => <div key={i} className={styles.skelRow} aria-hidden><Skeleton width={8} height={8} pill /><Skeleton width={["40%", "28%", "50%"][i]} height={14} /><Skeleton width={64} height={12} /></div>)}</div>}
    {failed && !targets && <div className={styles.loading}><p className={styles.intro}>The list didn’t load.</p><Button type="button" size="sm" onClick={() => setRetry(retry + 1)}>Try again</Button></div>}
    {targets && <div className={styles.fields}>
      <SearchInput className={styles.search} aria-label={words.search ?? "Search colleagues, queues and numbers"} autoFocus value={search} disabled={pending} clearable={false}
        placeholder={withQueues ? "Search names, queues, numbers" : withExternal ? "Search names, numbers" : "Search names"} onKeyDown={intoList}
        onValueChange={next => { setSearch(next); setSelected(""); }} />
      <div className={styles.list} ref={list} role="radiogroup" aria-label={words.group ?? "Transfer to"}>
        {agents.length > 0 && <div className={styles.group} role="group" aria-labelledby={`${id}-agents`}>
          <p className={styles.groupHead}><span id={`${id}-agents`}>Colleagues</span><small>{free} of {targets.agents.length} free now</small></p>
          {agents.map(item => {
            const why = STATE_WHY[item.state], whyId = `${id}-why-${item.userId}`;
            return <label key={item.userId} className={styles.row} data-state={item.state}>
              {radio(`agent:${item.userId}`, `${item.name} (${item.state})`, item.state !== "available", why ? whyId : undefined)}
              <Avatar name={item.name} size="xs" className={styles.face} aria-hidden /><span className={styles.name}>{item.name}</span>
              <span className={styles.state} aria-hidden>{STATE_WORD[item.state]}{why && <small id={whyId}>{why}</small>}</span>
            </label>;
          })}
        </div>}
        {queues.length > 0 && <div className={styles.group} role="group" aria-labelledby={`${id}-queues`}>
          <p className={styles.groupHead}><span id={`${id}-queues`}>Queues</span><small>the next free person takes it</small></p>
          {queues.map(item => <label key={item.id} className={styles.row} data-kind="queue">
            {radio(`queue:${item.id}`, `${item.name} (queue)`)}
            <ListOrdered className={styles.mark} aria-hidden /><span className={styles.name}>{item.name}</span><span className={styles.state} aria-hidden>Queue</span>
          </label>)}
        </div>}
        {external.length > 0 && <div className={styles.group} role="group" aria-labelledby={`${id}-external`}>
          <p className={styles.groupHead}><span id={`${id}-external`}>Outside numbers</span><small>saved by your manager</small></p>
          {external.map(item => {
            const limitId = `${id}-limit-${item.id}`;
            return <label key={item.id} className={styles.row} data-kind="external">
              {radio(`external:${item.id}`, `${item.label}, ${item.e164}`, false, item.maxMinutes ? limitId : undefined)}
              <PhoneForwarded className={styles.mark} aria-hidden />
              <span className={styles.name}>{item.label}<span className={styles.num} aria-hidden>{item.display ?? item.e164}</span></span>
              {item.maxMinutes ? <span className={styles.limit} id={limitId}>up to {item.maxMinutes} min</span> : <span />}
            </label>;
          })}
        </div>}
        {agents.length + queues.length + external.length === 0 && <p className={styles.empty}>Nobody matches that search.</p>}
      </div>
      {destination && <p className={styles.extNote} role="note">{words.external(destination.label)}</p>}
      {withNote && <Field label={words.note ?? "Transfer note (optional)"} className={styles.note}>
        <Textarea rows={1} maxLength={280} showCount value={note} disabled={pending} onValueChange={setNote} /></Field>}
    </div>}
    {alert && <Alert tone="danger" live="assertive" size="sm" className={styles.alert}>{alert}</Alert>}
    <div className={styles.foot}>
      {pending ? <p className={styles.pending} aria-live="polite"><Dot tone="info" />{words.pending}</p>
        : <span className={styles.chosen} aria-hidden>{target ? chosenName(target, targets) : "Choose someone above"}</span>}
      <span className={styles.buttons}>
        <Button size="touch" type="button" disabled={pending} onClick={onCancel}>{words.cancel}</Button>
        <Button variant="primary" size="touch" type="submit" disabled={!target || pending}>{words.action}</Button>
      </span>
    </div>
  </form>;
}

function chosenName(target: TransferTarget, targets: TransferTargets | null): string {
  if (target.kind === "agent") return `To ${targets?.agents.find(a => a.userId === target.userId)?.name ?? "your colleague"}`;
  if (target.kind === "queue") return `To the ${targets?.queues.find(q => q.id === target.queueId)?.name ?? ""} queue`;
  return `To ${targets?.external?.find(d => d.id === target.destinationId)?.label ?? "outside number"}`;
}
