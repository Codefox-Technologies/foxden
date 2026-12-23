"use client";

import NextLink from "next/link";
import { clockTime, dayLabel } from "@codefox/shared/format/index.ts";
import { useMemo, useRef, useState } from "react";
import { Person } from "@/packages/brand/react/Avatar";
import { CardBody, CardHeader } from "@/packages/brand/react/Card";
import { Card } from "@/packages/brand/react/controls";
import { FactsStrip } from "@/packages/brand/react/FactsStrip";
import { Facts, SyncState, type FactItem, type KeyFactItem } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { DetailLayout } from "@/packages/brand/react/Layouts";
import { Alert } from "@/packages/brand/react/Notice";
import { Skeleton } from "@/packages/brand/react/Skeleton";
import { Timeline, TimelineEvent } from "@/packages/brand/react/Timeline";
import { callerNameFrom } from "@/lib/fennec/contact-view";
import { Page } from "../components/Page";
import { EmptyState, LoadFailed, NotFoundState } from "../components/States";
import FennecContact from "../components/FennecContact";
import { CallButton } from "../components/CallButton";
import { useContactHref } from "../contacts/own-contacts";
import { ContactName } from "../contacts/ContactName";
import { type CallDetail, durationLabel } from "./types";
import { callerHref, callerWord } from "./caller-links";
import { useCalls } from "./useCalls";
import RecordingDeck, { type DeckControls } from "./RecordingDeck";
import { agentsInOrder, agentsLabel, eventOffsets, recordingMarks } from "./recording-marks";
import { AiChip, ResultChip } from "./chips";
import { callResult } from "./results";
import { callStory } from "./story";
import { clock } from "./waveform";
import AdmissionLog from "./AdmissionLog";
import Transcript from "./Transcript";
import ReleaseFromReview from "./ReleaseFromReview";
import { coachingWords } from "./supervision-rows";
import { CallSkeleton } from "./Skeletons";
import styles from "./Calls.module.css";

function skippedWords(skipped: CallDetail["recordingSkipped"] | null): string {
  switch (skipped?.reason) {
    case "policy": return "Not recorded: recording is switched off. A manager can switch it on in Settings → Recording and AI.";
    case "number": return "Not recorded: recording is switched off for the number this call used. A manager can switch it on in Settings → Numbers.";
    case "profile_unproven": return `Not recorded: ${skipped.inbound ? "incoming" : "outgoing"} calls on this line aren’t recorded yet. It starts once the line has been tested on enough real calls.`;
    case "notice_not_given": return "Not recorded: the caller was already on the line when recording was switched on, so they were never told the call would be recorded.";
    default: return "This call wasn’t recorded.";
  }
}
function recordingWords(state: string): string {
  if (state === "failed") return "This recording couldn’t be saved, so it can’t be played.";
  if (state === "deleted-by-retention") return "This recording was deleted when the time recordings are kept ran out. A manager sets that time in Settings → Recording and AI.";
  return "The recording is still being saved. It will be here in a minute or two: refresh the page to check.";
}

const offsetLabel = (ms: number) => (ms < 0 ? `-${clock(Math.ceil(-ms / 1000) * 1000)}` : clock(ms));
const longDay = (d: Date) => `${dayLabel(d)}, ${clockTime(d)}`;
const back = { href: "/calls", label: "Calls" };
function heldMs(timeline: CallDetail["timeline"], closedAt: string | null): number {
  let total = 0, from: number | null = null;
  for (const e of timeline) {
    if (e.type === "hold.started" && from === null) from = Date.parse(e.at);
    else if (e.type === "hold.ended" && from !== null) { total += Date.parse(e.at) - from; from = null; }
  }
  return from !== null && closedAt ? total + Date.parse(closedAt) - from : total;
}

