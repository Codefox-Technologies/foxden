"use client";

import NextLink from "next/link";
import { useMemo, useRef, useState } from "react";
import { Person } from "@/packages/brand/react/Avatar";
import { CardBody, CardHeader } from "@/packages/brand/react/Card";
import { Button, Card, Chip } from "@/packages/brand/react/controls";
import { FactsStrip } from "@/packages/brand/react/FactsStrip";
import { PageHeader } from "@/packages/brand/react/feedback";
import { HeadBand, SyncState, type KeyFactItem } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { DetailLayout } from "@/packages/brand/react/Layouts";
import { Link } from "@/packages/brand/react/Link";
import { Dot } from "@/packages/brand/react/Marks";
import { Alert } from "@/packages/brand/react/Notice";
import { Skeleton } from "@/packages/brand/react/Skeleton";
import { Timeline, TimelineEvent } from "@/packages/brand/react/Timeline";
import { EmptyState, LoadFailed, NotFoundState } from "../components/States";
import { type CallDetail, durationLabel, outcomeLabel, stateLabel, type TimelineEvent as CallEvent, timelineLabel } from "./types";
import { callerHref, callerWord } from "./caller-links";
import { useCalls } from "./useCalls";
import RecordingDeck, { type DeckControls } from "./RecordingDeck";
import { agentsInOrder, agentsLabel, eventOffsets, isWarmHandOver, recordingMarks } from "./recording-marks";
import { AiChip } from "./chips";
import { clock } from "./waveform";
import AdmissionLog from "./AdmissionLog";
import Transcript from "./Transcript";
import ReleaseFromReview from "./ReleaseFromReview";
import { coachingWords, supervisionRow } from "./supervision-rows";
import FennecContact from "../components/FennecContact";
import { CallSkeleton } from "./Skeletons";
import { blockedCountryOf, countryName } from "@/lib/outbound/rule-words";
import styles from "./Calls.module.css";

const legNames = { customer: "Customer", agent: "Agent", external: "External party" } as const;
/** Plain names for the engine events the timeline shows; hold and transfer
 * entries keep `timelineLabel`'s wording, anything else shows as sent. */
const eventNames: Record<string, string> = {
  "inbound.plan_committed": "Call routed", "member.joined": "Joined the call", "member.left": "Left the call",
  "offer.accepted": "Offer accepted", "call.ended_by_agent": "Agent hung up", "wrapup.recorded": "Wrap-up recorded",
  "recording.capturing": "Recording started", "recording.completed": "Recording finished", "recording.imported": "Recording imported",
  "recording.import_failed": "Recording import failed", "recording.deleted": "Recording deleted", "interaction.closed": "Call ended", "leg.ended": "Leg ended",
  "session.started": "Conference started", "session.ended": "Conference ended", "member.held": "Hold confirmed", "member.unheld": "Resume confirmed",
  // 0018: the external leg of an anchored transfer.
  "transfer.alerting": "Transfer · external number ringing", "transfer.external_ended": "Transfer · external party left",
  "transfer.external_capped": "Transfer · time limit reached", "interaction.rescued": "Caller back in the queue",
  // Plan 03 P2: a call we placed — dialled, ringing, answered, ended (and why), or never placed; a call back; do not call.
  "outbound.dial_committed": "Dialled", "outbound.ringing": "Ringing", "outbound.answered": "Answered", "outbound.ended": "Ended",
  "outbound.not_placed": "Not placed", "outbound.answered_without_agent": "Answered with no agent on the line",
  "worklist.called_back": "Called back", "suppression.added": "Added to the do-not-call list",
};
/** An outbound call's purpose, as the dial recorded it. */
const purposes: Record<string, string> = { reply: "Returning their call", service: "Service call", sales: "Sales call", "consent-request": "Consent request" };
/** Why a call was not placed (`outbound.not_placed`), in words. */
const notPlaced: Record<string, string> = { "agent-not-joined": "the agent’s line didn’t connect in time", "agent-left": "the agent’s line dropped",
  "agent-hung-up": "the agent hung up first", "room-ended": "the agent’s line dropped", "outbound-off": "outbound calls are switched off" };

