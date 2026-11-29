"use client";

import { lazy, Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CheckCircle2, PhoneMissed, PhoneOutgoing, Voicemail } from "lucide-react";
import { useConsoleDial } from "../console/dial-bridge";
import { refusalText } from "../console/DialPad";
import RecordingPlayer from "../calls/RecordingPlayer";
import { callerHref } from "../calls/caller-links";
import { ageLabel, callerName, reasons, whenLabel, type WorkItem } from "./types";
import { useWorklist } from "./useWorklist";
import { publishWorklistCount, useWorklistCount } from "./worklist-count";
import { useCallbacks } from "./useCallbacks";
import RowsSkeleton from "./RowsSkeleton";
import { HeadBand, ScopeLine } from "@/packages/brand/react/Frame";
import { PageHeader } from "@/packages/brand/react/feedback";
import { Tabs } from "@/packages/brand/react/Tabs";
import { tabIds } from "@/packages/brand/react/tabs-state";
import { Chip } from "@/packages/brand/react/controls";
import { Alert } from "@/packages/brand/react/Notice";
import { Link as TextLink } from "@/packages/brand/react/Link";
import { Icon } from "@/packages/brand/react/icons";
import { toast } from "@/packages/brand/react/Toaster";
import { EmptyState, LoadFailed } from "../components/States";
import FennecContact from "../components/FennecContact";
import styles from "./Worklist.module.css";
import { safeSession } from "@/packages/brand/react/storage";
import { Button } from "@/packages/brand/react/controls";

/** How long a filed row stays on screen to land before the list closes over it. */
const FILED_MS = 1100;
/** Reliability B: `failed` is final (a refused import has already been tried three times; an absent one never existed), so "not ready yet" would be a false promise. */
const FAILED_VOICEMAIL = "Cape could not import this voicemail, so it can't be played here.";

/**
 * The callback worklist. The console shows it as its centre content while
 * the agent is offline or waiting; during an offer or a call it is `hidden`
 * (still polling, so the shell's status bar can show the count) and any
 * voicemail playing stops because its player unmounts.
 *
 * Direction A (design pass phase 6): each row has a kind mark, its age in
 * mono, a voicemail drawn as one short lane once it is loaded, and Claim /
 * Release / Mark done as keys. A row marked done lands as "Filed" for a moment
 * before the list closes over it (still under reduced motion, just without
 * the motion); the announcement is a polite live region, never a status role,
 * because the console keeps exactly one.
 *
 * Plan 03 P2: every open item (or one the agent holds) whose caller presented a number has **Call back** — the item
 * claimed and its caller dialled in one step, on the console's line (`dial-bridge.ts`). A withheld number says it has
 * nothing to call. On the Worklist page the call then opens the console, where it is.
 */
