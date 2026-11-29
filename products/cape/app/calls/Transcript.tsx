"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { CallTranscript } from "@/lib/ai/draft-types";
import { CardBody, CardHeader } from "@/packages/brand/react/Card";
import { Card, Chip, IconButton } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { Input } from "@/packages/brand/react/inputs";
import { MachineLine } from "@/packages/brand/react/MachineLine";
import { Insight } from "@/packages/brand/react/Notice";
import { Transcript as Lines, TranscriptNote, Utterance } from "@/packages/brand/react/Transcript";
import { activeIndex, findLines, type Line, mergeLanes, parts, rowsOf } from "./transcript-sync";
import { clock } from "./waveform";
import styles from "./Calls.module.css";

const LANES = { customer: "Customer", agent: "Agent" } as const;
/** Whose a line is: an agent-lane line said while a lead could be heard may be either of them (5e review M7). */
const who = (line: Line) => line.sharedWith !== undefined ? `Agent or lead (${line.sharedWith})` : LANES[line.lane];
/** The two voices keep one hue each, so a speaker reads apart without a column of their own. */
const HUES = { customer: "rose", agent: "bronze" } as const;
const FLAGS: Record<string, string> = { complaint: "Complaint", callback_requested: "Asked for a call back", escalation_requested: "Asked for someone else",
  vulnerable_customer: "Customer may be vulnerable" };
/** Keep the playhead's line in view, unless the reader scrolled the transcript themselves in the last few seconds. */
const HANDS_OFF_MS = 4000;

/**
 * A call's transcript under the recording (plan 05 A4), on the library's Transcript: each line with its speaker and its
 * timecode, the line under the playhead marked current and kept in view (inside the transcript, never the page);
 * pressing a line's time (or Enter on it) plays the recording from there — loading it first if needed, which is a play
 * like any other, and logged. One tab stop; arrows move between lines; find-in-transcript marks matches and steps
 * through them. Holds, paused stretches and a lead's barge sit where they happened. Above it, the call's AI summary,
 * labelled with the model that wrote it.
 *
 * The transcript is read once, when the page opens — and that read is access-logged (`call.transcript_view`).
 */