const holdCauses: Record<string, string> = { agent: "Agent's hold", transfer: "Transfer hold" };
/** Reliability B: `failed` is final (a refused import has already been tried three times; an absent one never existed), so "refresh" would be a false promise. */
const FAILED_RECORDING = "Cape could not import this recording, so it can't be played here.";
/** The line under an event: who it was about (an agent's name, a transfer's target) and what the server said, without saying it twice. */
function eventDetail(e: CallEvent): string | null {
  // Plan 03 P2: an outbound call's facts, in words — the result and SIP cause of its end, its purpose, why it was not placed.
  if (e.type === "outbound.ended" && e.detail) {
    const [result, ...rest] = e.detail.split(" · ");
    return [result === "answered" ? "Answered" : outcomeLabel(result), ...rest.filter(bit => bit.startsWith("SIP "))].join(" · ");
  }
  if (e.type === "outbound.dial_committed") return e.detail ? purposes[e.detail] ?? null : null;
  if (e.type === "outbound.not_placed") {
    const blocked = blockedCountryOf(e.detail);
    if (blocked !== undefined) return `the phone provider blocks calls to ${blocked ? countryName(blocked) : "that country"} from this account`;
    return e.detail ? notPlaced[e.detail] ?? (e.detail.includes("suppressed") ? "on the do-not-call list" : "the call couldn’t be placed") : null;
  }
  if (e.type === "suppression.added" || e.type === "worklist.called_back") return e.who ?? null;
  if (e.type.startsWith("hold.") && e.cause && holdCauses[e.cause]) return e.detail?.includes("call-ended") ? `${holdCauses[e.cause]} · ended with the call` : holdCauses[e.cause];
  if (!e.who || e.detail?.startsWith(e.who)) return e.type === "transfer.initiated" && e.detail && e.who ? `To ${e.detail}` : e.detail;
  const who = e.type === "transfer.initiated" || isWarmHandOver(e) ? `To ${e.who}` : e.who;
  return e.detail ? `${who} · ${e.detail}` : who;
}

/** Why a call has no recording, as the engine decided it (`recording.not_planned`); the bare line when it never decided. */
function skippedWords(skipped: CallDetail["recordingSkipped"] | null): string {
  if (!skipped) return "No recording for this call.";
  switch (skipped.reason) {
    case "policy": return "Not recorded: recording was switched off (Settings → Recording).";
    case "number": return "Not recorded: this number’s own recording switch was off (Settings → Numbers).";
    case "profile_unproven": return `Not recorded: recording ${skipped.inbound ? "inbound" : "outbound"} calls on this phone line isn’t proven on enough real calls yet.`;
    case "notice_not_given": return "Not recorded: the caller joined before recording (or its notice) was switched on, so they weren’t told it would be.";
    default: return "No recording for this call.";
  }
}

/** "-0:07" before the recording started (whole seconds, rounded away from zero), "1:23" after. */
const offsetLabel = (ms: number) => (ms < 0 ? `-${clock(Math.ceil(-ms / 1000) * 1000)}` : clock(ms));

/** The call's state beside its name: live while it is, else its outcome — resolved said as done, the rest quiet. */
function StateChip({ call }: { call: CallDetail["call"] }) {
  if (call.state === "live") return <SyncState tone="live" />;
  if (!call.outcome) return null;
  return call.outcome === "resolved" ? <Chip tone="success" icon={<Icon name="check-circle" size={14} />}>{outcomeLabel(call.outcome, call.outcomeLabel)}</Chip>
    : <Chip tone="quiet">{outcomeLabel(call.outcome, call.outcomeLabel)}</Chip>;
}

