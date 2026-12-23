"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import type { PreflightResult } from "./softphone/index";
import { Button, buttonClass, Card } from "@/packages/brand/react/controls";
import { Dot, type DotTone } from "@/packages/brand/react/Marks";
import { Meter } from "@/packages/brand/react/Notice";
import styles from "./Softphone.module.css";

type Led = "idle" | "wait" | "ok" | "warn" | "fail";
const DOT: Record<Led, DotTone> = { idle: "neutral", wait: "info", ok: "success", warn: "attention", fail: "urgent" };

export function headsetWords(preflight: PreflightResult | "checking" | null, fault: "mic" | "media" | "setup" | null, starting: boolean, manager: boolean):
  { title: string; say: string; fix: string | null } {
  if (preflight === "checking") return { title: "Checking your headset…", say: "Say a few words into your microphone. It takes a few seconds.", fix: null };
  if (preflight === "fail" && fault === "mic") return { title: "Your microphone can’t be used",
    say: "The browser blocked it, or no headset is plugged in.",
    fix: "Plug in your headset. Then allow the microphone for this site: press the icon at the left of the address bar and choose Allow. Then press Check again." };
  if (preflight === "fail" && fault === "setup") return { title: "The headset check isn’t set up yet",
    say: "Nothing on your side needs changing: the phone provider isn’t fully set up.",
    fix: manager ? "Finish it in Settings → Phone provider, then press Check again." : "Ask your manager to finish the phone provider in Settings." };
  if (preflight === "fail") return { title: "No sound came back",
    say: "Your microphone works, but the test sound didn’t make it back through the internet.",
    fix: "Check your headset is plugged in and your internet connection works, then press Check again. A wired connection helps." };
  if (preflight === "degraded") return { title: "Your headset works, but your connection is weak",
    say: "Calls may sound choppy or delayed. You can still take calls, or move to a better network.", fix: null };
  if (preflight === "pass" || preflight === "pass_relay") return { title: "Your headset works", say: "Checked once each time you open Phone in a tab.", fix: null };
  if (starting) return { title: "Checking your headset…", say: "Allow the microphone if your browser asks.", fix: null };
  return { title: "Check your headset", say: "Put your headset on. The check runs by itself when you press Go available: you will be asked to say a few words.", fix: null };
}

/**
 * `fault` says which step failed, so a blocked microphone is not reported as a bad network. `setup` (no headset-check app on
 * the server) is reported as neither: her headset and network are not what a manager has to fix.
 */
export default function PreflightChecks({ preflight, fault, micLevel, starting, manager, onRetry, children, foot }: {
  preflight: PreflightResult | "checking" | null;
  fault: "mic" | "media" | "setup" | null;
  micLevel: number;
  starting: boolean;
  manager: boolean;
  onRetry: (() => void) | null;
  children?: ReactNode;
  foot?: ReactNode;
}) {
  const checked = preflight === "pass" || preflight === "pass_relay" || preflight === "degraded";
  const micOk = checked || preflight === "checking" || fault === "media";
  const rows: [string, Led, string][] = [
    ["Microphone", fault === "mic" ? "fail" : micOk ? "ok" : starting ? "wait" : "idle",
      fault === "mic" ? "Blocked or not plugged in" : micOk ? "Allowed" : starting ? "Asking the browser…" : "Not checked yet"],
    ["Sound test", preflight === "checking" ? "wait" : fault === "media" || fault === "setup" ? "fail" : preflight === "degraded" ? "warn" : checked ? "ok" : "idle",
      preflight === "checking" ? "Listening…" : fault === "setup" ? "Not set up yet" : fault === "media" ? "No sound came back" : preflight === "degraded" ? "Weak: calls may sound choppy"
        : checked ? "Clear" : "Not checked yet"],
    ["Phone", starting && checked ? "wait" : "idle", starting && checked ? "Connecting…" : starting ? "After the sound test" : "Connects when you go available"],
  ];
  const words = headsetWords(preflight, fault, starting, manager);
  const led: Led = preflight === "fail" ? "fail" : preflight === "degraded" ? "warn" : checked ? "ok" : preflight === "checking" || starting ? "wait" : "idle";
  return <Card className={styles.preflight} role="region" aria-label="Headset check" data-state={preflight ?? "none"}>
    <div className={styles.preflightHead}>
      <h2 className={styles.preflightTitle}><Dot tone={DOT[led]} />{words.title}</h2>
      <p className={styles.secondary} aria-live="polite">{words.say}</p>
      {words.fix && <p className={styles.preflightFix}>{words.fix}</p>}
      {(onRetry || (preflight === "fail" && fault === "setup" && manager)) && <div className={styles.preflightFail}>
        {onRetry && <Button variant={fault === "setup" ? undefined : "primary"} disabled={starting} onClick={onRetry}>Check again</Button>}
        {fault === "setup" && manager && <Link className={buttonClass({})} href="/admin/provider">Open Phone provider settings</Link>}
      </div>}
    </div>
    {!(checked && !starting) && <ol className={styles.checks} aria-label="Steps">
      {rows.map(([name, step, word]) => <li key={name} data-led={step}><Dot tone={DOT[step]} /><span className={styles.checkName}>{name}</span>
        <span className={styles.checkWord}>{word}</span>
        {name === "Sound test" && preflight === "checking" && <Meter className={styles.micMeter} inline tone="accent" min={0} max={100} value={micLevel} label="Microphone level" />}</li>)}
    </ol>}
    {children}
    {foot && <div className={styles.preflightFoot}>{foot}</div>}
  </Card>;
}
