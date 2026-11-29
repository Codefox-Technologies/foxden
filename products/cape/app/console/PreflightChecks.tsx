"use client";

import { ShieldCheck } from "lucide-react";
import type { PreflightResult } from "./softphone/index";
import { Button, Chip } from "@/packages/brand/react/controls";
import { Dot, type DotTone } from "@/packages/brand/react/Marks";
import { Meter } from "@/packages/brand/react/Notice";
import styles from "./Softphone.module.css";

type Led = "idle" | "wait" | "ok" | "warn" | "fail";
/** Each check's mark (canon 6): success when it passed, gold to look at, red when it failed and blocks calls. */
const DOT: Record<Led, DotTone> = { idle: "neutral", wait: "info", ok: "success", warn: "attention", fail: "urgent" };

/**
 * The headset and connection check (direction A): one row per check, each with an LED and a word — the microphone,
 * the sound check (with the mic's level as the same slim segmented meter the call uses, still a
 * `<meter aria-label="Microphone level">`), and the phone line signing in. `fault` says which step failed, so a
 * blocked microphone is not reported as a bad network — and `setup` (a server with no headset-check app) is reported
 * as neither: her headset and network are not what an admin has to fix.
 */
export default function PreflightChecks({ preflight, fault, micLevel, label, starting, onRetry }: {
  preflight: PreflightResult | "checking" | null;
  fault: "mic" | "media" | "setup" | null;
  micLevel: number;
  label: string;
  starting: boolean;
  onRetry: (() => void) | null;
}) {
  const checked = preflight === "pass" || preflight === "pass_relay" || preflight === "degraded";
  const micOk = checked || preflight === "checking" || fault === "media";
  const rows: [string, Led, string][] = [
    ["Microphone", fault === "mic" ? "fail" : micOk ? "ok" : starting ? "wait" : "idle",
      fault === "mic" ? "blocked or missing" : micOk ? "allowed" : fault === "setup" ? "not checked yet" : starting ? "asking…" : "not checked yet"],
    ["Sound check", preflight === "checking" ? "wait" : fault === "media" || fault === "setup" ? "fail" : preflight === "degraded" ? "warn" : checked ? "ok" : "idle",
      preflight === "checking" ? "listening…" : fault === "setup" ? "not set up on this server" : fault === "media" ? "no sound came back" : preflight === "degraded" ? "weak: calls may sound poor"
        : preflight === "pass_relay" ? "clear, through a relay" : checked ? "clear" : "not checked yet"],
    ["Phone line", starting && checked ? "wait" : "idle", starting && checked ? "signing in…" : starting ? "after the sound check" : "signs in when you go available"],
  ];
  return <section className={styles.preflight} aria-label="Pre-flight" data-state={preflight ?? "none"}>
    <div className={styles.row}><h2 className={styles.preflightTitle}><ShieldCheck size={18} aria-hidden />Headset & connection</h2>
      <Chip tone={preflight === "fail" ? "danger" : preflight === "checking" || !preflight ? "quiet" : preflight === "degraded" ? "warning" : "success"}>{label}</Chip></div>
    <ol className={styles.checks}>
      {rows.map(([name, led, word]) => <li key={name} data-led={led}><Dot tone={DOT[led]} /><span className={styles.checkName}>{name}</span>
        <span className={styles.checkWord}>{word}</span>
        {name === "Sound check" && preflight === "checking" && <Meter className={styles.micMeter} inline tone="accent" min={0} max={100} value={micLevel} label="Microphone level" />}</li>)}
    </ol>
    {preflight === "checking" && <p className={styles.secondary}>Speak into your microphone. Checking the media path…</p>}
    {preflight === "degraded" && <p className={styles.secondary}>Your connection may affect call quality. You can proceed or go offline and check again.</p>}
    {preflight === "pass_relay" && <p className={styles.secondary}>Media connected through a relay.</p>}
    {preflight === "fail" && <div className={styles.preflightFail}><p className={styles.secondary}>{fault === "setup"
      ? "Calls are blocked until the check can run. This server has no headset-check app: a manager finds what’s missing in Settings → Provider. Nothing on your side needs changing."
      : "Calls are blocked until the check passes. Allow the microphone for this site and check your headset and network, then check again."}</p>
      {onRetry && <Button variant="primary" disabled={starting} onClick={onRetry}>Check again</Button>}</div>}
    <p className={styles.fineprint}>Checked once per tab session, and again if your network or call quality changes. Keep this tab open in Chrome or Edge.</p>
  </section>;
}
