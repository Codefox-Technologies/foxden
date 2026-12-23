"use client";
import { PAGE_MAX } from "@/app/components/Page";
import { useEffect, useRef, useState } from "react";
import { formatDuration } from "@codefox/shared/format/index.ts";
import { Editor, errorMessage, Feedback, Field, request, toastFailure, useResource, ApiError } from "../admin/ui";
import { toast } from "@/packages/brand/react/Toaster";
import { EmptyState, LoadFailed } from "../components/States";
import { changedAgents, secondsIn } from "./rings";
import styles from "./Team.module.css";
import Waiting from "./Waiting";
import Alerts from "./Alerts";
import TeamCallbacks from "./TeamCallbacks";
import MonitorStrip from "./MonitorStrip";
import { useMonitor } from "./useMonitor";
import { Loading as Wait, Skeleton, SkeletonTiles } from "@/packages/brand/react/Skeleton";
import { HeadBand, ScopeLine, SectionHead } from "@/packages/brand/react/Frame";
import { Dot } from "@/packages/brand/react/Marks";
import { PageHeader } from "@/packages/brand/react/feedback";
import { Figure, FiguresBand } from "@/packages/brand/react/Figures";
import { Button, Chip, type ChipTone } from "@/packages/brand/react/controls";
import { Person } from "@/packages/brand/react/Avatar";
import { hueFor } from "@/packages/brand/react/person-hues";
import { Alert } from "@/packages/brand/react/Notice";
import { ConfirmDialog } from "@/packages/brand/react/Dialog";
import { Link } from "@/packages/brand/react/Link";
import { Icon, type IconName } from "@/packages/brand/react/icons";
import { boardWhy, KEY_NAMES, MODES, monitoredWords, type AgentSupervision, type Availability, type Mode } from "./supervise";
type Agent = { userId: string; name: string; state: "offline" | "available" | "away" | "ringing" | "on-call" | "wrap-up"; since: string; interactionId: string | null; pendingOffline?: { reason: string; byName: string } | null; lineLabel?: string | null;
  lineDown?: { reason: string | null; since: string } | null;
  away?: { since: string; misses: number } | null;
  recordingPaused?: { since: string; state: "pausing" | "paused" | "unverified" | "resuming" } | null;
  supervision?: AgentSupervision | null; parties?: number | null };
/** Absent from an older server, which has no keys. */
type Board = { agents: Agent[]; supervise?: Record<Mode, Availability>; leadBusy?: boolean };
/** "Paused" only once the provider read it back; an unproven pause is said apart. */
const pauseWords: Record<NonNullable<Agent["recordingPaused"]>["state"], string> = {
  pausing: "Pausing recording", paused: "Recording paused", unverified: "Recording pause unconfirmed", resuming: "Resuming recording" };
type Shown = Agent["state"] | "line-down";
const shownOf = (agent: Agent): Shown => agent.state === "offline" && agent.lineDown ? "line-down" : agent.state;
const stateNames: Record<Shown, string> = { offline: "Offline", available: "Available", away: "Away (missed calls)", ringing: "Ringing", "on-call": "On a call", "wrap-up": "After the call", "line-down": "Connection lost" };
function duration(seconds: number | null) {
  return seconds === null ? "Time unavailable" : formatDuration(seconds, { style: "clock" });
}
function lineOf(agent: Agent) {
  const line = agent.lineLabel ? <strong>{agent.lineLabel}</strong> : null;
  if (agent.state === "on-call") return line ? <>Talking to a caller on {line}</> : "Talking to a caller";
  if (agent.state === "ringing") return line ? <>A call is ringing for them on {line}</> : "A call is ringing for them";
  if (agent.state === "wrap-up") return "Writing notes and the outcome of their last call";
  if (agent.state === "available") return "Ready for the next call";
  if (agent.state === "away") return `Missed ${agent.away?.misses ?? 2} calls in a row; no calls ring for them until they’re set available`;
  if (agent.lineDown) return agent.lineDown.reason ? `Their phone connection dropped (${agent.lineDown.reason})` : "Their phone connection dropped";
  return "Not taking calls";
}
type Group = "busy" | "available" | "away" | "offline";
const groupOf: Record<Shown, Group> = { "on-call": "busy", ringing: "busy", "wrap-up": "busy", available: "available", away: "away", "line-down": "offline", offline: "offline" };
const chipOf: Record<Shown, { tone: ChipTone; icon: IconName }> = {
  "on-call": { tone: "success", icon: "phone-call" }, ringing: { tone: "info", icon: "bell" }, "wrap-up": { tone: "quiet", icon: "notebook-pen" },
  available: { tone: "neutral", icon: "headphones" }, away: { tone: "warning", icon: "coffee" }, "line-down": { tone: "danger", icon: "wifi-off" }, offline: { tone: "quiet", icon: "moon" } };

