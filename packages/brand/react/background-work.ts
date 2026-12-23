import { HOUSE_LOCALE } from "./locale-defaults.ts";
import { WORK_MESSAGES, type WorkMessages } from "./messages/work.ts";

/**
 * Work that outlives the click. The store is module-level: call `startWork` where the work begins and `finishWork`
 * or `failWork` where it ends, from any component; one `BackgroundStatus` in the top bar draws it.
 */

export type WorkState = "running" | "done" | "failed";

export type WorkItem = {
  /** Stable id; starting the same id again restarts it in place. */
  id: string;
  /** What it is, a noun phrase the product writes: "The Sales import". */
  label: string;
  state: WorkState;
  /** How far it has got, when the product can count it. */
  done?: number;
  total?: number;
  /** Epoch milliseconds. */
  startedAt: number;
  endedAt?: number;
  /** A finished piece's result, or a failure's reason and next step, in plain words. */
  detail?: string;
  /** Where its result is, or where to fix a failure. */
  href?: string;
  /** Runs it again; a failed piece with one offers Try again. */
  retry?: () => void;
};

let items: WorkItem[] = [];
const listeners = new Set<() => void>();
const SERVER: WorkItem[] = [];

function commit(next: WorkItem[]) {
  items = next;
  for (const listener of listeners) listener();
}

function patch(id: string, change: Partial<WorkItem>) {
  if (!items.some((item) => item.id === id)) return;
  commit(items.map((item) => (item.id === id ? { ...item, ...change } : item)));
}

/** Work begins. Returns its id. */
export function startWork(id: string, label: string, options: { total?: number; href?: string } = {}, now: number = Date.now()): string {
  const item: WorkItem = { id, label, state: "running", startedAt: now, ...options };
  commit([...items.filter((other) => other.id !== id), item]);
  return id;
}

/** It ended well. */
export function finishWork(id: string, options: { detail?: string; href?: string } = {}, now: number = Date.now()): void {
  patch(id, { state: "done", endedAt: now, ...options });
}

/** It ended badly: `detail` says what happened and what to do, in plain words. */
export function failWork(id: string, detail: string, options: { retry?: () => void; href?: string } = {}, now: number = Date.now()): void {
  patch(id, { state: "failed", endedAt: now, detail, ...options });
}

/** The person has read it; it leaves the panel (the bell keeps its own record). */
export function dismissWork(id: string): void {
  commit(items.filter((item) => item.id !== id));
}

export function getWork(): readonly WorkItem[] {
  return items;
}

/** The server has no work of its own to draw, so its first render is empty and the client's matches. */
export function getServerWork(): readonly WorkItem[] {
  return SERVER;
}

export function subscribeWork(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** A state, like SyncState's, never a status colour: quiet, something running, or a failure to read. */
export type WorkSummary = { state: "idle" | "busy" | "error"; text: string };

/**
 * Nothing while nothing runs; a failure first, until it is cleared; else one piece by its label and progress,
 * several by their count.
 */
export function workSummary(work: readonly WorkItem[], words: WorkMessages = WORK_MESSAGES, locale: string = HOUSE_LOCALE): WorkSummary {
  const number = (n: number) => n.toLocaleString(locale);
  const failed = work.filter((item) => item.state === "failed");
  if (failed.length) return { state: "error", text: failed.length === 1 ? words.oneFailed(failed[0]!.label) : words.failed(failed.length, number(failed.length)) };
  const running = work.filter((item) => item.state === "running");
  if (!running.length) return { state: "idle", text: "" };
  if (running.length > 1) return { state: "busy", text: words.running(running.length, number(running.length)) };
  const [one] = running;
  const progress = workProgress(one!, words, locale);
  return { state: "busy", text: progress ? `${one!.label}, ${progress}` : one!.label };
}

/** "3 of 12", "12 so far", or nothing when the product does not count it. */
export function workProgress(item: WorkItem, words: WorkMessages = WORK_MESSAGES, locale: string = HOUSE_LOCALE): string {
  if (item.done === undefined) return "";
  const done = item.done.toLocaleString(locale);
  return item.total === undefined ? words.soFar(done) : words.progress(done, item.total.toLocaleString(locale));
}
