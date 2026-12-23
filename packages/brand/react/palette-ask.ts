/**
 * The assistant's conversation: one per page load, kept outside React so an answer goes on while the palette is
 * closed. It is kept in this tab's session storage and nowhere else, so another tab, another app and another
 * person never see it. A change is confirmed by its id alone, which Admin runs once, so nothing kept here could
 * run anything by being read back, sent again or altered.
 */
import type { AppId } from "../../shared/src/contracts/events.ts";
import { recordAt, sharedPath, type SuiteRecord } from "../../shared/src/apps/records.ts";
import { paletteStream, parseCard, record, records, type AskRecord, type ChangeCard, type PaletteError, type PaletteResult, type WarmAnswer } from "./palette-codefox.ts";
import { safeLocal, safeSession } from "./storage.ts";

export type AskStep = { id: number; label: string; state: "running" | "done" | "failed" };
/** `unsure`: the click was sent and no answer came back. Admin is asked how it went; it is never run again. */
export type CardState = "waiting" | "running" | "done" | "failed" | "declined" | "gone" | "unsure";
/** Why an answer did not come, as a kind: the view has the sentence. */
export type NoteReason = "stopped" | "off" | "limit" | "failed" | PaletteError["kind"];

export type AskEntry = { id: number } & (
  | { kind: "question"; text: string }
  | { kind: "steps"; steps: AskStep[] }
  | { kind: "answer"; text: string; records: AskRecord[] }
  | { kind: "card"; card: ChangeCard; state: CardState; message?: string; record?: AskRecord }
  | { kind: "note"; reason: NoteReason; href?: string }
);

/** The page behind the palette, as it is told to the assistant. */
export type SharedPage = { app: AppId; path: string; title: string; record: SuiteRecord | null };

export type AskState = {
  /** Whether there is an assistant here: unknown until Admin's warm answer. */
  status: "unknown" | "ready" | "off" | "unreachable";
  entries: readonly AskEntry[];
  /** Asked before `status` was known. */
  queued: string | null;
  busy: boolean;
  /** A confirmed change is on its way: it cannot be stopped, only waited for. */
  changing: boolean;
  /** Whether the open page is told to the assistant. */
  sharing: boolean;
};

/** A question reads as one for the assistant with three or more words or a trailing "?". */
export function asksFirst(query: string): boolean {
  const q = query.trim();
  return q.endsWith("?") || q.split(/\s+/).filter(Boolean).length >= 3;
}

/** What one question may hold: Admin keeps this much of a turn. */
export const QUESTION_MAX = 4_000;
const KEPT_KEY = "fx:ask:1";
const SHARE_KEY = "fx:ask-share";
const ENTRIES_KEPT = 60;
const CHARS_KEPT = 200_000;
/** What goes back with a question: enough to follow on, well inside Admin's limit on a request. */
const TURNS_SENT = 20;
const CHARS_SENT = 40_000;

let state: AskState = { status: "unknown", entries: [], queued: null, busy: false, changing: false, sharing: safeLocal.get(SHARE_KEY) !== "off" };
let config: { adminOrigin: string | null; app: AppId | null } = { adminOrigin: null, app: null };
let who = "";
let running: AbortController | null = null;
let nextId = 1;
let asking = false;
const listeners = new Set<() => void>();

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

function set(next: Partial<AskState>, keep = true): void {
  state = { ...state, ...next };
  if (keep && who) save();
  for (const listener of listeners) listener();
}
const add = (...entries: Array<AskEntry extends infer E ? (E extends AskEntry ? Omit<E, "id"> : never) : never>): void =>
  set({ entries: [...state.entries, ...entries.map((entry) => ({ ...entry, id: nextId++ }) as AskEntry)] });
const change = (id: number, next: (entry: AskEntry) => AskEntry, keep = true): void => set({ entries: state.entries.map((entry) => (entry.id === id ? next(entry) : entry)) }, keep);

function save(): void {
  let entries = state.entries.slice(-ENTRIES_KEPT);
  let kept = JSON.stringify({ who, entries });
  while (kept.length > CHARS_KEPT && entries.length > 1) {
    entries = entries.slice(Math.ceil(entries.length / 4));
    kept = JSON.stringify({ who, entries });
  }
  if (entries.length) safeSession.set(KEPT_KEY, kept);
  else safeSession.remove(KEPT_KEY);
}