function WorklistPanel({ userId, hidden = false, standalone = false, onCount }: {
  userId: string; hidden?: boolean; standalone?: boolean; onCount?: (count: number | null) => void;
}) {
  const [done, setDone] = useState(false);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [now, setNow] = useState(() => Date.now());
  const [filing, setFiling] = useState<{ item: WorkItem; index: number; landed: boolean } | null>(null);
  const [filedText, setFiledText] = useState("");
  const { items, error, refused, busy, refresh, act } = useWorklist(userId, done);
  const dial = useConsoleDial();
  const router = useRouter();
  const [calling, setCalling] = useState<string | null>(null);
  const count = items && !done ? items.filter(item => item.state !== "done").length : undefined;
  useEffect(() => {
    if (done) return;
    onCount?.(error ? null : count ?? null);
    publishWorklistCount(error ? null : count ?? null);
  }, [count, error, done, onCount]);
  useEffect(() => {
    if (hidden) return;
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [hidden]);
  useEffect(() => {
    if (!filing?.landed) return;
    const timer = setTimeout(() => setFiling(null), FILED_MS);
    return () => clearTimeout(timer);
  }, [filing]);
  if (hidden) return null;
  // The row being filed stays where it was until the refreshed list no longer holds it, then lands.
  const rows: { item: WorkItem; filed?: true }[] = (items ?? []).map(item => ({ item }));
  if (filing?.landed && !done && !rows.some(row => row.item.id === filing.item.id)) rows.splice(Math.min(filing.index, rows.length), 0, { item: filing.item, filed: true });
  async function callBack(item: WorkItem) {
    if (calling) return;
    setCalling(item.id);
    try {
      await dial.callBack({ id: item.id, kind: item.kind, callerNumber: item.callerNumber });
      if (standalone) router.push("/console");
      else refresh();
    } catch (failure) {
      const f = failure as { code?: string; detail?: string; message?: string };
      toast(`${callerName(item) ?? "The caller"} not called back`, { tone: "danger", description: f.code === "not_available" ? (f.message ?? "Go available on the console to call back.") : refusalText(f.code, f.detail) });
      if (f.code === "already_claimed" || f.code === "item_done") refresh();
    } finally { setCalling(null); }
  }
  const callable = (item: WorkItem) => item.callerClass ? item.callerClass === "presented" && !!item.callerNumber : !!item.callerNumber;
  const anyCallable = !done && (items ?? []).some(item => item.state !== "done" && callable(item) && (item.state === "open" || item.claimedBy?.userId === userId));

  async function markDone(item: WorkItem) {
    setFiling({ item, index: items?.findIndex(row => row.id === item.id) ?? 0, landed: false });
    const ok = await act(item, "done", notes[item.id]);
    if (!ok) { setFiling(null); return; }
    setNotes(current => { const next = { ...current }; delete next[item.id]; return next; });
    setFiling(current => current && current.item.id === item.id ? { ...current, landed: true } : current);
    setFiledText(`Filed: ${item.numberLabel || "Unlabelled number"}, ${callerName(item) || "unknown caller"}, is done.`);
  }
  return <section className={`${styles.panel} ${standalone ? styles.standalone : ""}`} aria-label="Callback worklist">
    <header className={styles.header}>
      <div className={styles.titleBlock}>
        {/* On the Worklist page the page head and the tab name it; in the console the panel names itself. */}
        {(!standalone || count !== undefined || !error) && <div className={styles.titleRow}>{!standalone && <h2 className={styles.title}>Worklist</h2>}{count !== undefined && <span className={styles.count}>{count} waiting</span>}</div>}
        <p className={styles.secondary}>Voicemails and missed calls for everyone in your centre. Oldest first.</p>
      </div>
      <div className={styles.tools}>
        {standalone && <label className={styles.filter}>Show<select className={`fx-select fx-btn-sm ${styles.pick}`} value={done ? "done" : "active"} disabled={!!busy} onChange={event => setDone(event.target.value === "done")}><option value="active">Open and claimed</option><option value="done">Done</option></select></label>}
        <Button size="sm" disabled={!!busy} onClick={refresh} leading={<Icon name="refresh-cw" />}>Refresh worklist</Button>
      </div>
    </header>
    <p className={styles.visuallyHidden} aria-live="polite">{filedText}</p>
    {anyCallable && !dial.ready && dial.reason && <p className={styles.callBackWhy}><PhoneOutgoing size={14} aria-hidden />{dial.reason}</p>}
    {/* A failed refresh over a list already shown keeps the list and says so in a band; with nothing to show, the failure is the body. */}
    {error && items && <Alert tone="danger" live="assertive" className={styles.alert}>{error}</Alert>}
    {error && !items && <LoadFailed bare={!standalone} message={error} onRetry={refused ? undefined : refresh} />}
    {!items && !error && <RowsSkeleton label="Loading worklist…" />}
    {items?.length === 0 && <EmptyState bare={!standalone} headingLevel={standalone ? 2 : 3} filtered={done} icon={standalone ? undefined : CheckCircle2}
      title={done ? "No completed items yet." : "All caught up. No voicemails or missed calls waiting."} />}
    <ol className={styles.list}>
      {rows.map(({ item, filed }) => {
        const mine = !!userId && item.claimedBy?.userId === userId;
        const KindIcon = item.kind === "voicemail" ? Voicemail : PhoneMissed, kindIcon = <KindIcon size={18} />;
        const owner = item.state === "done" ? "Done" : item.claimedBy ? `Claimed by ${item.claimedBy.name}${mine ? " (you)" : ""}` : "Unclaimed";
        if (filed) return <li key={`filed-${item.id}`} className={styles.item} data-filed aria-hidden>
          <span className={styles.mark} data-kind={item.kind}>{kindIcon}</span>
          <div className={styles.identity}><h3 className={styles.brand}>{item.numberLabel || "Unlabelled number"}</h3><p className={styles.caller}><span className={styles.number}>{callerName(item) || "Unknown caller"}</span></p></div>
          <div className={styles.side}><Chip tone="success" icon={<Icon name="circle-check" size={14} />} className={styles.filedChip}>Filed</Chip></div>
        </li>;
        // Review F5 (M9): each row's keys say whose call they act on, so a screen reader does not hear "Claim, Claim, Claim".
        const whose = <span className={styles.visuallyHidden}> {item.kind === "voicemail" ? "voicemail" : "missed call"} from {callerName(item) || "an unknown caller"}</span>;
        return <li key={item.id} className={styles.item} data-state={item.state} data-item={item.id}>
          <span className={styles.mark} data-kind={item.kind} aria-hidden>{kindIcon}</span>
          <div className={styles.identity}>
            <p className={styles.meta}><span>{item.kind === "voicemail" ? "Voicemail" : "Missed call"}</span><span>{reasons[item.reason]}</span><time dateTime={item.createdAt}>{whenLabel(item.createdAt)}</time>
              {item.calledBackInteractionId && item.state !== "done" && <span>Called back</span>}</p>
            <h3 className={styles.brand} title={item.clientLabel}>{item.numberLabel || "Unlabelled number"}</h3>
            {/* Who called: Fennec's name over its company where it knows the number (as the Calls list), then the number as
                people read it. The client is the centre's own, the line's owner, so it never sits where the caller's name goes. */}
            <p className={styles.caller}><FennecContact contact={item.contact} compact />
              <span className={styles.number}>{item.callerDisplay ?? item.callerNumber ?? "Unknown caller"}</span>
              {/* Plan 02 P2. Inside the console it opens in its own named tab, so the softphone keeps running. */}
              {item.callerNumber && <TextLink asChild><Link className={styles.history} href={callerHref(item.interactionId)} target={standalone ? undefined : "cape-caller"} aria-label={`Caller history for ${callerName(item)}`}><Icon name="history" size={14} />Caller history</Link></TextLink>}</p>
          </div>
          <div className={styles.side}>
            {item.state !== "done" && <span className={styles.age} title="Waiting for"><b>{ageLabel(item.createdAt, now)}</b><small>waiting</small></span>}
            {/* Unclaimed is gold — needs doing; whoever holds it is said in words on a quiet chip, never the accent (canon 6). */}
            <Chip tone={item.state === "open" && !item.claimedBy ? "warning" : "quiet"} className={styles.owner}>{owner}</Chip>
            {item.state === "open" && !item.claimedBy && <Button variant="primary" disabled={!!busy} onClick={() => void act(item, "claim")}>Claim{whose}</Button>}
            {item.state !== "done" && (item.state === "open" || mine) && (callable(item)
              ? <Button data-call disabled={!!busy || !!calling || !dial.ready} onClick={() => void callBack(item)}>
                <PhoneOutgoing size={15} aria-hidden />{calling === item.id ? "Calling…" : <>Call back{whose}</>}</Button>
              : <span className={styles.noCallBack}>{item.callerClass === "unrecognised" ? "Number not recognised" : "Number withheld"}, nothing to call back</span>)}
          </div>
          {item.voicemail && <div className={styles.audio}>{item.voicemail.importState === "imported"
            ? <RecordingPlayer key={item.voicemail.segmentId} segmentId={item.voicemail.segmentId} mono durationMs={item.voicemail.durationMs} from={callerName(item) || "an unknown caller"} />
            : <p className={styles.secondary}>{item.voicemail.importState === "failed" ? FAILED_VOICEMAIL
              // Retention reaches open voicemails too: gone is gone, never "not ready yet".
              : item.voicemail.importState === "deleted-by-retention" ? "This voicemail’s audio was deleted when its retention period ended."
              : item.voicemail.importState === "pending" ? "Voicemail importing. Audio is not ready yet." : `Voicemail ${item.voicemail.importState}. Audio is not ready yet.`}</p>}
            {/* Plan 05 A4: what the caller said, first two lines, once it is transcribed — the recording is still the record. */}
            {item.transcript?.length ? <p className={styles.vmTranscript} data-vm-transcript><span className={styles.vmTranscriptLabel}>Transcript</span>
              <span className={styles.vmTranscriptText}>{item.transcript.map((line, i) => <span key={i}>{line}</span>)}</span></p> : null}</div>}
          {item.state === "claimed" && mine && <form className={styles.complete} onSubmit={event => { event.preventDefault(); void markDone(item); }}>
            <label className={styles.note}>Completion note (optional)<textarea className="fx-textarea" rows={2} maxLength={500} value={notes[item.id] || ""} disabled={!!busy} onChange={event => setNotes(current => ({ ...current, [item.id]: event.target.value }))} /></label>
            <div className={styles.actions}>
              <span className={styles.counter}>{(notes[item.id] || "").length}/500 characters</span>
              <Button type="button" disabled={!!busy} onClick={() => void act(item, "release")}>Release{whose}</Button>
              <Button variant="primary" disabled={!!busy}>Mark done<span className={styles.visuallyHidden}>:{whose}</span></Button>
            </div>
          </form>}
        </li>;
      })}
    </ol>
  </section>;
}

/** Plan 03 P5: the Callbacks panel loads only when its tab is first chosen (its reader, below, runs from the start). */
const CallbacksPanel = lazy(() => import("./Callbacks"));
/** Plan 03 P6: the Preview card (one lead from a list at a time) — loaded, and read, only when its tab is chosen. */
const PreviewPanel = lazy(() => import("./Preview"));
type Tab = "worklist" | "callbacks" | "preview";
/** The tabs' fixed id, so each panel can name its tab (`tabIds`) while the panels stay this component's own. */
const TABS_ID = "work-tabs";

/**
 * Plan 03 P5: the work to call back, in two tabs — **Worklist** (voicemails and missed calls, everyone's) and
 * **Callbacks** (the calls this agent or her team booked at wrap-up, due first). The same tabs on the console and on
 * the Worklist page. Both readers run whichever tab is showing, and while the whole thing is `hidden` (during a call,
 * or off the console), so the counts — each tab's badge, the rail's Worklist count — stay fresh from one reader each.
 * The badges are aria-hidden: each panel says its count in words, and the tabs keep their names. Plan 03 P6 adds a
 * third, **Preview** (a lead from a list, before it is dialled), with no badge and no reader until it is chosen.
 */
export default function Worklist({ userId, hidden = false, standalone = false, onCount }: {
  userId: string; hidden?: boolean; standalone?: boolean; onCount?: (count: number | null) => void;
}) {
  const [tab, setTab] = useState<Tab>("worklist");
  const tabKey = `cape-work-tab:${userId}`;
  useEffect(() => {
    // CC-31: the bell's callback rows open `/worklist?tab=callbacks`; the link wins over the remembered tab.
    const asked = new URLSearchParams(location.search).get("tab");
    const saved = asked ?? safeSession.get(tabKey); if (saved === "callbacks" || saved === "preview") setTab(saved);
  }, [tabKey]);
  const callbacks = useCallbacks();
  const open = useWorklistCount();
  function choose(next: Tab) {
    setTab(next);
    safeSession.set(tabKey, next);
  }
  // The badges are aria-hidden: each panel says its count in words, and the tabs keep their names.
  const label = (name: string, count: number | null) => <>{name}{count ? <span className="fx-count" aria-hidden>{count > 99 ? "99+" : count}</span> : null}</>;
  const panel = (id: Tab) => ({ role: "tabpanel", id: `work-panel-${id}`, "aria-labelledby": tabIds(TABS_ID, id).tab });
  // Hidden (during a call, or off the console): no tabs and no panel drawn, both readers still running. The worklist
  // keeps its place in the tree either way, so showing it again never restarts its reader.
  return <div className={styles.work} data-standalone={standalone || undefined} hidden={hidden || undefined}>
    {standalone && !hidden && <HeadBand maxWidth={1180}>
      <PageHeader title="Worklist" description="The calls to return: voicemails and missed calls, the callbacks booked at wrap-up, and people from your lists." />
      <ScopeLine icon={<Icon name="headset" />} scope="Everyone in your centre">· oldest first, read again every few seconds</ScopeLine>
    </HeadBand>}
    <div className={standalone ? styles.body : undefined}>
    {!hidden && <Tabs id={TABS_ID} label="Calls to return" value={tab} onValueChange={value => choose(value as Tab)} flush={standalone} className={styles.tabs}
      items={[{ value: "worklist", label: label("Worklist", open) }, { value: "callbacks", label: label("Callbacks", callbacks.dueCount) }, { value: "preview", label: label("Preview", null) }]} />}
    <div {...panel("worklist")} hidden={hidden || tab !== "worklist" || undefined}>
      <WorklistPanel userId={userId} hidden={hidden || tab !== "worklist"} standalone={standalone} onCount={onCount} /></div>
    {!hidden && tab === "callbacks" && <div {...panel("callbacks")}>
      <Suspense fallback={<div className={`${styles.panel} ${standalone ? styles.standalone : ""}`}><RowsSkeleton label="Loading callbacks…" /></div>}><CallbacksPanel userId={userId} standalone={standalone} reader={callbacks} /></Suspense></div>}
    {!hidden && tab === "preview" && <div {...panel("preview")}>
      <Suspense fallback={<div className={styles.panel}><RowsSkeleton label="Loading lists…" rows={1} /></div>}><PreviewPanel userId={userId} standalone={standalone} /></Suspense></div>}
    </div>
  </div>;
}
