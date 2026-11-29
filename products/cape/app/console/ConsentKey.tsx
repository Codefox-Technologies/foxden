"use client";

import { useEffect, useRef, useState } from "react";
import { ToggleButton } from "@/packages/brand/react/Toggle";
import styles from "./DialPad.module.css";

/** What `POST /api/agent/consent` answers (`lib/outbound/consent.ts`). */
export type ConsentRecord = { id: string; number: string; outcome: "given" | "refused"; recordingId: string | null; offsetMs: number | null; recordedAt: string };
/** What `GET /api/agent/consent` answers: the call's latest record, and whether it holds a "no". */
export type ConsentOnCall = { record: ConsentRecord | null; saidNo: boolean };

const at = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;

/** Why it wasn't recorded (the route's 409 `code`, stage 3c review C1), in the agent's words. */
const REFUSED: Record<string, string> = {
  no_number: "There’s no number on this call to record it against.",
  not_answered: "They haven’t answered yet.",
  no_recording: "The recording hasn’t started yet. Try again in a moment.",
  // The engine decided not to record this call: no answer can be kept as evidence, however long she waits.
  not_recorded: "This call isn’t being recorded, so their answer can’t be kept as evidence. Whether calls are recorded is set in Settings → Recording.",
  call_over: "The call is over, so it can’t be recorded now.",
  said_no: "They said no on this call; that stays.",
};

/**
 * Plan 03 P3: "Consent given on this call". On a connected call the agent records what the other party said about
 * sales calls — **Agreed** or **Said no** — and the ledger keeps the call's recording and how far into it they said so,
 * which is the evidence a later sales call to this number is admitted on (or refused by).
 *
 * Stage 3c review: the server takes it only on an answered, recorded call she is on (C1), and a "no" on a call stays —
 * "Agreed" is then off (C1/R2). What the call holds is read on mount, so a reload keeps the pressed key and its note
 * (M8). On a wide screen the keys sit beside the meters, adding no height to the call (M7, `DialPad.module.css`).
 */
export default function ConsentKey({ interactionId, record, read }: {
  interactionId: string;
  /** Records it; throws with the route's `code`. */
  record: (interactionId: string, outcome: "given" | "refused") => Promise<ConsentRecord>;
  /** What this call already holds. */
  read: (interactionId: string) => Promise<ConsentOnCall>;
}) {
  const [saved, setSaved] = useState<ConsentRecord | null>(null);
  const [saidNo, setSaidNo] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const pressed = useRef(false);
  const reader = useRef(read);
  reader.current = read;
  useEffect(() => {
    let stopped = false;
    void reader.current(interactionId).then(held => {
      // A press that landed first is newer than this read.
      if (stopped || pressed.current) return;
      setSaved(held.record);
      setSaidNo(held.saidNo);
    }).catch(() => { /* not read: the keys start unpressed, and the server still keeps a "no" */ });
    return () => { stopped = true; };
  }, [interactionId]);
  async function press(outcome: "given" | "refused") {
    pressed.current = true;
    setBusy(true); setFailure(null);
    try {
      const next = await record(interactionId, outcome);
      setSaved(next);
      if (outcome === "refused") setSaidNo(true);
    } catch (error) {
      const code = (error as { code?: string })?.code ?? "";
      if (code === "said_no") setSaidNo(true);
      setFailure(REFUSED[code] ?? "It wasn’t recorded. Try again.");
    } finally { setBusy(false); }
  }
  const note = failure ?? (saidNo ? `They said no on this call; that stays${saved?.outcome === "refused" && saved.offsetMs !== null ? ` (${at(saved.offsetMs)} into the recording)` : ""}.`
    : saved ? `Recorded: agreed${saved.offsetMs !== null ? `, ${at(saved.offsetMs)} into the recording` : ""}.` : "Record their answer if you asked.");
  return <div className={styles.consent} role="group" aria-label="Consent to sales calls">
    <span className={styles.consentLabel}>Sales calls</span>
    <span className={styles.consentKeys}>
      <ToggleButton size="sm" disabled={busy || saidNo} pressed={!saidNo && saved?.outcome === "given"} onClick={() => void press("given")}>Agreed</ToggleButton>
      <ToggleButton size="sm" disabled={busy} pressed={saidNo || saved?.outcome === "refused"} onClick={() => void press("refused")}>Said no</ToggleButton>
    </span>
    <span className={styles.consentNote} aria-live="polite">{note}</span>
  </div>;
}
