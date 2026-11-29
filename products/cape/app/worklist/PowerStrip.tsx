"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Pause, PhoneOutgoing, Play, SkipForward, Square, Zap } from "lucide-react";
import { POWER_ACTION_WORDS, POWER_REASON_WORDS, POWER_TRANSIENT, POWER_WAIT, POWER_WAIT_WORDS, type PowerActionRefusal, type PowerReason, type PowerRefusal,
  type PowerView } from "@/lib/campaigns/power";
import type { PreviewLead } from "@/lib/lists/types";
import { useConsoleDial } from "../console/dial-bridge";
import { refusalText } from "../console/DialPad";
import styles from "./Worklist.module.css";
import { Button } from "@/packages/brand/react/controls";
import { toast } from "@/packages/brand/react/Toaster";
import own from "./PowerStrip.module.css";

type Choice = { id: string; name: string; gapSeconds: number };
type Read = { power: PowerView | null; campaigns: Choice[] };
/**
 * Refusals that are about this moment: the run stays running and the strip asks again shortly. Review F5 (M4): every
 * one the engine leaves running (`POWER_TRANSIENT`) but `not_running` — `stale_session` had stopped the strip quietly.
 */
const MOMENT = new Set<string>(POWER_TRANSIENT.filter(code => code !== "not_running"));
const MOMENT_RETRY_MS = 2000, MOMENT_TRIES = 15;
export const ACTED: Record<"start" | "pause" | "resume" | "stop", [done: string, failed: string]> = {
  start: ["started", "didn’t start"], pause: ["paused", "wasn’t paused"], resume: ["resumed", "didn’t resume"], stop: ["stopped", "didn’t stop"] };

/**
 * Plan 07 P4: power dialling on the Preview tab. On a campaign set to power the agent presses **Start power**; while it
 * runs, the strip says the campaign and the calls this run, with **Pause power** (after this call) and **Stop power**.
 * Between calls — after "Save and go available", or an unanswered call's result — it takes her next lead (the card below
 * shows it) and says "Next call in N" with the name, **Call now** and **Skip this lead**; at 0 Cape dials it. The countdown
 * runs only while the console is Available with nothing ringing: an inbound offer stops it at once (inbound first). The
 * engine decides every call (`POST /api/agent/power/next`); this only times the gap and asks. Paused, it says why and
 * offers **Resume power**. Keys: Alt+P pauses or resumes, Alt+X stops (the console's own keys take no Alt).
 */