export default function Transcript({ interactionId, positionMs, onSeek, holds, pauses }: {
  interactionId: string; positionMs: number | null; onSeek(ms: number): void;
  holds: { fromMs: number; toMs: number }[]; pauses: { fromMs: number; toMs: number | null }[];
}) {
  const [data, setData] = useState<CallTranscript | null | "loading" | "failed">("loading");
  const [query, setQuery] = useState("");
  const [match, setMatch] = useState(0);
  const list = useRef<HTMLOListElement>(null), touched = useRef(-Infinity), ours = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    void fetch(`/api/calls/${encodeURIComponent(interactionId)}/transcript`, { signal: controller.signal, cache: "no-store", credentials: "same-origin" })
      .then(async r => { if (!controller.signal.aborted) setData(r.status === 404 ? null : r.ok ? await r.json() as CallTranscript : "failed"); })
      .catch(() => { if (!controller.signal.aborted) setData("failed"); });
    return () => controller.abort();
  }, [interactionId]);

  const ready = data !== null && data !== "loading" && data !== "failed" ? data : null;
  // 5e review M7: a lead who barged in spoke on the agent's lane, which cannot tell her voice from the agent's.
  const barges = useMemo(() => ready?.barges ?? [], [ready]);
  const lines = useMemo(() => (ready ? mergeLanes(ready.transcript.lanes, barges) : []), [ready, barges]);
  const rows = useMemo(() => rowsOf(lines, [...holds.map(h => ({ kind: "hold" as const, ...h })), ...pauses.map(p => ({ kind: "paused" as const, ...p })),
    ...barges.map(b => ({ kind: "barge" as const, ...b }))]), [lines, holds, pauses, barges]);
  const active = activeIndex(lines, positionMs);
  const found = useMemo(() => findLines(lines, query), [lines, query]);
  const two = (ready?.transcript.lanes.length ?? 0) > 1;

  /** Scroll the transcript (never the page) so line `i` sits in view. */
  const reveal = (i: number) => {
    const box = list.current, el = box?.querySelector<HTMLElement>(`[data-line="${i}"]`);
    if (!box || !el) return;
    // Review 7c I-1: measured on screen, so the line's place in the list doesn't depend on which element is its offsetParent.
    const top = el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop, bottom = top + el.offsetHeight;
    if (top >= box.scrollTop && bottom <= box.scrollTop + box.clientHeight) return;
    ours.current = true;
    box.scrollTop = Math.max(0, top - box.clientHeight / 3);
  };
  useEffect(() => { if (active >= 0 && performance.now() - touched.current > HANDS_OFF_MS) reveal(active); }, [active]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setMatch(0); }, [query]);
  useEffect(() => { if (found.length) { reveal(found[Math.min(match, found.length - 1)]); } }, [found, match]); // eslint-disable-line react-hooks/exhaustive-deps

  if (data === "loading") return <Card role="region" aria-label="Transcript"><CardBody><p className={styles.muted}>Loading the transcript…</p></CardBody></Card>;
  if (data === "failed") return <Card role="region" aria-label="Transcript"><CardBody><p className={styles.muted}>The transcript could not be loaded. Refresh the call to try again.</p></CardBody></Card>;
  if (!ready) return null;

  const a = ready.analysis;
  const step = (by: number) => { if (found.length) setMatch(m => (m + by + found.length) % found.length); };
  const current = found.length ? found[Math.min(match, found.length - 1)] : -1;

  return <>
    {a && <Insight role="region" aria-label="AI summary" data-ai-summary title="Summary" icon={<Icon name="sparkles" />} provenance={<MachineLine by="AI-generated">{` · ${a.model}`}</MachineLine>}
          facts={a.hint ? [{ label: "AI suggested", value: <>{a.hint.label} <span className={styles.mono}>{Math.round(a.hint.confidence * 100)}%</span></> }] : []}>
          <ul className={styles.summary}>{a.summary.map((line, i) => <li key={i}>{line}</li>)}</ul>
          {(a.followUp || a.flags.length > 0 || a.lowConfidenceLanguage) && <div className={styles.chips}>
            {a.followUp && <p className={styles.muted}>Follow-up: {a.followUp}</p>}
            {a.flags.map(f => <Chip key={f} size="sm" tone="quiet">{FLAGS[f] ?? f}</Chip>)}
            {a.lowConfidenceLanguage && <p className={styles.muted}>Part of this call isn’t in a language AI summarises here, so it suggests no outcome.</p>}
          </div>}
        </Insight>}
    <Card role="region" aria-label="Transcript" data-lanes={two ? 2 : 1}>
      <CardHeader title="Transcript" count={lines.length} ruled
        subtitle={`${two ? "Two voices: the customer, and the agent they heard" : "The caller’s voicemail"} · speech to text, ${ready.transcript.sttModel}`}
        actions={<div className={styles.find} role="search">
          <Input type="search" aria-label="Find in transcript" placeholder="Find in transcript" value={query} onChange={e => setQuery(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); step(e.shiftKey ? -1 : 1); } }} />
          <span className={styles.muted} aria-live="polite">{query.trim().length >= 2 ? (found.length ? `${Math.min(match, found.length - 1) + 1} of ${found.length}` : "No matches") : ""}</span>
          <IconButton aria-label="Previous match" disabled={!found.length} onClick={() => step(-1)}><Icon name="chevron-up" /></IconButton>
          <IconButton aria-label="Next match" disabled={!found.length} onClick={() => step(1)}><Icon name="chevron-down" /></IconButton>
        </div>} />
      {lines.length ? <Lines ref={list} className={styles.lines} data-lanes={two ? 2 : 1} roving current={positionMs === null ? -1 : positionMs / 1000} onSeek={at => onSeek(at * 1000)}
        onScroll={() => { if (ours.current) ours.current = false; else touched.current = performance.now(); }}>
        {rows.map((row, r) => row.kind === "line"
          ? <Utterance key={`l${row.line.index}`} at={row.line.startMs / 1000} speaker={{ id: who(row.line), name: who(row.line), hue: HUES[row.line.lane] }}
            data-line={row.line.index} data-lane={row.line.lane} data-shared={row.line.sharedWith !== undefined || undefined}
            data-match={found.includes(row.line.index) || undefined} data-current={row.line.index === current || undefined}>
            {parts(row.line.text, query).map((p, i) => p.kind === "removed" ? <span key={i} className={styles.muted}>{p.text}</span>
              : p.kind === "match" ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>)}
          </Utterance>
          : <TranscriptNote key={`s${r}`} data-span={row.kind}>
            <strong>{row.kind === "hold" ? "On hold" : row.kind === "barge" ? `${row.lead} (lead) joined the conversation` : "Recording paused for sensitive details"}</strong>
            <span className={styles.mono}>{clock(row.fromMs)}{row.toMs !== null ? `–${clock(row.toMs)}` : ""}</span>
            <span>{row.kind === "hold" ? "hold music isn’t transcribed" : row.kind === "barge"
              ? "the customer could hear the lead; the agent lane can’t tell their voices apart" : "nothing here was recorded or sent to AI"}</span>
          </TranscriptNote>)}
      </Lines> : <CardBody><p className={styles.muted}>No speech was transcribed on this call.</p></CardBody>}
      {Object.values(ready.transcript.redactions).some(n => n > 0) && <CardBody><p className={styles.muted}>Long numbers (ID, card and phone numbers) were removed before the transcript was stored.</p></CardBody>}
    </Card>
  </>;
}
