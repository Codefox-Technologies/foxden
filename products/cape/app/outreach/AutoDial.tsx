"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Pause, PhoneOutgoing, Play, SkipForward, Square, Zap } from "lucide-react";
import { POWER_ACTION_WORDS, POWER_REASON_WORDS, POWER_TRANSIENT, POWER_WAIT, POWER_WAIT_WORDS, type PowerActionRefusal, type PowerReason, type PowerRefusal,
  type PowerView } from "@/lib/campaigns/power";
import type { PreviewLead } from "@/lib/lists/types";
import { useConsoleDial } from "../console/dial-bridge";
import { refusalText } from "../console/DialPad";
import { Button } from "@/packages/brand/react/controls";
import { toast } from "@/packages/brand/react/Toaster";
import own from "./AutoDial.module.css";

type Choice = { id: string; name: string; gapSeconds: number };
type Read = { power: PowerView | null; campaigns: Choice[] };
/** Every refusal the engine leaves the run running for (`POWER_TRANSIENT`) but `not_running`. */
const MOMENT = new Set<string>(POWER_TRANSIENT.filter(code => code !== "not_running"));
const MOMENT_RETRY_MS = 2000, MOMENT_TRIES = 15;
export const ACTED: Record<"start" | "pause" | "resume" | "stop", [done: string, failed: string]> = {
  start: ["started", "didn’t start"], pause: ["paused", "wasn’t paused"], resume: ["resumed", "didn’t resume"], stop: ["stopped", "didn’t stop"] };

/**
 * The countdown runs only while the phone is Available with nothing ringing: an incoming call stops it at once. The engine
 * decides every call; this only times the gap and asks.
 */