/** The conversation this tab kept for this person. Anything still running when the page went is no longer. */
function load(): AskEntry[] {
  try {
    const kept: unknown = JSON.parse(safeSession.get(KEPT_KEY) ?? "null");
    if (!isObject(kept) || kept.who !== who || !Array.isArray(kept.entries)) return [];
    return (kept.entries as AskEntry[]).flatMap((entry): AskEntry[] => {
      if (!isObject(entry) || typeof entry.id !== "number") return [];
      if (entry.kind === "steps") return [{ ...entry, steps: entry.steps.map((s) => (s.state === "running" ? { ...s, state: "failed" } : s)) }];
      if (entry.kind === "card" && entry.state === "running") return [{ ...entry, state: "unsure" }];
      return [entry];
    });
  } catch {
    return [];
  }
}

export const askState = (): AskState => state;
export function onAsk(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Where Admin is (null in a product that runs without one) and which app this is. `SuiteKeys` says it on every render that changes it. */
export function setAssistant(next: { adminOrigin: string | null; app: AppId | null }): void {
  config = next;
}

/** Admin's warm answer. It also says who is signed in: somebody else's conversation in this tab is dropped unseen. */
export function heardWarm(answer: PaletteResult<WarmAnswer>): void {
  // No answer changes nothing already known, so one lost request does not take a conversation away.
  if (!answer.ok && answer.error.kind !== "signed_out" && answer.error.kind !== "no_app_access") {
    // With no Admin there is nobody to reach, and so no assistant: said as that, not as a lost connection.
    if (state.status === "unknown" || state.status === "unreachable") set({ status: config.adminOrigin === null ? "off" : "unreachable" }, false);
  } else if (!answer.ok || !answer.data.ask) set({ status: "off" }, false);
  else {
    if (answer.data.who !== who) {
      running?.abort();
      who = answer.data.who;
      const entries = load();
      nextId = Math.max(0, ...entries.map((entry) => entry.id)) + 1;
      set({ entries, busy: false, changing: false });
      for (const entry of entries) if (entry.kind === "card" && entry.state === "unsure") void look(entry.id);
    }
    set({ status: "ready" }, false);
  }
  const { queued } = state;
  if (!queued || state.status === "unknown") return;
  set({ queued: null }, false);
  if (state.status === "ready") ask(queued);
  else add({ kind: "question", text: queued }, { kind: "note", reason: state.status === "off" ? "off" : "network" });
}

/** Whether the palette was last closed on the assistant (⌘K reopens it there); a reload starts on the list. */
export const recallAsking = (): boolean => asking;
export const rememberAsking = (value: boolean): void => {
  asking = value;
};

/** The page behind the palette: its app, its address without what does not name it, its own heading. */
export function openPage(): SharedPage | null {
  const { app } = config;
  if (!app || typeof window === "undefined") return null;
  const at = `${window.location.pathname}${window.location.search}`;
  const title = document.querySelector("main h1, h1")?.textContent?.trim() || document.title;
  return { app, path: sharedPath(app, at), title: title.replace(/\s+/g, " ").slice(0, 160), record: recordAt(app, at) };
}

export function setSharing(sharing: boolean): void {
  if (sharing) safeLocal.remove(SHARE_KEY);
  else safeLocal.set(SHARE_KEY, "off");
  set({ sharing }, false);
}

export function ask(question: string): void {
  const text = question.trim().slice(0, QUESTION_MAX);
  if (!text || state.busy) return;
  if (state.status === "unknown") return set({ queued: text }, false);
  add({ kind: "question", text });
  void send();
}

/** Asks the last question again, after an answer that did not come. */
export function retry(): void {
  if (state.busy || state.entries.at(-1)?.kind !== "note") return;
  const at = state.entries.map((entry) => entry.kind).lastIndexOf("question");
  if (at < 0) return;
  // The steps and the note of the attempt go; anything it had already said or proposed stays.
  set({ entries: state.entries.filter((entry, i) => i <= at || entry.kind === "card" || entry.kind === "answer") });
  void send();
}

/** Stops the answer here and on the server. A change already confirmed is not stopped. */
export function stop(): void {
  if (!running || state.changing) return;
  running.abort();
  running = null;
  endSteps();
  set({ busy: false }, false);
  add({ kind: "note", reason: "stopped" });
}

/** Starts again: nothing of the conversation is left in this tab. */
export function reset(): void {
  if (state.changing) return;
  running?.abort();
  running = null;
  set({ entries: [], queued: null, busy: false });
}

/** The click on a card. The state moves first, so a second click finds nothing to do; Admin would run it once anyway. */
export function confirmChange(id: number): void {
  const entry = state.entries.find((e) => e.id === id);
  if (entry?.kind !== "card" || entry.state !== "waiting" || state.busy) return;
  change(id, (e) => ({ ...e, state: "running" }) as AskEntry);
  void send(id);
}

export function declineChange(id: number): void {
  const entry = state.entries.find((e) => e.id === id);
  if (entry?.kind === "card" && entry.state === "waiting") change(id, (e) => ({ ...e, state: "declined" }) as AskEntry);
}

/** How a change went whose answer never arrived. Admin only reports: this runs nothing. */
export async function look(id: number, tries = 4): Promise<void> {
  const entry = state.entries.find((e) => e.id === id);
  if (entry?.kind !== "card" || entry.state !== "unsure") return;
  let again = false;
  await paletteStream(config.adminOrigin ?? "", { op: "ask", messages: [], confirm: { id: entry.card.id, look: true } }, (line) => {
    const event = parseEvent(line);
    if (event?.type !== "change" || event.id !== entry.card.id) return;
    if (event.state === "running") again = true;
    else settle(id, event);
  });
  if (again && tries > 0) setTimeout(() => void look(id, tries - 1), 2_000);
}

type ChangeEvent = { type: "change"; id: string; state: "waiting" | "running" | "done" | "gone"; ok: boolean; message?: string; record?: AskRecord };
export type AskEvent =
  | ({ type: "step" } & AskStep)
  | ChangeEvent
  | { type: "answer"; text: string; records: AskRecord[] }
  | { type: "card"; card: ChangeCard }
  | { type: "error"; reason: NoteReason }
  | { type: "done" };

/** One line of the answer, or null when it is not a shape this client knows. */
export function parseEvent(line: string): AskEvent | null {
  let e: unknown;
  try {
    e = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isObject(e)) return null;
  switch (e.type) {
    case "step":
      return typeof e.id === "number" && str(e.label) ? { type: "step", id: e.id, label: str(e.label), state: e.state === "done" || e.state === "failed" ? e.state : "running" } : null;
    case "answer":
      return str(e.text) ? { type: "answer", text: str(e.text), records: records(e.records) } : null;
    case "error":
      return { type: "error", reason: e.error === "limit" ? "limit" : e.error === "unavailable" ? "off" : "failed" };
    case "done":
      return { type: "done" };
    case "change": {
      const state = (["waiting", "running", "done", "gone"] as const).find((s) => s === e.state);
      const outcome = isObject(e.outcome) ? e.outcome : {};
      const made = record(outcome.record);
      return state && str(e.id) ? { type: "change", id: str(e.id), state, ok: outcome.ok === true, ...(str(outcome.message) ? { message: str(outcome.message) } : {}), ...(made ? { record: made } : {}) } : null;
    }
    case "card": {
      const card = parseCard(e.card);
      return card && { type: "card", card };
    }
    default:
      return null;
  }
}

/** The conversation as turns. A card is said as what became of it, so the model knows without being told by the person. */
type Turn = { role: "user" | "assistant"; content: string };
function turns(): Turn[] {
  const became: Record<CardState, string> = {
    waiting: "They have not decided yet.",
    running: "They confirmed it.",
    done: "They confirmed it and it ran.",
    failed: "They confirmed it and it did not succeed.",
    declined: "They decided against it.",
    gone: "It expired and did not run.",
    unsure: "They confirmed it, and it is not known whether it ran.",
  };
  const said = state.entries.flatMap((entry): Turn[] => {
    if (entry.kind === "question") return [{ role: "user", content: entry.text }];
    if (entry.kind === "answer") return [{ role: "assistant", content: entry.text.slice(0, QUESTION_MAX) }];
    // Said, so the next question is not read together with one the person stopped or never got answered.
    if (entry.kind === "note") return [{ role: "assistant", content: entry.reason === "stopped" ? "(The person stopped this answer. Leave that question, unless they ask it again.)" : "(No answer came.)" }];
    if (entry.kind !== "card") return [];
    const about = [...entry.card.records.map((r) => r.label), ...entry.card.fields.map((f) => `${f.label}: ${f.value}`)].join("; ").slice(0, 1_500);
    return [{ role: "assistant", content: `(A card was shown to the person: ${entry.card.title}, in ${entry.card.appName}. ${about}. ${became[entry.state]})` }];
  });
  const out: Turn[] = [];
  let room = CHARS_SENT;
  for (const turn of said.slice(-TURNS_SENT).reverse()) {
    room -= turn.content.length;
    if (room < 0) break;
    out.unshift(turn);
  }
  return out;
}

function settle(id: number, event: ChangeEvent): void {
  const next: CardState = event.state === "done" ? (event.ok ? "done" : "failed") : event.state === "running" ? "unsure" : event.state;
  change(id, (e) => ({ ...e, state: next, ...(event.message ? { message: event.message } : {}), ...(event.record ? { record: event.record } : {}) }) as AskEntry);
}

function endSteps(): void {
  const entries = state.entries.map((entry): AskEntry =>
    entry.kind === "steps" && entry.steps.some((s) => s.state === "running") ? { ...entry, steps: entry.steps.map((s) => (s.state === "running" ? { ...s, state: "failed" } : s)) } : entry,
  );
  set({ entries });
}

async function send(confirming?: number): Promise<void> {
  const mine = (running = new AbortController());
  const card = confirming === undefined ? null : state.entries.find((e) => e.id === confirming);
  set({ busy: true, changing: card !== null }, false);
  const page = state.sharing ? openPage() : null;
  let steps: number | null = null;
  let answered = false;
  const hear = (line: string) => {
    if (running !== mine) return;
    const event = parseEvent(line);
    if (event?.type === "step") {
      const { type: _type, ...step } = event;
      if (steps === null) {
        steps = nextId;
        add({ kind: "steps", steps: [step] });
      } else change(steps, (e) => (e.kind === "steps" ? { ...e, steps: e.steps.some((s) => s.id === step.id) ? e.steps.map((s) => (s.id === step.id ? step : s)) : [...e.steps, step] } : e), false);
    } else if (event?.type === "change" && confirming !== undefined) {
      settle(confirming, event);
      set({ changing: false }, false);
      answered = true;
    } else if (event?.type === "answer") {
      add({ kind: "answer", text: event.text, records: event.records });
      answered = true;
    } else if (event?.type === "card") {
      add({ kind: "card", card: event.card, state: "waiting" });
      answered = true;
    } else if (event?.type === "error") {
      add({ kind: "note", reason: event.reason });
      answered = true;
    }
  };
  const result = await paletteStream(
    config.adminOrigin ?? "",
    {
      op: "ask",
      messages: turns(),
      zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      ...(page ? { page: { app: page.app, path: page.path, title: page.title } } : {}),
      ...(card?.kind === "card" ? { confirm: { id: card.card.id } } : {}),
    },
    hear,
    mine.signal,
  );
  if (running !== mine) return;
  running = null;
  endSteps();
  const unheard = confirming !== undefined && state.entries.some((e) => e.id === confirming && e.kind === "card" && e.state === "running");
  if (unheard) {
    // A refusal at the door ran nothing, so the card is offered again; anything else may have, so Admin is asked.
    const refused = !result.ok && result.error.kind !== "network" && result.error.kind !== "failed";
    change(confirming!, (e) => ({ ...e, state: refused ? "waiting" : "unsure" }) as AskEntry);
  }
  set({ busy: false, changing: false }, false);
  if (!result.ok) add({ kind: "note", reason: result.error.kind, ...(result.error.signIn ? { href: result.error.signIn } : {}) });
  else if (!answered) add({ kind: "note", reason: "network" });
  if (unheard) void look(confirming!);
}
