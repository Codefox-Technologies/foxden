import { HOUSE_LOCALE } from "./locale-defaults.ts";
import { WORK_MESSAGES, type WorkMessages } from "./messages/work.ts";

/**
 * Work that outlives the click (what done means for a
 * product, G2): an import, a sync, a render, a transcription, an agent's
 * session. One shared place holds it, so the top bar shows what is running
 * (`BackgroundStatus`) and the bell hears when it ends or fails
 * (`workNotifications`), in every product the same way.
 *
 * The store is module-level, like the toast queue: a product calls
 * `startWork` where the work begins and `finishWork` or `failWork` where it
 * ends, from any component, and one `BackgroundStatus` in the top bar draws
 * it. The pure half (`workSummary`, `workNotifications`) is React-free, so
 * Node's tests read it.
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

/** It has got further, or learnt its total. */
export function updateWork(id: string, change: { done?: number; total?: number; label?: string }): void {
  patch(id, change);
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

/** For tests. */
export function resetWork(): void {
  commit([]);
}

/** A state, like SyncState's, never a status colour: quiet, something running, or a failure to read. */
export type WorkSummary = { state: "idle" | "busy" | "error"; text: string };

/**
 * What the top bar says, quietly: nothing while nothing runs; a failure first,
 * until it is cleared; else what is running, one piece by its label and its
 * progress, several by their count.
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

/** A row for the bell's feed (`NotificationPanel`'s items) when a piece ends. */
export type WorkNotification = {
  id: string;
  createdAt: string;
  readAt: null;
  title: string;
  label: string;
  body: string | null;
  tone: "success" | "danger";
};

/** Every piece that has ended, newest first, as the bell's rows. The product merges them into its feed. */
export function workNotifications(work: readonly WorkItem[], words: WorkMessages = WORK_MESSAGES): WorkNotification[] {
  return work
    .filter((item) => item.state !== "running" && item.endedAt !== undefined)
    .sort((a, b) => b.endedAt! - a.endedAt!)
    .map((item) => {
      const title = item.state === "done" ? words.oneDone(item.label) : words.oneFailed(item.label);
      return { id: `work:${item.id}`, createdAt: new Date(item.endedAt!).toISOString(), readAt: null, title, label: title, body: item.detail ?? null, tone: item.state === "done" ? "success" : "danger" };
    });
}
