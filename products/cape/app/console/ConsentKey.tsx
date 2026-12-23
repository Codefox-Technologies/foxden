"use client";

import { useEffect, useRef, useState } from "react";
import { ToggleButton } from "@/packages/brand/react/Toggle";
import styles from "./DialPad.module.css";

export type ConsentRecord = { id: string; number: string; outcome: "given" | "refused"; recordingId: string | null; offsetMs: number | null; recordedAt: string };
export type ConsentOnCall = { record: ConsentRecord | null; saidNo: boolean };

const at = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;

const REFUSED: Record<string, string> = {
  no_number: "There’s no number on this call to record it against.",
  not_answered: "They haven’t answered yet.",
  no_recording: "The recording hasn’t started yet. Try again in a moment.",
  not_recorded: "This call isn’t being recorded, so their answer can’t be kept as evidence. Your manager decides which calls are recorded.",
  call_over: "The call is over, so it can’t be recorded now.",
  said_no: "They said no on this call; that stays.",
};

/**
 * The ledger keeps the recording and how far into it they said so: the evidence a later sales call to this number is admitted
 * or refused on. The server takes it only on an answered, recorded call she is on, and a "no" stays: "Agreed" is then off.
 * Read on mount, so a reload keeps the pressed key.
 */
export default function ConsentKey({ interactionId, record, read }: {
  interactionId: string;
  record: (interactionId: string, outcome: "given" | "refused") => Promise<ConsentRecord>;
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
      setFailure(REFUSED[code] ?? "Their answer wasn’t saved. Try again.");
    } finally { setBusy(false); }
  }
  const note = failure ?? (saidNo ? `They said no on this call; that stays${saved?.outcome === "refused" && saved.offsetMs !== null ? ` (${at(saved.offsetMs)} into the recording)` : ""}.`
    : saved ? `Saved: they agreed${saved.offsetMs !== null ? `, ${at(saved.offsetMs)} into the recording` : ""}.` : "If you asked, press what they said. It is kept with the recording.");
  return <div className={styles.consent} role="group" aria-label="Consent to sales calls">
    <span className={styles.consentLabel}>Happy to get sales calls?</span>
    <span className={styles.consentKeys}>
      <ToggleButton size="sm" disabled={busy || saidNo} pressed={!saidNo && saved?.outcome === "given"} onClick={() => void press("given")}>Agreed</ToggleButton>
      <ToggleButton size="sm" disabled={busy} pressed={saidNo || saved?.outcome === "refused"} onClick={() => void press("refused")}>Said no</ToggleButton>
    </span>
    <span className={styles.consentNote} aria-live="polite">{note}</span>
  </div>;
}
