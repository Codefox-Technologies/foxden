"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, errorMessage, request, toastFailure } from "../admin/ui";
import type { DeviceCredential, SoftphoneAdapter, SoftphoneCall } from "../console/softphone/types";
import { droppedWords, endedWords, KEY_NAMES, refusalWords, type LeadSupervisionView, type Mode } from "./supervise";

/**
 * Stage 5e (plan 04 Phase 4): the lead's one monitoring session on this page — start, mode, stop — and the audio that
 * goes with it. The engine decides everything (`POST /api/lead/supervise` and its `/mode`, `/end`); this page only joins
 * the call the join token authorises, exactly as the console's agent leg does (`app/console/softphone`), loaded on the
 * first start and never on Team's first paint. One Telnyx client at a time (a second one in the same tab gets the
 * first punted — BUILD-BRIEF), so a new session waits until the last one's client is gone.
 *
 * The strip's state is the server's (`GET /api/lead/supervise`, once a second while a session is open): "Switching to
 * whisper…" until the participant read-back proves it, the system's own drop to listen, and why it ended.
 */
export type StartResult = { ok: true } | { ok: false; words: string };
type StartResponse = { supervisionId: string; joinToken: string; credential: DeviceCredential };
const POLL_MS = 1000;
const MIC_REFUSED = "Cape can’t use your microphone, so it can’t connect you to the call. Allow the microphone for this site and try again.";
export const JOIN_FAILED = "Couldn’t connect you to the call.";
export const ELSEWHERE = "This page isn’t playing the call’s sound. Stop listening, then start again here.";

/** Once per page load: the lead's microphone works and is allowed (plan 04: a quick check before the first session). */
let micChecked = false;
async function checkMicrophone(): Promise<boolean> {
  if (micChecked) return true;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach(track => track.stop());
    micChecked = true;
    return true;
  } catch { return false; }
}