export default function CallView({ id }: { id: string }) {
  const { data, error, status, retry } = useCalls<CallDetail>(`/api/calls/${encodeURIComponent(id)}`, d => d.call.state === "live" ? 10_000 : null);
  const call = data?.call;
  // Where the recording's playhead is (null until it is loaded), so the story's now rule follows it.
  const [positionMs, setPositionMs] = useState<number | null>(null);
  const deck = useRef<DeckControls | null>(null);
  const anchorAt = data?.recordingCapturingAt ?? null;
  const offsets = useMemo(() => (data ? eventOffsets(data.timeline, anchorAt) : []), [data, anchorAt]);
  const story = useMemo(() => (data ? callStory(data.timeline, data.call) : []), [data]);
  // The audio route plays a recording held for review to admins only.
  const recording = ["imported", "quarantined", "attribution_suspect"].includes(call?.recording?.importState ?? "") ? call!.recording : null;
  const recordingMs = recording?.durationMs ?? call?.durationMs ?? null;
  const transcriptHolds = useMemo(() => (data && recordingMs ? recordingMarks(data.timeline, anchorAt, recordingMs)?.holds ?? [] : []), [data, anchorAt, recordingMs]);
  const transcriptPauses = useMemo(() => (data?.pauses ?? []).flatMap(p => p.position === "found" && p.fileFromMs !== null ? [{ fromMs: p.fileFromMs, toMs: p.fileToMs }] : []), [data]);

  if (error) return <Page composition="record" back={back} title="Call">
    {status === 404 ? <NotFoundState title="That call isn’t here" message="It may have been removed, the link may be mistyped, or it is a call you can’t see." back={{ href: "/calls", label: "Back to calls" }} />
      : <LoadFailed title="This call didn’t load" message={error} onRetry={status === 401 || status === 403 ? undefined : retry} />}
  </Page>;
  if (!data || !call) return <Page composition="record" back={back} title={<Skeleton width={220} height={28} />}
    description={<Skeleton width={320} height={15} style={{ maxWidth: "100%", display: "inline-block", verticalAlign: "middle" }} />}
    band={<Skeleton height={64} />}><CallSkeleton /></Page>;

  const anchored = !!(recording && anchorAt);
  const agents = agentsInOrder(data.timeline);
  const out = call.direction === "outbound", live = call.state === "live", result = callResult(call);
  const saved = call.savedContact ?? null;
  const savedHref = useContactHref()(saved?.id ?? "");
  const who = callerNameFrom(call.contact, saved) ?? call.callerNumber ?? callerWord(call.callerClass ?? null);
  const started = Date.parse(call.startedAt);
  const answered = data.timeline.find(e => e.type === "offer.accepted" || e.type === "outbound.answered");
  const answeredMs = answered ? Date.parse(answered.at) - started : null;
  const waited = data.waitedMs ?? answeredMs ?? (result === "missed" ? call.durationMs : null);
  const held = heldMs(data.timeline, call.closedAt);
  const talked = answered && call.closedAt ? Math.max(0, Date.parse(call.closedAt) - Date.parse(answered.at) - held) : null;
  const figures: KeyFactItem[] = [
    { key: "length", label: "Length", value: live ? <SyncState tone="live" /> : durationLabel(call.durationMs), figure: true },
    ...(waited !== null ? [{ key: "waited", label: out ? "Rang for" : "Waited", value: durationLabel(waited), figure: true }] : []),
    ...(talked !== null ? [{ key: "talked", label: "Talked", value: durationLabel(talked), figure: true }] : []),
    ...(held ? [{ key: "held", label: "On hold", value: durationLabel(held), figure: true }] : []),
  ];

  const details: FactItem[] = [
    ...(saved ? [{ key: "contact", label: "Contact", value: <ContactName number={call.callerNumber!} lookup={{ [call.callerNumber!]: saved }} clientId={call.clientId} /> }] : []),
    { key: "with", label: out ? "Called" : "Called from", value: call.callerNumber ? <span className={styles.mono}>{call.callerNumber}</span> : who },
    { key: "line", label: out ? "Calling from" : "Called", value: call.lineNumber ? (call.numberLabel ? `${call.numberLabel} · ${call.lineNumber}` : call.lineNumber) : call.numberLabel || "Not known" },
    { key: "agent", label: out ? "Made by" : "Taken by", value: agents.length > 1 ? agentsLabel(agents) : (agents[0] ?? call.agentName) ? <Person name={agents[0] ?? call.agentName!} size="xs" /> : "Nobody" },
    { key: "client", label: "Client", value: call.clientLabel },
    ...(data.queueLabel ? [{ key: "queue", label: "Queue", value: data.queueLabel }] : []),
    ...(call.callBack ? [{ key: "return", label: "Returning", value: call.callBack.kind === "callback" ? "A booked callback" : call.callBack.kind === "voicemail" ? "A voicemail" : "A missed call" }] : []),
    ...(call.contact ? [{ key: "fennec", label: "In Customers", value: <FennecContact contact={call.contact} /> }] : []),
    ...(!saved && !call.contact?.people.length && call.callerNumber ? [{ key: "save", label: "Contact", value: <ContactName number={call.callerNumber} lookup={{ [call.callerNumber]: null }} clientId={call.clientId} onSaved={retry} /> }] : []),
    ...(call.ai ? [{ key: "ai", label: "Transcript", value: <AiChip ai={call.ai} /> }] : []),
  ];

  const after = !live && <Card role="region" aria-label="After the call">
    <CardHeader title="After the call" subtitle="Notes and outcome" ruled />
    <CardBody>{call.outcome || call.note ? <Facts items={[
      { key: "outcome", label: "Outcome", value: <ResultChip call={call} /> },
      ...(call.note ? [{ key: "note", label: "Note", value: <p className={styles.note}>{call.note}</p> }] : []),
    ]} /> : <EmptyState bare title="No notes for this call" hint={result === "missed" || result === "unanswered" ? "Nobody talked on this call, so there was nothing to note."
      : "Notes and the outcome appear here once they are saved after the call."} />}</CardBody>
  </Card>;

  const storyCard = <Card role="region" aria-label="What happened">
    <CardHeader title="What happened" ruled subtitle={anchored ? "Press a time to play the recording from there" : undefined} />
    <CardBody>
      {story.length ? <Timeline timeZone={Intl.DateTimeFormat().resolvedOptions().timeZone} timeFormat="time"
        now={anchored && positionMs !== null ? { at: Date.parse(anchorAt!) + positionMs, label: offsetLabel(positionMs), detail: "on the recording" } : undefined}>
        {story.map(row => {
          const at = anchored ? offsets[row.index] : null;
          const seekable = at !== null && positionMs !== null && at >= 0 && at <= (recording?.durationMs ?? Infinity);
          return <TimelineEvent key={`${row.at}-${row.index}`} at={row.at} tone={row.tone}
            offset={at !== null && at >= 0 ? offsetLabel(at) : undefined} onOffsetPress={seekable ? () => deck.current?.playFrom(at) : undefined} offsetLabel={seekable ? `Play from ${offsetLabel(at)}` : undefined}
            title={<strong>{row.title}</strong>}>{row.detail ?? undefined}</TimelineEvent>;
        })}
      </Timeline> : <EmptyState bare hint="Nothing has happened on this call yet." />}
    </CardBody>
  </Card>;

  return <Page composition="record" className={styles.page} back={back}
    title={saved && savedHref ? <NextLink className={styles.titleLink} href={savedHref}>{who}</NextLink> : who}
    state={live ? <SyncState tone="live" /> : <ResultChip call={call} />}
    description={<span className={styles.direction}><Icon name={out ? "phone-outgoing" : "phone-incoming"} size={14} />{`${out ? "Outgoing" : "Incoming"} call · ${longDay(new Date(started))}`}</span>}
    actions={<>
      {call.callerNumber && <NextLink className="fx-btn fx-btn-sm" href={callerHref(call.interactionId)}><Icon name="history" />All calls with this number</NextLink>}
      <CallButton number={call.callerNumber} name={who} clientId={call.clientId} purpose={out ? "service" : "reply"} label="Call back" variant="primary" size="default" />
    </>}
    band={<section aria-label="Call times"><FactsStrip items={figures} /></section>}>
    <DetailLayout asideTitle="Details" asideTitleHidden aside={<>
      <Card role="region" aria-label="Details"><CardHeader title="Details" ruled /><CardBody><Facts items={details} /></CardBody></Card>
      {storyCard}
    </>} main={<div className={styles.stack}>
      {recording ? <RecordingDeck key={recording.segmentId} segmentId={recording.segmentId} durationMs={recording.durationMs} channels={recording.channels ?? 2}
          timeline={data.timeline} anchorAt={anchorAt} onPosition={setPositionMs} controls={deck}
          pauses={data.pauses ?? []} heldForReview={recording.importState === "quarantined"} />
        : <Card role="region" aria-label="Recording"><CardHeader title="Recording" /><CardBody><p className={styles.muted}>
          {live ? "The recording will be here once the call ends." : !call.recording ? skippedWords(data.recordingSkipped ?? null) : recordingWords(call.recording.importState)}</p></CardBody></Card>}
      {recording?.importState === "attribution_suspect" && <Alert size="sm">One side of this recording is silent, so the caller’s voice can’t be told from the agent’s. You can still play it, but it has no transcript.</Alert>}
      {recording?.importState === "quarantined" && (data as CallDetail & { canReleaseRecording?: boolean }).canReleaseRecording
        && <ReleaseFromReview key={recording.segmentId} segmentId={recording.segmentId} onReleased={retry} />}
      {recording && call.ai && ["ready", "analysing", "failed"].includes(call.ai.state) && <Transcript key={recording.segmentId} interactionId={call.interactionId}
        positionMs={positionMs} onSeek={ms => deck.current?.playFrom(ms)} holds={transcriptHolds} pauses={transcriptPauses} />}
      {call.recording && coachingWords(data.coachingInRecording ?? null) && <Alert size="sm" data-coaching-in-recording={data.coachingInRecording}>{coachingWords(data.coachingInRecording ?? null)}</Alert>}
      {after}
      {data.admissions && <AdmissionLog entries={data.admissions} placed={call.outcome !== "not-dialled"} />}
    </div>} />
  </Page>;
}
