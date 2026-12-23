"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { CallbackRow } from "@/lib/outbound/callbacks";
import { callbackRefusalText } from "@/lib/outbound/callbacks";
import { OFFLINE_REASON, useConsoleDial } from "../console/dial-bridge";
import { SaveContactButton } from "../contacts/ContactName";
import { refusalText } from "../console/DialPad";
import RecordingPlayer from "../calls/RecordingPlayer";
import { callerHref } from "../calls/caller-links";
import { Page } from "../components/Page";
import { EmptyState, LoadFailed } from "../components/States";
import { ageLabel, callbackWho, kindWord, reasons, whenLabel, whoCalled, FOLLOW_TABS, type FollowTab, type WorkItem } from "./types";
import { dueOffset, dueWords } from "./due-words";
import { callbackGroups, plural, unavailableWords, waitingWords } from "./follow-words";
import { useWorklist } from "./useWorklist";
import { publishWorklistCount } from "./worklist-count";
import { useCallbacks } from "./useCallbacks";
import RescheduleDialog from "./RescheduleDialog";
import { Tabs } from "@/packages/brand/react/Tabs";
import { ReaderTimeline, type ReaderTimelineEvent } from "@/packages/brand/react/ReaderTimeline";
import { ViewFrame, ViewPane, ViewSwitch } from "@/packages/brand/react/ViewSwitch";
import { Segmented } from "@/packages/brand/react/Filter";
import { ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import { IdentCell, Table, TableSkeleton, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { Button, Chip } from "@/packages/brand/react/controls";
import { Person } from "@/packages/brand/react/Avatar";
import { Alert } from "@/packages/brand/react/Notice";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { Textarea } from "@/packages/brand/react/inputs";
import { Icon } from "@/packages/brand/react/icons";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { toast } from "@/packages/brand/react/Toaster";
import styles from "./FollowUps.module.css";
import { SuiteHead } from "@/packages/brand/react/SuiteHead";

type Show = "all" | "mine" | "free" | "done";
const SHOWS: Show[] = ["all", "mine", "free", "done"];
const SHOW_WORDS: Record<Show, string> = { all: "Everyone’s", mine: "Mine", free: "Not taken", done: "Done" };
const TAB_WORDS: Record<FollowTab, string> = { missed: "Missed calls", voicemail: "Voicemail", callbacks: "Callbacks" };
const tries = (n: number) => n === 0 ? "Not tried yet" : n === 1 ? "Tried once" : `Tried ${n} times`;
const length = (ms: number | null) => ms === null ? null : `${Math.floor(ms / 60_000)}:${String(Math.round(ms / 1000) % 60).padStart(2, "0")}`;
const ENDED: Record<string, string> = { done: "Marked done", called: "Called back", replaced: "Booked again" };
/** The missed calls or voicemails a tab shows: its kind, narrowed by Mine or Not taken. */
function itemsShown(items: WorkItem[], kind: "missed" | "voicemail", show: Show, userId: string): WorkItem[] {
  const ofKind = items.filter(i => i.kind === kind);
  return show === "mine" ? ofKind.filter(i => i.claimedBy?.userId === userId) : show === "free" ? ofKind.filter(i => !i.claimedBy) : ofKind;
}

/**
 * Follow-ups (`/worklist`): what is waiting to be returned, in three tabs with the head's own counts: **Missed calls** and
 * **Voicemail** (every member's shared list: take one, give it back, call back, mark it done) and **Callbacks** (booked in
 * the after-call form, due now first, then by day). Mine / Everyone's / Not taken narrow a tab; Done shows the last 7
 * days, so nothing vanishes without a trace. Dialling goes through the softphone (`dial-bridge.ts`), whichever page this
 * is on.
 */
export default function FollowUps({ userId, initialTab = "missed", initialShow = "all", onCount }: {
  userId: string; initialTab?: FollowTab; initialShow?: Show | string; onCount?: (count: number | null) => void;
}) {
  const [tab, setTab] = useState<FollowTab>(initialTab);
  const [show, setShow] = useState<Show>(SHOWS.includes(initialShow as Show) ? initialShow as Show : "all");
  const open = useWorklist(userId, false);
  const done = useWorklist(userId, true, show === "done");
  const callbacks = useCallbacks();
  const doneCallbacks = useCallbacks(true, show === "done");
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const items = open.items;
  const missed = items?.filter(i => i.kind === "missed").length ?? 0, voicemail = items?.filter(i => i.kind === "voicemail").length ?? 0;
  const due = callbacks.dueCount ?? 0;
  const known = !!items && callbacks.dueCount !== null;
  const openCount = items ? items.length : null;
  useEffect(() => {
    onCount?.(open.error ? null : openCount);
    publishWorklistCount(open.error ? null : items);
  }, [openCount, items, open.error, onCount]);

  function go(next: { tab?: FollowTab; show?: Show }) {
    const t = next.tab ?? tab, s = next.show ?? show;
    setTab(t); setShow(s);
    history.replaceState(history.state, "", `?tab=${t}${s === "all" ? "" : `&show=${s}`}`);
  }
  const badge = (n: number | null) => n ? <span className="fx-count" aria-hidden>{n > 99 ? "99+" : n}</span> : null;
  const counts: Record<FollowTab, number | null> = { missed: items ? missed : null, voicemail: items ? voicemail : null, callbacks: callbacks.dueCount };
  // Missed calls, Voicemail and Done callbacks are tables with a timeline beside them; the switch is drawn only while a tab has rows to show both ways.
  const shownItems = tab === "callbacks" ? null : (show === "done" ? done : open).items;
  const offered = tab === "callbacks" ? show === "done" && !!doneCallbacks.rows?.length
    : !!shownItems && itemsShown(shownItems, tab, show, userId).length > 0;

  const body = <>
    <Tabs id="follow-tabs" label="Follow-ups" value={tab} onValueChange={value => go({ tab: value as FollowTab })} flush
      items={FOLLOW_TABS.map(value => ({ value, label: <>{TAB_WORDS[value]}{badge(counts[value])}</> }))} />
    <ToolbarBand label="Whose follow-ups to show" className={styles.toolbar}>
      <Segmented label="Show" size="sm" value={show} onValueChange={value => go({ show: value as Show })}
        options={SHOWS.map(value => ({ value, label: SHOW_WORDS[value] }))} />
      <span className={styles.scope}>{show === "done" ? "Done in the last 7 days" : tab === "callbacks" ? "Due first, then by day" : "Oldest first"}</span>
      {offered && <ViewSwitch />}
    </ToolbarBand>
    <div role="tabpanel" aria-label={TAB_WORDS[tab]} className={styles.panel}>
      {tab === "callbacks"
        ? <CallbacksTab userId={userId} reader={show === "done" ? doneCallbacks : callbacks} show={show} now={now}
          onClear={() => go({ show: "all" })} />
        : <ItemsTab kind={tab} userId={userId} reader={show === "done" ? done : open} show={show} now={now}
          refreshOpen={open.refresh} onClear={() => go({ show: "all" })} />}
    </div>
  </>;
  const framed = <ViewFrame storageKey={`cape.follow-ups-${tab === "callbacks" ? "done-callbacks" : tab}.view`} defaultView="table">{body}</ViewFrame>;
  return <Page title="Follow-ups" description={known ? waitingWords(missed, voicemail, due) : open.error || callbacks.error ? "Couldn’t check what is waiting." : "Checking what is waiting…"}>
    {framed}
  </Page>;
}

/** Missed calls or voicemails: one table, the rows the filter keeps. */
function ItemsTab({ kind, userId, reader, show, now, refreshOpen, onClear }: {
  kind: "missed" | "voicemail"; userId: string; reader: ReturnType<typeof useWorklist>; show: Show; now: number;
  refreshOpen: () => void; onClear: () => void;
}) {
  const { items, error, refused, busy, refresh, act } = reader;
  const dial = useConsoleDial();
  const router = useRouter();
  const [calling, setCalling] = useState<string | null>(null);
  const [finishing, setFinishing] = useState<WorkItem | null>(null);
  const word = kindWord(kind).toLowerCase();
  const ofKind = (items ?? []).filter(i => i.kind === kind);
  const rows = itemsShown(items ?? [], kind, show, userId);
  const callable = (item: WorkItem) => item.callerClass ? item.callerClass === "presented" && !!item.callerNumber : !!item.callerNumber;
  const voice = kind === "voicemail";

  async function callBack(item: WorkItem) {
    if (calling) return;
    setCalling(item.id);
    try {
      await dial.callBack({ id: item.id, kind: item.kind, callerNumber: item.callerNumber });
      router.push("/console");
    } catch (failure) {
      const f = failure as { code?: string; detail?: string; message?: string };
      toast(`${whoCalled(item) ?? "The caller"} not called back`, { tone: "danger",
        description: f.code === "not_available" ? OFFLINE_REASON : refusalText(f.code, f.detail) });
      if (f.code === "already_claimed" || f.code === "item_done") refresh();
    } finally { setCalling(null); }
  }

  const caption = show === "done" ? `${kindWord(kind)}s done in the last 7 days` : `${kindWord(kind)}s waiting`;
  if (error && !items) return <LoadFailed message={error} onRetry={refused ? undefined : refresh} />;
  if (!items) return <Table caption={caption} stack><THead><Tr><Th>Caller</Th><Th>When</Th>{voice && <Th>Voicemail</Th>}<Th>Taken by</Th><Th><span className="fx-sr-only">Actions</span></Th></Tr></THead>
    <TBody><TableSkeleton rows={3} columns={voice ? 5 : 4} label={`Loading ${word}s…`} /></TBody></Table>;
  if (!rows.length) return show === "done" ? <EmptyState filtered title={`No ${word}s done in the last 7 days.`} hint="Anything marked done shows here for a week."
      action={<Button onClick={onClear}>Show what is waiting</Button>} />
    : ofKind.length ? <EmptyState filtered title={show === "mine" ? `You haven’t taken any ${word}s.` : `Every ${word} has been taken.`}
      hint={`${plural(ofKind.length, `${word} is`, `${word}s are`)} waiting in Everyone’s.`} action={<Button onClick={onClear}>Show everyone’s</Button>} />
    : <EmptyState title={voice ? "No voicemails waiting." : "No missed calls waiting."}
      hint={voice ? "When nobody can answer and a caller leaves a message, it lands here with a player and their first words."
        : "When a caller rings and nobody answers, the call lands here so someone can ring them back."} />;

  const anyCallable = show !== "done" && rows.some(i => callable(i) && (!i.claimedBy || i.claimedBy.userId === userId));
  /** One item's pieces, the same in its table row and its timeline event. */
  const parts = (item: WorkItem) => {
    const mine = item.claimedBy?.userId === userId, free = !item.claimedBy;
    const who = whoCalled(item) ?? "Unknown caller";
    const whose = <span className="fx-sr-only"> the {word} from {who}</span>;
    return { mine, free, who,
      title: item.callerNumber ? <Link className="fx-link" href={callerHref(item.interactionId)}>{who}</Link> : who,
      sub: [who !== (item.callerDisplay ?? item.callerNumber) && item.callerDisplay, reasons[item.reason], item.numberLabel && `to ${item.numberLabel}`].filter(Boolean).join(" · "),
      // Whose the caller is in Fennec: the call raises no task there, so this row is where its owner sees it is theirs.
      flags: item.fennecOwner ? <Chip size="sm" tone={item.fennecOwner.yours ? "accent" : "quiet"} icon={<SuiteHead app="fennec" size={14} />} data-fennec-owner>
          {item.fennecOwner.yours ? "Yours in Customers" : `${item.fennecOwner.name}’s in Customers`}</Chip>
        : !item.savedContact && callable(item) && item.callerDisplay && !item.contact?.people.length ? <SaveContactButton number={item.callerDisplay} clientId={item.clientId} onSaved={refresh} /> : undefined,
      voicemail: <>{item.voicemail?.importState === "imported"
            ? <RecordingPlayer key={item.voicemail.segmentId} segmentId={item.voicemail.segmentId} mono durationMs={item.voicemail.durationMs} from={who} />
            : <span className={styles.muted}>{item.voicemail?.importState === "failed" ? "This message couldn’t be fetched, so it can’t be played."
              : item.voicemail?.importState === "deleted-by-retention" ? "Deleted when its keeping period ended."
              : `Arriving${length(item.voicemail?.durationMs ?? null) ? ` (${length(item.voicemail!.durationMs)})` : ""}…`}</span>}
            {item.transcript?.length ? <q className={styles.words}>{item.transcript.join(" ")}</q> : null}</>,
      owner: show === "done" ? <IdentCell title={item.doneAt ? whenLabel(item.doneAt) : "Done"}
              sub={[item.doneBy && `by ${item.doneBy.userId === userId ? "you" : item.doneBy.name}`, item.doneNote && `“${item.doneNote}”`].filter(Boolean).join(" · ") || undefined} />
            : free ? <Chip size="sm" tone="warning">Not taken</Chip>
            : <Person name={item.claimedBy!.name} person={item.claimedBy!.userId} size="xs">{mine ? `${item.claimedBy!.name} (you)` : item.claimedBy!.name}</Person>,
      actions: <div className={styles.actions}>
            {(free || mine) && (callable(item)
              ? <Button size="sm" disabled={!!busy || !!calling || !dial.ready} title={!dial.ready ? dial.reason ?? undefined : undefined}
                loading={calling === item.id} onClick={() => void callBack(item)} leading={<Icon name="phone-outgoing" />}>Call back{whose}</Button>
              : <span className={styles.muted}>{item.callerClass === "unrecognised" ? "Number not recognised" : "Number withheld"}: nothing to call</span>)}
            {free && <Button size="sm" disabled={!!busy} loading={busy === item.id && !finishing} onClick={() => void act(item, "claim")}>I’ll take it{whose}</Button>}
            {mine && <Button size="sm" disabled={!!busy} onClick={() => void act(item, "release")}>Give it back{whose}</Button>}
            {(free || mine) && <Button size="sm" disabled={!!busy} onClick={() => setFinishing(item)}>Done{whose}</Button>}
          </div> };
  };
  // The tab reads oldest first; the timeline takes a copy in the order the calls came in, oldest first too.
  const byTime = [...rows].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  return <>
    {error && <Alert tone="danger" live="assertive" className={styles.alert}>{error}</Alert>}
    {anyCallable && !dial.ready && dial.reason && <p className={styles.why}><Icon name="phone-outgoing" size={14} />{dial.reason}</p>}
    <ViewPane view="timeline">
    <ReaderTimeline order="ascending" groupBy="day" aria-label={caption}
      events={byTime.map((item): ReaderTimelineEvent => {
        const p = parts(item);
        return { key: item.id, at: item.createdAt, title: p.title,
          children: <div className={styles.callback}>
            {(p.sub || p.flags) && <span className={styles.line}>{p.sub && <span className={styles.muted}>{p.sub}</span>}{p.flags}</span>}
            {voice && <div className={styles.voice}>{p.voicemail}</div>}
            {/* Done, on the timeline: when as the reader's relative time, beside the day headings rather than a second date style. */}
            <span className={styles.line}>{show === "done"
              ? <>Done{item.doneAt && <LocalTime at={item.doneAt} format="relative" past className={styles.muted} />}<span className={styles.muted}>{[
                item.doneBy && `by ${item.doneBy.userId === userId ? "you" : item.doneBy.name}`, item.doneNote && `“${item.doneNote}”`].filter(Boolean).join(" · ")}</span></>
              : p.owner}</span>
            {show !== "done" && p.actions}
          </div> };
      })} />
    </ViewPane>
    <ViewPane view="table">
    <Table caption={caption} stack>
      <THead><Tr><Th>Caller</Th><Th>When</Th>{voice && <Th>Voicemail</Th>}<Th>{show === "done" ? "Done" : "Taken by"}</Th>
        {show !== "done" && <Th><span className="fx-sr-only">Actions</span></Th>}</Tr></THead>
      <TBody>{rows.map(item => {
        const p = parts(item);
        return <Tr key={item.id} data-item={item.id} data-state={item.state}>
          <Td><IdentCell titleText={p.who}
            title={p.title}
            sub={p.sub}
            flags={p.flags} /></Td>
          <Td><IdentCell title={whenLabel(item.createdAt)} sub={show === "done" ? undefined : `Waiting ${ageLabel(item.createdAt, now)}`} /></Td>
          {voice && <Td className={styles.voice}>{p.voicemail}</Td>}
          <Td>{p.owner}</Td>
          {show !== "done" && <Td end>{p.actions}</Td>}
        </Tr>;
      })}</TBody>
    </Table>
    </ViewPane>
    <DoneDialog item={finishing} busy={!!busy} onClose={() => setFinishing(null)}
      onDone={async note => { if (finishing && await act(finishing, "done", note)) { setFinishing(null); refreshOpen(); } }} />
  </>;
}

/** Done, with an optional note for whoever reads it later in the Done list. */
function DoneDialog({ item, busy, onClose, onDone }: { item: WorkItem | null; busy: boolean; onClose: () => void; onDone: (note: string) => Promise<void> }) {
  const [note, setNote] = useState("");
  useEffect(() => { if (item) setNote(""); }, [item]);
  return <Dialog open={!!item} onOpenChange={next => { if (!next) onClose(); }}>
    <DialogContent size="sm">
      <form onSubmit={event => { event.preventDefault(); void onDone(note); }}>
        <DialogTitle>Mark done</DialogTitle>
        <DialogDescription>{item ? `The ${kindWord(item.kind).toLowerCase()} from ${whoCalled(item) ?? "an unknown caller"} leaves the list. It stays under Done for 7 days.` : ""}</DialogDescription>
        <Field label="What happened" optional hint="For example: called back, booked a viewing." className={styles.dialogField}>
          <Textarea value={note} onValueChange={setNote} maxLength={500} rows={3} />
        </Field>
        <DialogFooter>
          <Button type="button" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" loading={busy}>Mark done</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}

/** Who a callback is to, leading to all calls with the number. */
function CallbackWhoLink({ row }: { row: CallbackRow }) {
  return <Link className="fx-link" href={callerHref(row.interactionId)}>{row.savedContact?.name ?? <span className={styles.number}>{row.callerNumber}</span>}</Link>;
}

/** Beside who a callback is to: Save as contact when nobody saved the number. */
function CallbackWhoAside({ row, onSaved }: { row: CallbackRow; onSaved?: () => void }) {
  return !row.savedContact && onSaved ? <SaveContactButton number={row.callerNumber} clientId={row.clientId} onSaved={onSaved} /> : null;
}

/** Who a closed callback was to, as a table cell. */
function CallbackWho({ row, sub }: { row: CallbackRow; sub?: string }) {
  return <IdentCell titleText={callbackWho(row)} sub={sub} title={<CallbackWhoLink row={row} />}
    flags={row.savedContact ? <CallbackWhoAside row={row} /> : undefined} />;
}

/** Callbacks: a timeline, due first, then a heading per day, with the ones still to come ahead of now. */
function CallbacksTab({ userId, reader, show, now, onClear }: {
  userId: string; reader: ReturnType<typeof useCallbacks>; show: Show; now: number; onClear: () => void;
}) {
  const { rows, error, refused, refresh } = reader;
  const dial = useConsoleDial();
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [moving, setMoving] = useState<CallbackRow | null>(null);
  const all = rows ?? [];
  const list = show === "mine" ? all.filter(r => r.mine || r.takenBy?.userId === userId) : show === "free" ? all.filter(r => r.owner.kind === "team" && r.state !== "dialled") : all;
  const yours = (row: CallbackRow) => row.mine || row.owner.kind === "team";

  async function callNow(row: CallbackRow) {
    if (busy) return;
    setBusy(row.id);
    try {
      await dial.callBack({ id: row.id, kind: "callback", callerNumber: row.callerNumber });
      router.push("/console");
    } catch (failure) {
      const f = failure as { code?: string; detail?: string; message?: string };
      toast(`${callbackWho(row)} not called`, { tone: "danger", description: f.code === "not_available" ? OFFLINE_REASON : callbackRefusalText(f.code, f.detail) ?? refusalText(f.code, f.detail) });
      refresh();
    } finally { setBusy(null); }
  }
  async function markDone(row: CallbackRow) {
    if (busy) return;
    setBusy(row.id);
    const failed = (description: string) => toast(`Callback to ${callbackWho(row)} not marked done`, { tone: "danger", description });
    try {
      const response = await fetch(`/api/callbacks/${encodeURIComponent(row.id)}/done`, { method: "POST", credentials: "same-origin", cache: "no-store" });
      if (!response.ok) {
        const data = await response.json().catch(() => ({})) as { code?: string };
        failed(data.code === "on_call" ? "It is being called right now. Finish the call first." : callbackRefusalText(data.code) ?? unavailableWords(data.code) ?? "That couldn’t be saved. Try again.");
      } else toast(`Done: callback to ${callbackWho(row)}`, { tone: "success", description: "It stays under Done for 7 days." });
    } catch { failed("Couldn’t reach the server. Check your connection and try again."); }
    finally { setBusy(null); refresh(); }
  }

  if (error && !rows) return <LoadFailed message={error} onRetry={refused ? undefined : refresh} />;
  if (!rows) return <Table caption="Callbacks" stack><THead><Tr><Th>Who</Th><Th>Due</Th><Th>Note</Th><Th>Whose</Th><Th><span className="fx-sr-only">Actions</span></Th></Tr></THead>
    <TBody><TableSkeleton rows={3} columns={5} label="Loading callbacks…" /></TBody></Table>;
  if (!list.length) return show === "done" ? <EmptyState filtered title="No callbacks closed in the last 7 days." hint="A callback that is called, marked done or booked again shows here for a week."
      action={<Button onClick={onClear}>Show what is waiting</Button>} />
    : all.length ? <EmptyState filtered title={show === "mine" ? "None of these callbacks is yours." : "Every callback is someone’s own."}
      hint={`${plural(all.length, "callback is", "callbacks are")} in Everyone’s.`} action={<Button onClick={onClear}>Show everyone’s</Button>} />
    : <EmptyState title="No callbacks booked."
      hint="When you choose “Call back later” in the after-call form, the callback lands here on its day, and moves to Due now when it is time." />;

  // The Done list reads newest closed first; the timeline takes a copy by when each was due, the time its rows show, newest first.
  const byDue = [...list].sort((a, b) => Date.parse(b.dueAt) - Date.parse(a.dueAt));
  if (show === "done") return <>
    <ViewPane view="timeline">
    <ReaderTimeline order="descending" groupBy="day" aria-label="Callbacks closed in the last 7 days"
      events={byDue.map((row): ReaderTimelineEvent => ({
        key: row.id, at: row.dueAt, when: dueWords(row, new Date(now)), icon: <Icon name="phone-outgoing" />,
        title: <CallbackWhoLink row={row} />,
        children: <div className={styles.callback}>
          {row.savedContact && <span className={styles.line}><CallbackWhoAside row={row} /></span>}
          <span className={styles.muted}>{[row.savedContact && row.callerNumber, row.numberLabel, tries(row.attempts)].filter(Boolean).join(" · ")}</span>
          {/* When it closed as the reader's relative time, so the day headings are the timeline's only dates. */}
          <span className={styles.line}>{ENDED[row.closeReason ?? "done"] ?? "Closed"}{row.closedAt && <LocalTime at={row.closedAt} format="relative" past className={styles.muted} />}
            {row.closedBy && <span className={styles.muted}>by {row.closedBy.userId === userId ? "you" : row.closedBy.name}</span>}</span>
          {row.note ? <span className={styles.note}>“{row.note}”</span> : <span className={styles.muted}>No note</span>}
        </div>,
      }))} />
    </ViewPane>
    <ViewPane view="table">
    <Table caption="Callbacks closed in the last 7 days" stack>
    <THead><Tr><Th>Who</Th><Th>Was due</Th><Th>How it ended</Th><Th>Note</Th></Tr></THead>
    <TBody>{list.map(row => <Tr key={row.id} data-callback={row.id}>
      <Td><CallbackWho row={row} sub={[row.savedContact && row.callerNumber, row.numberLabel].filter(Boolean).join(" · ") || undefined} /></Td>
      <Td><IdentCell title={dueWords(row, new Date(now))} sub={tries(row.attempts)} /></Td>
      <Td><IdentCell title={ENDED[row.closeReason ?? "done"] ?? "Closed"} sub={[row.closedAt && whenLabel(row.closedAt),
        row.closedBy && `by ${row.closedBy.userId === userId ? "you" : row.closedBy.name}`].filter(Boolean).join(" ") || undefined} /></Td>
      <Td>{row.note ? <span className={styles.note}>“{row.note}”</span> : <span className={styles.muted}>No note</span>}</Td>
    </Tr>)}</TBody>
  </Table>
    </ViewPane>
  </>;

  return <>
    {error && <Alert tone="danger" live="assertive" className={styles.alert}>{error}</Alert>}
    {list.some(r => r.state === "due") && !dial.ready && dial.reason && <p className={styles.why}><Icon name="phone-outgoing" size={14} />{dial.reason}</p>}
    <ReaderTimeline order="ascending" groupBy="day" aria-label="Callbacks" now={{ at: now, label: "Now" }}
      events={callbackGroups(list, now).flatMap(group => group.rows).map((row): ReaderTimelineEvent => {
        const late = row.state === "due" && Date.parse(row.dueAt) < now - 60_000;
        const whose = row.state === "dialled" ? <Chip size="sm" tone="info">{row.takenBy?.userId === userId ? "You are calling" : `${row.takenBy?.name ?? "Someone"} is calling`}</Chip>
          : row.owner.kind === "team" ? <Chip size="sm" tone="quiet" icon={<Icon name="users" size={12} />}>Team</Chip>
          : <Person name={row.owner.name} person={row.owner.userId} size="xs">{row.mine ? "You" : row.owner.name}</Person>;
        return {
          key: row.id, at: row.dueAt, icon: <Icon name="phone-outgoing" />,
          title: <CallbackWhoLink row={row} />,
          children: <div className={styles.callback}>
            <span className={styles.line}>{dueWords(row, new Date(now))}<span className={late ? styles.late : styles.muted}>{dueOffset(row.dueAt, now)}</span>
              {row.requested && <Chip size="sm" tone="quiet">They asked for this time</Chip>}{whose}</span>
            <span className={styles.muted}>{[row.savedContact && row.callerNumber, row.numberLabel, `Booked by ${row.createdBy.userId === userId ? "you" : row.createdBy.name}`, tries(row.attempts)].filter(Boolean).join(" · ")}</span>
            {row.note && <span className={styles.note}>“{row.note}”</span>}
            <div className={styles.line}>
              <CallbackWhoAside row={row} onSaved={refresh} />
              {row.state === "due" && yours(row) && <Button size="sm" disabled={!!busy || !dial.ready} title={!dial.ready ? dial.reason ?? undefined : undefined}
                loading={busy === row.id} onClick={() => void callNow(row)} leading={<Icon name="phone-outgoing" />}>Call now</Button>}
              {row.state !== "dialled" && yours(row) && <Button size="sm" disabled={!!busy} onClick={() => setMoving(row)}>Reschedule</Button>}
              {row.state !== "dialled" && yours(row) && <Button size="sm" disabled={!!busy} onClick={() => void markDone(row)}>Done</Button>}
            </div>
          </div>,
        };
      })} />
    <RescheduleDialog row={moving} onClose={() => setMoving(null)} onMoved={() => { setMoving(null); refresh(); }} />
  </>;
}
