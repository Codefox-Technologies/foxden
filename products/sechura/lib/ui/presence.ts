"use client";

import { useEffect, useId, useState, useSyncExternalStore } from "react";
import type { Id } from "@/lib/core/types";
import { PRESENCE_HEARTBEAT_MS, type PresencePerson, type PresenceSnapshot, type PresenceStateT } from "@/lib/live/presence-shape";
import { liveStream, onLivePresence, onLiveStream, useLive } from "./live";

/**
 * The browser half; lib/live/presence.ts is the server's. The merged state of `usePresenceSlot` goes to
 * the page's live stream at once when it changes and every PRESENCE_HEARTBEAT_MS while it holds anything.
 * Kept only in memory.
 */
type Part = Partial<PresenceStateT>;
const KEYS = ["board", "view", "record", "editing", "dragging", "writing"] as const;
const EMPTY: PresenceSnapshot = { board: null, record: null, people: [] };

const parts = new Map<string, { part: Part; at: number }>();
let snapshot: PresenceSnapshot = EMPTY;
const readers = new Set<() => void>();
let lastSent = "";
let sentTo: string | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let wired = false;
let tick = 0;

/** For each key, the value of the part that set it last. */
export function mergeParts(list: ReadonlyArray<{ part: Part; at: number }>): PresenceStateT {
  const out: PresenceStateT = {};
  const at: Partial<Record<(typeof KEYS)[number], number>> = {};
  for (const { part, at: when } of list) {
    for (const k of KEYS) {
      const v = part[k];
      if (v === undefined || v === null) continue;
      if ((at[k] ?? -1) > when) continue;
      (out as Record<string, unknown>)[k] = v;
      at[k] = when;
    }
  }
  if (!out.board) delete out.view;
  return out;
}

function send(force = false) {
  const stream = liveStream();
  if (!stream) return;
  const state = mergeParts([...parts.values()]);
  const body = JSON.stringify(state);
  // An empty state is sent once (to say "nothing now"), and a stream that never held anything sends nothing.
  if (!force && body === lastSent && sentTo === stream) return;
  if (body === "{}" && (lastSent === "" || lastSent === "{}") && sentTo === stream) return;
  lastSent = body;
  sentTo = stream;
  void fetch("/api/live/presence", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ stream, state }), keepalive: true }).catch(() => {});
}

function later() {
  if (timer) return;
  timer = setTimeout(() => { timer = null; send(); }, 80);
}

function wire() {
  if (wired || typeof window === "undefined") return;
  wired = true;
  onLiveStream((stream) => {
    // A new stream knows nothing of this page yet; a closed one takes everything it was told with it.
    if (stream) { sentTo = null; lastSent = ""; send(true); }
    else setSnapshot(EMPTY);
  });
  onLivePresence((d) => setSnapshot(d as PresenceSnapshot));
  // Idle while nothing is said.
  setInterval(() => { if (parts.size && lastSent !== "{}") send(true); }, PRESENCE_HEARTBEAT_MS);
}

function setSnapshot(next: PresenceSnapshot) {
  snapshot = next && Array.isArray(next.people) ? next : EMPTY;
  for (const r of readers) r();
}

function subscribe(fn: () => void) {
  readers.add(fn);
  return () => { readers.delete(fn); };
}

/** null: nothing. The stream is held open while any part is. */
export function usePresenceSlot(part: Part | null): void {
  const id = useId();
  useLive({});
  const key = part ? JSON.stringify(part) : "";
  useEffect(() => {
    wire();
    if (!key) { if (parts.delete(id)) later(); return; }
    parts.set(id, { part: JSON.parse(key) as Part, at: ++tick });
    later();
  }, [id, key]);
  useEffect(() => () => { if (parts.delete(id)) later(); }, [id]);
}

export function usePresence(): PresenceSnapshot {
  useEffect(wire, []);
  return useSyncExternalStore(subscribe, () => snapshot, () => EMPTY);
}

/** In the order they arrived. */
export function useBoardPresence(boardId: Id): PresencePerson[] {
  const s = usePresence();
  return s.board === boardId ? s.people.filter((p) => p.onBoard) : NONE;
}

/** And who of them is writing an update on it. */
export function useRecordPresence(recordId: Id): { here: PresencePerson[]; writing: PresencePerson[] } {
  const s = usePresence();
  if (s.record !== recordId) return NO_ONE;
  const here = s.people.filter((p) => p.here);
  const writing = s.people.filter((p) => p.writing);
  return here.length || writing.length ? { here, writing } : NO_ONE;
}

const NONE: PresencePerson[] = [];
const NO_ONE = { here: NONE, writing: NONE };

/** Record, then field id (or "title"), to people. One map per frame. */
export type Editors = ReadonlyMap<Id, ReadonlyMap<string, readonly PresencePerson[]>>;
const editorsOf = new WeakMap<PresenceSnapshot, Editors>();
export function editorsIn(s: PresenceSnapshot): Editors {
  let m = editorsOf.get(s);
  if (m) return m;
  const out = new Map<Id, Map<string, PresencePerson[]>>();
  for (const p of s.people) for (const e of p.editing ?? []) {
    const byField = out.get(e.record) ?? new Map<string, PresencePerson[]>();
    byField.set(e.field, [...(byField.get(e.field) ?? []), p]);
    out.set(e.record, byField);
  }
  m = out;
  editorsOf.set(s, m);
  return m;
}
export function useFieldEditors(record: Id, field: Id): readonly PresencePerson[] | undefined {
  return useSyncExternalStore(subscribe, () => editorsIn(snapshot).get(record)?.get(field), () => undefined);
}

const draggersOf = new WeakMap<PresenceSnapshot, Map<Id, PresencePerson>>();
function draggersIn(s: PresenceSnapshot): Map<Id, PresencePerson> {
  let m = draggersOf.get(s);
  if (m) return m;
  m = new Map();
  for (const p of s.people) for (const r of p.dragging ?? []) if (!m.has(r)) m.set(r, p);
  draggersOf.set(s, m);
  return m;
}
/** null: nobody. Only cards whose answer changes re-render. */
export function useDraggedBy(recordId: Id): PresencePerson | null {
  useEffect(wire, []);
  return useSyncExternalStore(subscribe, () => draggersIn(snapshot).get(recordId) ?? null, () => null);
}

/**
 * While there are words in the box; stops once they have been still for a few seconds, or are emptied or
 * sent.
 */
export function useWritingPresence(recordId: Id | null, text: string): void {
  const [writing, setWriting] = useState(false);
  useEffect(() => {
    if (!recordId || !text.trim()) { setWriting(false); return; }
    setWriting(true);
    const t = setTimeout(() => setWriting(false), WRITING_QUIET_MS);
    return () => clearTimeout(t);
  }, [recordId, text]);
  usePresenceSlot(writing && recordId ? { writing: recordId } : null);
}
const WRITING_QUIET_MS = 6_000;