export default function CallView({ id }: { id: string }) {
  // Review F5 (M7): a call opened while live reads itself again until it ends.
  const { data, error, status, retry } = useCalls<CallDetail>(`/api/calls/${encodeURIComponent(id)}`, d => d.call.state === "live" ? 10_000 : null);
  const call = data?.call;
  const started = call ? new Date(call.startedAt) : null;
  // Where the recording's playhead is (null until it is loaded), so the timeline's now rule follows it.
  const [positionMs, setPositionMs] = useState<number | null>(null);
  const deck = useRef<DeckControls | null>(null);
  const anchorAt = data?.recordingCapturingAt ?? null;
  const offsets = useMemo(() => (data ? eventOffsets(data.timeline, anchorAt) : []), [data, anchorAt]);
  const agents = data ? agentsInOrder(data.timeline) : [];
  // Stage 5d: a recording held for review (a paused stretch the import couldn't place) is still shown — the audio route plays it to admins only.
  // `attribution_suspect` (one channel silent) is playable too — the audio route serves it (`hearableSql`); it read
  // "Recording attribution suspect. Refresh to check again." for ever, though nothing would change.
  const recording = ["imported", "quarantined", "attribution_suspect"].includes(call?.recording?.importState ?? "") ? call!.recording : null;
  // Plan 05 A4: the transcript's holds and paused stretches, on the recording's own clock.
  const recordingMs = recording?.durationMs ?? call?.durationMs ?? null;
  const transcriptHolds = useMemo(() => (data && recordingMs ? recordingMarks(data.timeline, anchorAt, recordingMs)?.holds ?? [] : []), [data, anchorAt, recordingMs]);
  const transcriptPauses = useMemo(() => (data?.pauses ?? []).flatMap(p => p.position === "found" && p.fileFromMs !== null ? [{ fromMs: p.fileFromMs, toMs: p.fileToMs }] : []), [data]);
  const anchored = !!(recording && anchorAt);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  const facts: KeyFactItem[] = call ? [
    { key: "status", label: "Status", value: call.state === "live" ? <Dot tone="success">Live</Dot> : "Ended" },
    { key: "duration", label: "Duration", value: durationLabel(call.durationMs), mono: true },
    { key: "agent", label: agents.length > 1 ? "Agents" : "Agent", value: agents.length > 1 ? agentsLabel(agents) : (agents[0] ?? call.agentName) ? <Person name={agents[0] ?? call.agentName!} size="xs" /> : "Unassigned" },
    { key: "client", label: "Client", value: call.clientLabel },
    // Plan 03 P2: which way it went, and the line it came in on or went out from.
    { key: "direction", label: "Direction", value: call.direction === "outbound" ? (call.callBack ? (call.callBack.kind === "callback" ? "Outbound · a scheduled callback" : `Outbound · returning a ${call.callBack.kind === "voicemail" ? "voicemail" : "missed call"}`)
      : call.purpose === "sales" ? "Outbound · sales" : "Outbound") : "Inbound" },
    ...(call.lineNumber ? [{ key: "line", label: "Line", value: call.lineNumber, mono: true }] : []),
    call.callerNumber
      ? { key: "caller", label: call.direction === "outbound" ? "Number called" : "Caller", value: call.callerNumber, mono: true,
        sub: <Link asChild><NextLink href={callerHref(call.interactionId)}><Icon name="history" size={14} />Caller history</NextLink></Link> }
      : { key: "caller", label: call.direction === "outbound" ? "Number called" : "Caller", value: callerWord(call.callerClass ?? null) },
    // Stage 9 (plan 06 P3): who Fennec has on the number.
    ...(call.contact ? [{ key: "fennec", label: "In Fennec", value: <FennecContact contact={call.contact} /> }] : []),
    // Plan 05 A1: where the recording stands with AI, once the call has one.
    ...(call.ai ? [{ key: "ai", label: "AI", value: <AiChip ai={call.ai} /> }] : []),
  ] : [];

  const timeline = data && <Card role="region" aria-label="Call timeline">
    <CardHeader title="Timeline" ruled subtitle={`${data.timeline.length} ${data.timeline.length === 1 ? "event" : "events"}${anchored ? " · from the start of the recording, and the time of day" : ""}`} />
    <CardBody>
      {data.timeline.length ? <Timeline timeZone={zone}
        now={anchored && positionMs !== null ? { at: Date.parse(anchorAt!) + positionMs, label: offsetLabel(positionMs), detail: "on the recording" } : undefined}>
        {data.timeline.map((event, index) => {
          const at = anchored ? offsets[index] : null;
          const supervised = supervisionRow(event);
          const seekable = at !== null && positionMs !== null && at >= 0 && at <= (recording?.durationMs ?? Infinity);
          const chip = supervised ? "Lead" : event.legRole ? legNames[event.legRole] : null;
          return <TimelineEvent key={`${event.at}-${index}`} at={event.at} data-supervision-row={supervised ? event.type : undefined}
            offset={at !== null ? offsetLabel(at) : undefined} onOffsetPress={seekable ? () => deck.current?.playFrom(at) : undefined} offsetLabel={seekable ? `Play from ${offsetLabel(at)}` : undefined}
            title={<><strong>{supervised ? supervised.title : eventNames[event.type] ?? timelineLabel(event.type)}</strong>{chip && <> <Chip size="sm" tone="quiet">{chip}</Chip></>}</>}>
            {(supervised ? supervised.detail : eventDetail(event)) || undefined}
          </TimelineEvent>;
        })}
      </Timeline> : <EmptyState bare hint="No timeline events yet." />}
    </CardBody>
  </Card>;

  return <main className={styles.page}>
    <HeadBand composition="record" maxWidth="1180px">
      <PageHeader back={{ href: "/calls", label: "All calls" }}
        title={call ? call.numberLabel || "Unlabelled number" : "Call details"} state={call ? <StateChip call={call} /> : undefined}
        description={call && started ? `${started.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric" })} · ${started.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })} · ${call.clientLabel}`
          : !error ? <Skeleton width={320} height={15} style={{ maxWidth: "100%", display: "inline-block", verticalAlign: "middle" }} /> : undefined}
        actions={<Button size="sm" onClick={retry}><Icon name="refresh-cw" />Refresh call</Button>} />
      {call && <section aria-label="Call summary"><FactsStrip items={facts} /></section>}
    </HeadBand>
    <div className="cape-page">
      {/* Not there (404): the way back. Not theirs (403) or signed out (401): said, without Try again. */}
      {error ? (status === 404 ? <NotFoundState title="That call isn’t here" message="This call was not found. It may have been removed, or the link is mistyped." back={{ href: "/calls", label: "All calls" }} />
          : <LoadFailed message={error} onRetry={status === 401 || status === 403 ? undefined : retry} />)
        : !data || !call ? <CallSkeleton />
        : <DetailLayout asideTitle="Call events" asideTitleHidden aside={timeline} main={<div className={styles.stack}>
          {recording ? <RecordingDeck key={recording.segmentId} segmentId={recording.segmentId} durationMs={recording.durationMs} channels={recording.channels ?? 2}
              timeline={data.timeline} anchorAt={anchorAt} onPosition={setPositionMs} controls={deck}
              pauses={data.pauses ?? []} heldForReview={recording.importState === "quarantined"} />
            : <Card role="region" aria-label="Recording"><CardHeader title="Recording" /><CardBody><p className={styles.muted}>{!call.recording ? skippedWords(data.recordingSkipped ?? null) : call.recording.importState === "failed" ? FAILED_RECORDING
              : call.recording.importState === "deleted-by-retention" ? "This recording was deleted when its retention period ended (Settings → Recording sets how long recordings are kept)."
              : `Recording ${stateLabel(call.recording.importState)}. Refresh to check again.`}</p></CardBody></Card>}
          {recording?.importState === "attribution_suspect" && <Alert size="sm">One side of this recording was silent, so Cape can’t confirm which channel is the caller and which the agent. It isn’t sent to AI.</Alert>}
          {/* Stage 5d review I5: an admin releases a recording held for review (the server says when this viewer may). */}
          {recording?.importState === "quarantined" && (data as CallDetail & { canReleaseRecording?: boolean }).canReleaseRecording
            && <ReleaseFromReview key={recording.segmentId} segmentId={recording.segmentId} onReleased={retry} />}
          {/* Plan 05 A4: the AI summary and the transcript, synced to the player above. */}
          {recording && call.ai && ["ready", "analysing", "failed"].includes(call.ai.state) && <Transcript key={recording.segmentId} interactionId={call.interactionId}
            positionMs={positionMs} onSeek={ms => deck.current?.playFrom(ms)} holds={transcriptHolds} pauses={transcriptPauses} />}
          {/* Stage 5e (SV-3; review M3): whether a lead's whisper can be in the recording, as its profile's evidence says — unknown said as unknown. Only of a call that had one. */}
          {call.recording && coachingWords(data.coachingInRecording ?? null) && <Alert size="sm" data-coaching-in-recording={data.coachingInRecording}>{coachingWords(data.coachingInRecording ?? null)}</Alert>}
          {/* Plan 03 P3: every lawful-call check of an outbound call — leads and admins only (the API sends it to them alone). */}
          {data.admissions && <AdmissionLog entries={data.admissions} />}
        </div>} />}
    </div>
  </main>;
}