export default function PowerStrip({ lead, refresh }: { lead: PreviewLead | null; refresh: () => Promise<void> }) {
  const dial = useConsoleDial();
  const [read, setRead] = useState<Read | null>(null);
  const [campaign, setCampaign] = useState("");
  const [named, setNamed] = useState<{ id: string; name: string } | null>(null);
  const [left, setLeft] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const tries = useRef(0);
  /** Review F4 I2: a dial that met a full slot (or Fennec still being asked) waits a moment and dials the same lead again. */
  const waits = useRef(0);
  const [again, setAgain] = useState(0);
  const power = read?.power ?? null;
  const running = power?.state === "running";

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/agent/power", { credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(8000) });
      if (r.ok) setRead(await r.json() as Read);
    } catch { /* The strip keeps what it had; the next action reads again. */ }
  }, []);
  useEffect(() => { void load(); }, [load, dial.ready]);

  const take = useCallback((view: PowerView | null | undefined) => {
    if (view !== undefined) setRead(r => ({ campaigns: r?.campaigns ?? [], power: view }));
    if (!view || view.state !== "running") { setLeft(null); setNamed(null); }
  }, []);

  /** A key pressed here answers with a toast; what the run itself meets (a lead Cape couldn't take, a wait) stays in the strip. */
  async function act(action: "start" | "pause" | "resume" | "stop") {
    if (busy) return;
    setBusy(true); setSaid(null);
    const failed = (description: string) => toast(`Power dialling ${ACTED[action][1]}`, { tone: "danger", description });
    try {
      const { status, body } = await dial.power("/api/agent/power", { action, ...(action === "start" ? { campaignId: campaign || read?.campaigns[0]?.id } : {}) });
      take(body.power as PowerView | null | undefined);
      if (status !== 200) failed(POWER_ACTION_WORDS[body.code as PowerActionRefusal] ?? "Couldn’t reach Cape. Try again.");
      else toast(`Power dialling ${ACTED[action][0]}`, { tone: action === "start" || action === "resume" ? "success" : "info" });
      if (action === "stop") await refresh();
    } catch (failure) {
      failed((failure as { code?: string }).code === "not_available" ? "Go available on the console first." : "Couldn’t reach Cape. Try again.");
    } finally { setBusy(false); }
  }

  /** The countdown's start: Cape takes her next lead and names it; the card below shows it. */
  const asking = useRef(false);
  const prepare = useCallback(async () => {
    if (asking.current) return;
    asking.current = true;
    try {
      const { status, body } = await dial.power("/api/agent/power/next", { dial: false });
      if (status === 200 && body.status === "ready") {
        tries.current = 0;
        setNamed(body.lead as { id: string; name: string });
        take(body.power as PowerView);
        setLeft((body.power as PowerView).gapSeconds);
        await refresh();
        return;
      }
      take(body.power as PowerView | null | undefined);
      if (MOMENT.has(String(body.code)) && tries.current < MOMENT_TRIES) {
        tries.current++;
        setTimeout(() => setAgain(n => n + 1), MOMENT_RETRY_MS); // asked again after the wait
        setLeft(null);
        return;
      }
      // Review F5 (M4): a moment that never passed — said, rather than the strip sitting on "Power on" doing nothing.
      if (MOMENT.has(String(body.code))) { setSaid("Cape couldn’t take your next lead. Pause and resume power to try again."); return; }
      if (body.status === "refused") await refresh();
      // A refusal is an answer (200); any other status is a failure, never read as one.
      else if (status !== 200) toast("No lead taken", { tone: "danger", description: "Couldn’t reach Cape. Try again." });
    } catch { toast("No lead taken", { tone: "danger", description: "Couldn’t reach Cape. Try again." }); }
    finally { asking.current = false; }
  }, [dial, refresh, take]);

  const callNow = useCallback(async () => {
    if (!named || busy) return;
    setBusy(true); setLeft(null); setSaid(null);
    try {
      await dial.callBack({ id: named.id, kind: "power", callerNumber: null, listName: power?.campaignName });
      setNamed(null);
      waits.current = 0;
    } catch (failure) {
      const f = failure as { code?: string; detail?: string };
      if (f.code && (POWER_WAIT as readonly string[]).includes(f.code) && waits.current < MOMENT_TRIES) {
        waits.current++;
        setSaid(POWER_WAIT_WORDS[f.code as PowerRefusal] ?? null);
        setLeft(MOMENT_RETRY_MS / 1000); // the countdown dials the same lead again when it runs out
        return;
      }
      waits.current = 0;
      // Placed, the console's call is the answer; refused, the toast says why (as Callbacks and Preview do).
      toast(`${named.name} not called`, { tone: "danger",
        description: f.code && f.code in POWER_REASON_WORDS ? POWER_REASON_WORDS[f.code as PowerReason] : refusalText(f.code, f.detail) });
      setNamed(null);
      await load();
      await refresh();
    } finally { setBusy(false); }
  }, [named, busy, dial, power?.campaignName, load, refresh]);

  async function skip() {
    if (!named || busy) return;
    setBusy(true); setLeft(null); setSaid(null);
    try {
      const r = await fetch("/api/agent/preview/skip", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" },
        body: JSON.stringify({ leadId: named.id }), signal: AbortSignal.timeout(8000) });
      // Review F5 (M4): a Skip the server refused says why (the Preview card's words); the step then names whoever she holds.
      if (!r.ok) { const code = (await r.json().catch(() => ({})) as { code?: string }).code;
        toast(`${named.name} not skipped`, { tone: "danger", description: code === "on_call" ? "Finish the call first." : code === "not_yours" ? "This lead isn’t yours any more." : "Couldn’t skip this lead. Try again." }); }
      else toast(`${named.name} skipped`);
    } catch { toast(`${named.name} not skipped`, { tone: "danger", description: "Couldn’t reach Cape. Try again." }); } // the engine then names whoever she holds
    setNamed(null);
    setBusy(false);
  }

  // Between calls, Available with nothing ringing: name the next lead and count down. Anything else stops the count.
  const idle = running && dial.ready && !lead?.onCall;
  useEffect(() => {
    if (!idle) { setLeft(null); return; }
    if (!busy && (named === null || left === null)) void prepare();
  }, [idle, busy, named, left, prepare, again]);
  useEffect(() => {
    if (left === null || !idle || busy) return;
    if (left <= 0) { void callNow(); return; }
    const t = setTimeout(() => setLeft(n => n === null ? null : n - 1), 1000);
    return () => clearTimeout(t);
  }, [left, idle, busy, callNow]);

  // Alt+P: Pause / Resume power; Alt+X: Stop power. The console's own call keys never take Alt.
  const actRef = useRef(act);
  actRef.current = act;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.repeat || !power || power.state === "stopped") return;
      if (event.code === "KeyP") { event.preventDefault(); void actRef.current(power.state === "running" ? "pause" : "resume"); }
      if (event.code === "KeyX") { event.preventDefault(); void actRef.current("stop"); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [power]);

  const open = power && power.state !== "stopped" ? power : null;
  if (!open && !read?.campaigns.length) return null;
  return <section className={own.strip} aria-label="Power dialling" data-power={open?.state ?? "off"}>
    {!open ? <div className={own.row}>
      <p className={own.lead}><Zap size={16} aria-hidden /><span><b>Power dialling</b> Cape dials your next lead a few seconds after each call. You’re on the line before it rings.</span></p>
      <div className={own.keys}>
        {read!.campaigns.length > 1 && <label className={own.pick}><span className={styles.visuallyHidden}>Campaign</span>
          <select className="fx-select" value={campaign || read!.campaigns[0].id} onChange={e => setCampaign(e.target.value)}>
            {read!.campaigns.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>}
        <Button variant="primary" type="button" disabled={busy || !dial.ready} onClick={() => void act("start")}>
          <Play size={15} aria-hidden />Start power</Button>
      </div>
      {power?.state === "stopped" && power.reason && <p className={own.why}>{POWER_REASON_WORDS[power.reason]}</p>}
    </div> : <>
      <div className={own.row}>
        <p className={own.lead}><Zap size={16} aria-hidden /><span><b>{open.campaignName}</b>
          <span className={own.meta}>{open.state === "running" ? "Power on" : "Paused"} · {open.calls} {open.calls === 1 ? "call" : "calls"} this run</span></span></p>
        <div className={own.keys}>
          {open.state === "running"
            ? <Button type="button" disabled={busy} aria-keyshortcuts="Alt+P" onClick={() => void act("pause")}><Pause size={15} aria-hidden />Pause power</Button>
            : <Button variant="primary" type="button" disabled={busy} aria-keyshortcuts="Alt+P" onClick={() => void act("resume")}><Play size={15} aria-hidden />Resume power</Button>}
          <Button type="button" disabled={busy} aria-keyshortcuts="Alt+X" onClick={() => void act("stop")}><Square size={14} aria-hidden />Stop power</Button>
        </div>
      </div>
      {open.state === "paused" && open.reason && <p className={own.why}>{POWER_REASON_WORDS[open.reason]}</p>}
      {open.state === "running" && left !== null && named && <div className={own.next}>
        {/* Review F5 (M4): the live region names the lead once; the ticking count is for the eye, not re-announced every second. */}
        <span className={styles.visuallyHidden} aria-live="polite">Next call: {named.name}, in {open.gapSeconds} seconds.</span>
        <p className={own.count} aria-hidden><span className={own.seconds}>{Math.max(0, left)}</span><span>Next call in {Math.max(0, left)} · <b>{named.name}</b></span></p>
        <div className={own.keys}>
          <Button type="button" disabled={busy} onClick={() => void skip()}><SkipForward size={15} aria-hidden />Skip this lead</Button>
          <Button variant="primary" type="button" disabled={busy || !dial.ready} onClick={() => void callNow()}><PhoneOutgoing size={15} aria-hidden />Call now</Button>
        </div>
      </div>}
      {open.state === "running" && left === null && !dial.ready && dial.reason && <p className={own.why}>{dial.reason}</p>}
    </>}
    {said && <p className={own.said} role="note">{said}</p>}
  </section>;
}