/** No live voice trace and no level heartbeat here: a privacy rule. With reduced motion keep it all still. */
export default function Team() {
  const resource = useResource<Board>("/api/lead/agents", 5000);
  const monitor = useMonitor();
  const [now, setNow] = useState(Date.now());
  const [selected, setSelected] = useState<string | null>(null);
  const [discarding, setDiscarding] = useState(false);
  const [only, setOnly] = useState<Group | null>(null);
  const [poll, setPoll] = useState(0);
  const [flash, setFlash] = useState<Set<string>>(new Set());
  const previous = useRef<Agent[] | null>(null);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!resource.data) return;
    setFlash(changedAgents(previous.current, resource.data.agents));
    previous.current = resource.data.agents;
    setPoll(n => n + 1);
  }, [resource.data]);
  const agents = resource.data?.agents ?? [];
  const count = (group: Group) => agents.filter(agent => groupOf[shownOf(agent)] === group).length;
  const of = (state: Shown) => agents.filter(agent => shownOf(agent) === state).length;
  const press = (group: Group) => setOnly(current => current === group ? null : group);
  const figures = resource.data && <FiguresBand label="The team now" data-team-figures>
    <Figure name="On a call" value={count("busy")} pressed={only === "busy"} onPress={() => press("busy")}
      detail={`${of("ringing")} ringing · ${of("wrap-up")} writing notes after a call`} />
    <Figure name="Available" value={count("available")} pressed={only === "available"} onPress={() => press("available")} detail="Ready for the next call" />
    <Figure name="Away" value={count("away")} tone={count("away") ? "attention" : "plain"} pressed={only === "away"} onPress={() => press("away")}
      detail={count("away") ? "Missed calls in a row: set them available on their card" : "Nobody missed calls in a row"} />
    <Figure name="Offline" value={count("offline")} tone={of("line-down") ? "urgent" : "plain"} pressed={only === "offline"} onPress={() => press("offline")}
      detail={of("line-down") ? `${of("line-down")} lost their phone connection` : "Not taking calls"} />
  </FiguresBand>;
  const head = <HeadBand maxWidth={PAGE_MAX}>
    <PageHeader title="Team" description="Who is on a call, who is free, and which callers are waiting to be answered." />
    <ScopeLine icon={<Icon name="headset" />} scope="Everyone in your centre"><span className={styles.live} data-poll={poll} data-stopped={!!resource.error || undefined}>
      <Dot tone={resource.error ? "urgent" : "success"}>{resource.error ? "Updates have stopped" : "Live, updated every few seconds"}</Dot></span></ScopeLine>
    {figures || (!resource.error && <div aria-hidden><SkeletonTiles count={4} /></div>)}
  </HeadBand>;
  const top = <><div className={styles.top}><Waiting agents={agents.map(a => ({ userId: a.userId, name: a.name, available: a.state === "available" }))} now={now} /><Alerts /></div>
    <TeamCallbacks /></>;
  const refused = resource.error instanceof ApiError ? resource.error.status : null;
  if (!resource.data) return <main className={`fx-page ${styles.team}`}>{head}<div className={styles.body}>{top}{resource.error
    ? <LoadFailed message={<>{errorMessage(resource.error)}{refused === 401 && <> <a href="/login">Sign in</a></>}</>} onRetry={refused === 401 || refused === 403 ? undefined : resource.refresh} />
    : <Wait label="Loading the team"><ul className={styles.board}>{[0, 1, 2].map(i => <li key={i} className={`fx-card ${styles.agent}`}>
      <Skeleton width={160} height={32} pill /><Skeleton width={96} height={28} style={{ marginTop: 14 }} /><Skeleton width="70%" height={13} style={{ marginTop: 10 }} />
    </li>)}</ul></Wait>}</div></main>;
  const shown = only ? agents.filter(agent => groupOf[shownOf(agent)] === only) : agents;
  return <main className={`fx-page ${styles.team}`}>{head}<div className={styles.body}>{top}<Feedback error={resource.error} />
    {!!resource.error && <Alert tone="warning" action={<Button size="sm" onClick={resource.refresh}>Retry</Button>}>Updates have stopped. These states may be out of date.</Alert>}
    <SectionHead title="People" count={shown.length} aside={only ? "Filtered by the figure above; press it again for everyone" : "Everyone in your centre"} />
    {!agents.length && <EmptyState title="Nobody on the team yet" hint="People appear here once a manager adds them in Settings → People." />}
    {agents.length > 0 && !shown.length && <EmptyState filtered title="Nobody in that state now" action={<Button size="sm" onClick={() => setOnly(null)}>Show everyone</Button>} />}
    <ul className={styles.board}>{shown.map(agent => {
      const seconds = secondsIn(agent.since, now), time = duration(seconds), state = shownOf(agent);
      return <li key={agent.userId} className={`fx-card ${styles.agent}`} data-state={state} data-flash={flash.has(agent.userId) ? (poll % 2 ? "a" : "b") : undefined}>
        <div className={styles.head}><h2 className={styles.name}><Person name={agent.name} hue={hueFor(agent.userId)} size="md" /></h2>
          <Chip className={styles.state} tone={chipOf[state].tone} icon={<Icon name={chipOf[state].icon} size={14} />} data-state={state}>{stateNames[state]}</Chip></div>
        <div className={styles.time}><time dateTime={agent.since} aria-label={`In this state for ${time}`}>{time}</time><span>in this state</span></div>
        <p className={styles.line}>{lineOf(agent)}</p>
        {agent.state === "on-call" && agent.recordingPaused && <Chip size="sm" tone={agent.recordingPaused.state === "paused" || agent.recordingPaused.state === "unverified" ? "danger" : "quiet"}
          icon={<Icon name="mic-off" size={12} />} className={styles.recPaused} data-recording-paused={agent.recordingPaused.state}>
          {pauseWords[agent.recordingPaused.state]} {duration(secondsIn(agent.recordingPaused.since, now))}</Chip>}
        {agent.state === "on-call" && agent.interactionId && resource.data?.supervise && <MonitorKeys agent={agent} supervise={resource.data.supervise}
          leadBusy={!!resource.data.leadBusy} listening={!!monitor.view && monitor.view.state !== "ended" && monitor.view.interactionId !== agent.interactionId}
          mine={monitor.view && monitor.view.state !== "ended" && monitor.view.interactionId === agent.interactionId ? monitor.view.mode : null}
          busy={monitor.starting} start={async mode => {
            const result = await monitor.start({ name: agent.name, interactionId: agent.interactionId! }, mode);
            if (!result.ok) toast(`${KEY_NAMES[mode]} didn’t start`, { tone: "danger", description: result.words });
            resource.refresh();
          }} />}
        {agent.pendingOffline && <Alert size="sm" title="Offline after this call">{agent.pendingOffline.byName}: {agent.pendingOffline.reason}</Alert>}
        {selected !== agent.userId && <div className={styles.actions}>
          {agent.interactionId ? <Link href={`/calls/${encodeURIComponent(agent.interactionId)}`} standalone>{agent.state === "wrap-up" ? "Open the last call" : "Open the call"}</Link> : <span />}
          {agent.state === "away" && <Button size="sm" disabled={!!resource.error || selected !== null} onClick={async () => {
            try { await request(`/api/lead/agents/${encodeURIComponent(agent.userId)}/back`, "POST", {}); toast(`${agent.name} is available again.`, { tone: "success" }); }
            catch (failure) { toastFailure(`${agent.name} wasn’t set available`, failure, error => error instanceof ApiError && error.code === "not_signed_in" ? `${agent.name} isn’t signed in any more, so there’s nothing to set back.` : errorMessage(error)); }
            resource.refresh();
          }}>Set available</Button>}
          <Button size="sm" disabled={!!offWhy(agent, state, !!resource.error, selected !== null)} title={offWhy(agent, state, !!resource.error, selected !== null) ?? undefined}
            onClick={() => setSelected(agent.userId)}>Take offline</Button>
        </div>}
        {selected === agent.userId && <div className={styles.editor}><Editor title={`Take ${agent.name} offline`} submitLabel="Take offline" savedLabel={null} description={agent.state === "on-call" || agent.state === "ringing" ? "They are on a call: they go offline once it and their notes after it are done, and their Phone page shows your reason until then." : "They go offline now and no calls ring for them."} initial={{ reason: "" }} save={async draft => {
          let result: { pending?: boolean };
          try { result = await request<{ pending?: boolean }>(`/api/lead/agents/${encodeURIComponent(agent.userId)}/force-offline`, "POST", { reason: draft.reason.trim() }); }
          catch (failure) { if (failure instanceof ApiError && failure.status === 409) resource.refresh(); throw failure; }
          toast(result.pending ? `${agent.name} will go offline once their call ends and its notes are saved.` : `${agent.name} is now offline.`, { tone: "success" }); resource.refresh(); setSelected(null); return { reason: "" };
        }} extraActions={<Button type="button" onClick={event => {
          if ((event.currentTarget.form?.querySelector("textarea")?.value ?? "").trim()) setDiscarding(true); else setSelected(null);
        }}>Cancel</Button>}>{(draft, set) => <>
          <Field name="reason" label="Reason" hint="Required. They see it on their Phone page.">{props => <textarea {...props} className="fx-textarea" required rows={2} value={draft.reason} onChange={e => { e.target.setCustomValidity(e.target.value.trim() ? "" : "Enter a reason."); set({ reason: e.target.value }); }} />}</Field>
        </>}</Editor>
          <ConfirmDialog open={discarding} title={`Stop taking ${agent.name} offline?`} message="The reason you typed will be discarded, and they stay as they are." confirmLabel="Discard reason"
            onConfirm={() => { setDiscarding(false); setSelected(null); }} onCancel={() => setDiscarding(false)} /></div>}
      </li>;
    })}</ul>
    <MonitorStrip monitor={monitor} now={now} />
  </div></main>;
}
/** Why Take offline can't be pressed now, in words (shown as the button's tooltip); null when it can. */
function offWhy(agent: Agent, state: Shown, stopped: boolean, editing: boolean): string | null {
  if (state === "offline") return `${agent.name} is already offline.`;
  if (agent.pendingOffline) return `${agent.name} already goes offline after this call.`;
  if (stopped) return "Updates have stopped. Wait for the board to come back.";
  if (editing) return "Finish taking the other person offline first.";
  return null;
}
function MonitorKeys({ agent, supervise, leadBusy, listening, mine, busy, start }: { agent: Agent; supervise: Record<Mode, Availability>; leadBusy: boolean;
  listening: boolean; mine: Mode | null; busy: boolean; start: (mode: Mode) => Promise<void> }) {
  const s = mine ? { id: "", byName: "", mine: true, mode: mine } : agent.supervision ?? null;
  if (s?.mine) return <Chip size="sm" tone="info" icon={<Icon name="headphones" size={12} />} className={styles.monitored} data-monitored="mine">{monitoredWords(s)}: the bar at the foot of the page has the controls.</Chip>;
  const taken = !!s && s.mode !== "listen";
  const why = Object.fromEntries(MODES.map(mode => [mode, boardWhy(mode, { supervise, leadBusy, listening, taken, parties: agent.parties ?? null,
    paused: !!agent.recordingPaused, agent: agent.name })])) as Record<Mode, string | null>;
  const reasons = [...new Set(MODES.map(mode => why[mode]).filter((w): w is string => !!w))];
  const id = (reason: string) => `monitor-why-${agent.userId}-${reasons.indexOf(reason)}`;
  return <div className={styles.monitor}>
    {s && <Chip size="sm" tone="info" icon={<Icon name="headphones" size={12} />} className={styles.monitored} data-monitored={s.mode}>{monitoredWords(s)}</Chip>}
    <div className={styles.monitorKeys} role="group" aria-label={`Listen in to ${agent.name}’s call`}>
      {MODES.map(mode => <Button key={mode} type="button" size="sm" data-mode={mode} disabled={busy || !!why[mode]}
        aria-describedby={why[mode] ? id(why[mode]!) : undefined} onClick={() => void start(mode)}>{KEY_NAMES[mode]}</Button>)}
    </div>
    {reasons.length > 0 && <p className={styles.monitorWhy} data-monitor-why>{reasons.map(reason => <span key={reason} id={id(reason)}>{reason}</span>)}</p>}
  </div>;
}