export default function AutoDial({ lead, refresh }: { lead: PreviewLead | null; refresh: () => Promise<void> }) {
  const dial = useConsoleDial();
  const [read, setRead] = useState<Read | null>(null);
  const [campaign, setCampaign] = useState("");
  const [named, setNamed] = useState<{ id: string; name: string } | null>(null);
  const [left, setLeft] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const tries = useRef(0);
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

  async function act(action: "start" | "pause" | "resume" | "stop") {
    if (busy) return;
    setBusy(true); setSaid(null);
    const failed = (description: string) => toast(`Auto-dial ${ACTED[action][1]}`, { tone: "danger", description });
    try {
      const { status, body } = await dial.power("/api/agent/power", { action, ...(action === "start" ? { campaignId: campaign || read?.campaigns[0]?.id } : {}) });
      take(body.power as PowerView | null | undefined);
      if (status !== 200) failed(POWER_ACTION_WORDS[body.code as PowerActionRefusal] ?? "Couldn’t reach the server. Try again.");
      else toast(`Auto-dial ${ACTED[action][0]}`, { tone: action === "start" || action === "resume" ? "success" : "info" });
      if (action === "stop") await refresh();
    } catch (failure) {
      failed((failure as { code?: string }).code === "not_available" ? "Go available on the Phone page first." : "Couldn’t reach the server. Try again.");
    } finally { setBusy(false); }
  }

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
        setTimeout(() => setAgain(n => n + 1), MOMENT_RETRY_MS);
        setLeft(null);
        return;
      }
      if (MOMENT.has(String(body.code))) { setSaid("Your next person couldn’t be taken. Pause and resume auto-dial to try again."); return; }
      if (body.status === "refused") await refresh();
      // A refusal is an answer (200); any other status is a failure, never read as one.
      else if (status !== 200) toast("Nobody taken from the list", { tone: "danger", description: "Couldn’t reach the server. Try again." });
    } catch { toast("Nobody taken from the list", { tone: "danger", description: "Couldn’t reach the server. Try again." }); }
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
        setLeft(MOMENT_RETRY_MS / 1000);
        return;
      }
      waits.current = 0;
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
      if (!r.ok) { const code = (await r.json().catch(() => ({})) as { code?: string }).code;
        toast(`${named.name} not skipped`, { tone: "danger", description: code === "on_call" ? "Finish the call first." : code === "not_yours" ? "Someone else has this person now." : "Couldn’t skip them. Try again." }); }
      else toast(`${named.name} skipped`, { description: "They go back to the end of the list." });
    } catch { toast(`${named.name} not skipped`, { tone: "danger", description: "Couldn’t reach the server. Try again." }); }
    setNamed(null);
    setBusy(false);
  }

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

  // The Phone page's own call keys never take Alt.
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
  return <section className={own.strip} aria-label="Auto-dial" data-power={open?.state ?? "off"}>
    {!open ? <div className={own.row}>
      <p className={own.lead}><Zap size={16} aria-hidden /><span><b>Auto-dial</b> The next person is called a few seconds after you finish each call.</span></p>
      <div className={own.keys}>
        {read!.campaigns.length > 1 && <label className={own.pick}><span className="fx-sr-only">List to auto-dial</span>
          <select className="fx-select" value={campaign || read!.campaigns[0].id} onChange={e => setCampaign(e.target.value)}>
            {read!.campaigns.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>}
        <Button variant="primary" type="button" disabled={busy || !dial.ready} loading={busy} title={!dial.ready ? dial.reason ?? undefined : undefined}
          onClick={() => void act("start")} leading={<Play size={15} aria-hidden />}>Start auto-dial</Button>
      </div>
      {!dial.ready && dial.reason && !lead && <p className={own.why}>{dial.reason}</p>}
      {power?.state === "stopped" && power.reason && <p className={own.why}>{POWER_REASON_WORDS[power.reason]}</p>}
    </div> : <>
      <div className={own.row}>
        <p className={own.lead}><Zap size={16} aria-hidden /><span><b>Auto-dial {open.state === "running" ? "is on" : "is paused"}</b>
          <span className={own.meta}>{open.campaignName} · {open.calls} {open.calls === 1 ? "call" : "calls"} so far</span></span></p>
        <div className={own.keys}>
          {open.state === "running"
            ? <Button type="button" disabled={busy} aria-keyshortcuts="Alt+P" title="Alt+P" onClick={() => void act("pause")} leading={<Pause size={15} aria-hidden />}>Pause</Button>
            : <Button variant="primary" type="button" disabled={busy} aria-keyshortcuts="Alt+P" title="Alt+P" onClick={() => void act("resume")} leading={<Play size={15} aria-hidden />}>Resume</Button>}
          <Button type="button" disabled={busy} aria-keyshortcuts="Alt+X" title="Alt+X" onClick={() => void act("stop")} leading={<Square size={14} aria-hidden />}>Stop</Button>
        </div>
      </div>
      {open.state === "paused" && open.reason && <p className={own.why}>{POWER_REASON_WORDS[open.reason]}</p>}
      {open.state === "running" && left !== null && named && <div className={own.next}>
        {/* The live region names the person once; the ticking count is for the eye, not re-announced every second. */}
        <span className="fx-sr-only" aria-live="polite">Next call: {named.name}, in {open.gapSeconds} seconds.</span>
        <p className={own.count} aria-hidden><span className={own.seconds}>{Math.max(0, left)}</span><span>Calling <b>{named.name}</b> in {Math.max(0, left)}</span></p>
        <div className={own.keys}>
          <Button type="button" disabled={busy} onClick={() => void skip()} leading={<SkipForward size={15} aria-hidden />}>Skip this person</Button>
          <Button variant="primary" type="button" disabled={busy || !dial.ready} onClick={() => void callNow()} leading={<PhoneOutgoing size={15} aria-hidden />}>Call now</Button>
        </div>
      </div>}
      {open.state === "running" && left === null && !dial.ready && dial.reason && <p className={own.why}>{dial.reason}</p>}
    </>}
    {said && <p className={own.said} role="note">{said}</p>}
    <p className={own.keysHint}>Keys: Alt+P pauses or resumes, Alt+X stops.</p>
  </section>;
}