export function useMonitor() {
  const [view, setView] = useState<LeadSupervisionView | null>(null);
  /** The session this page started (and plays), with the name of the agent pressed. */
  const [active, setActive] = useState<{ id: string; agentName: string } | null>(null);
  const [starting, setStarting] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [call, setCall] = useState<SoftphoneCall | null>(null);
  const audio = useRef<{ phone: SoftphoneAdapter | null; call: SoftphoneCall | null; ctx: AudioContext | null }>({ phone: null, call: null, ctx: null });
  const lastCoached = useRef<string | null>(null);
  const droppedAt = useRef<string | null>(null);
  const viewRef = useRef<LeadSupervisionView | null>(null);
  viewRef.current = view;
  const activeRef = useRef<string | null>(null);
  /** Bumped by every start, stop and failed join: a read asked before one never lands after it. */
  const epoch = useRef(0);
  activeRef.current = active?.id ?? null;

  const teardown = useCallback(() => {
    const { phone, call: live, ctx } = audio.current;
    audio.current = { phone: null, call: null, ctx: null };
    try { live?.hangup(); } catch { /* already over */ }
    try { phone?.destroy(); } catch { /* already gone */ }
    void ctx?.close().catch(() => {});
    setCall(null);
  }, []);

  /** One read of the server's view; what it says about the session's end and the system's drop is said once. */
  const read = useCallback(async (): Promise<LeadSupervisionView | null> => {
    let next: LeadSupervisionView | null;
    const asked = epoch.current;
    try { next = (await request<{ supervision: LeadSupervisionView | null }>("/api/lead/supervise")).supervision; }
    catch { return viewRef.current; }
    if (asked !== epoch.current) return viewRef.current;
    if (next?.coaching) lastCoached.current = next.coaching;
    if (next?.dropped && next.dropped.at !== droppedAt.current) {
      droppedAt.current = next.dropped.at;
      if (next.state !== "ended") setNote(droppedWords(next.dropped.reason, next.dropped.reason === "party_cap" ? next.agentNames[0] ?? null : lastCoached.current));
    }
    if (next?.state === "ended") {
      teardown();
      setActive(null);
      const said = next.ended ? endedWords(next.ended.reason, next.ended.reason === "lead-left" && next.dropped?.reason === "coached_agent_left"
        ? lastCoached.current ?? next.agentNames[0] ?? "the agent" : next.agentNames[0] ?? "the agent", next) : null;
      setNote(said);
      setView(said ? next : null);
      return next;
    }
    setView(next);
    return next;
  }, [teardown]);

  // A session open from before this page (a reload, another tab): shown with a Stop, never played here.
  useEffect(() => {
    let stopped = false;
    void request<{ supervision: LeadSupervisionView | null }>("/api/lead/supervise").then(r => {
      if (stopped || !r.supervision || r.supervision.state === "ended") return;
      setView(current => current ?? r.supervision);
      setNote(current => current ?? ELSEWHERE);
    }).catch(() => {});
    return () => { stopped = true; };
  }, []);

  // Once a second while a session is open.
  const open = !!view && view.state !== "ended";
  useEffect(() => {
    if (!open && !active) return;
    const timer = setInterval(() => void read(), POLL_MS);
    return () => clearInterval(timer);
  }, [open, active, read]);

  // Leaving the page ends the session (its sound goes with the page); the server would see the line drop anyway.
  useEffect(() => () => {
    const id = activeRef.current;
    teardown();
    if (id) void fetch(`/api/lead/supervise/${encodeURIComponent(id)}/end`, { method: "POST", credentials: "same-origin", keepalive: true,
      headers: { "Content-Type": "application/json" }, body: "{}" }).catch(() => {});
  }, [teardown]);

  const start = useCallback(async (agent: { name: string; interactionId: string }, mode: Mode): Promise<StartResult> => {
    if (starting || audio.current.phone) return { ok: false, words: "Stop listening to the other call first." };
    setStarting(true);
    setNote(null);
    epoch.current++;
    try {
      if (!(await checkMicrophone())) return { ok: false, words: MIC_REFUSED };
      let ctx: AudioContext | null = null;
      try { ctx = new AudioContext(); } catch { /* No meters, the call still plays. */ }
      let started: StartResponse;
      try { started = await request<StartResponse>("/api/lead/supervise", "POST", { interactionId: agent.interactionId, mode }); }
      catch (failure) {
        void ctx?.close().catch(() => {});
        return { ok: false, words: failure instanceof ApiError && failure.code ? refusalWords(failure.code, agent.name, mode) : "Couldn’t start listening. Try again." };
      }
      audio.current.ctx = ctx;
      setActive({ id: started.supervisionId, agentName: agent.name });
      droppedAt.current = null;
      lastCoached.current = mode === "whisper" ? agent.name : null;
      void read();
      try {
        const { createSoftphone } = await import("../console/softphone/index");
        const phone = createSoftphone(started.credential, { audioContext: () => audio.current.ctx });
        audio.current.phone = phone;
        await phone.init(started.credential);
        const live = await phone.attach(started.joinToken);
        audio.current.call = live;
        setCall(live);
        // The leg ending is the server's to say (lead-left); one more read now says it sooner.
        live.on("ended", () => { setCall(null); void read(); });
      } catch {
        epoch.current++;
        teardown();
        setActive(null);
        setView(null);
        void request(`/api/lead/supervise/${encodeURIComponent(started.supervisionId)}/end`, "POST", {}).catch(() => {});
        return { ok: false, words: JOIN_FAILED };
      }
      return { ok: true };
    } finally { setStarting(false); }
  }, [starting, read, teardown]);

  const setMode = useCallback(async (mode: Mode) => {
    const current = viewRef.current;
    if (!current || current.mode === mode) return;
    try { await request(`/api/lead/supervise/${encodeURIComponent(current.id)}/mode`, "POST", { mode }); }
    // CC-32: refused, the toast says why (as Team's refused start does).
    catch (failure) {
      toastFailure(`${KEY_NAMES[mode]} didn’t start`, failure, error => error instanceof ApiError && error.code
        ? refusalWords(error.code, current.agentNames[0] ?? "The agent", mode) : errorMessage(error));
    }
    await read();
  }, [read]);

  const stop = useCallback(async () => {
    const current = viewRef.current;
    epoch.current++;
    teardown();
    setActive(null);
    setNote(null);
    setView(null);
    if (current) await request(`/api/lead/supervise/${encodeURIComponent(current.id)}/end`, "POST", {})
      .catch(failure => toastFailure("Monitoring may not have ended", failure));
  }, [teardown]);

  const dismiss = useCallback(() => { setNote(null); if (viewRef.current?.state === "ended") setView(null); }, []);

  return { view, active, starting, note, call, playing: !!active, start, setMode, stop, dismiss };
}
export type Monitor = ReturnType<typeof useMonitor>;
