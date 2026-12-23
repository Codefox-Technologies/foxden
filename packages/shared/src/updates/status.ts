/**
 * What Settings > Updates and the admin route say, composed over injected reads: a product's route keeps its own
 * auth and session.
 */

import type { BuildStamp } from "./build-stamp.ts";
import { TAG_PATTERN, UPDATER_BUSY, type UpdaterJournal } from "./updater-client.ts";
import type { UpdateCheck } from "./registry-check.ts";

export interface UpdatesStatus {
  check: UpdateCheck;
  stamp: BuildStamp;
  updater: { configured: boolean; journal: UpdaterJournal | null };
  /** Whether the install updates itself. */
  autoUpdate: boolean;
  /** True when this app owns the switch (Arctic's in-app setting); false when the product's `.env` does. */
  autoEditable: boolean;
  /** Where to read what changed in this build, or null when the operator has set none. */
  notesUrl: string | null;
}

/** `RELEASE_NOTES_URL`: an http(s) page about the release, set by an operator or a fork. Null when unset or not a web address. */
export function releaseNotesUrl(env: Record<string, string | undefined>): string | null {
  const raw = env.RELEASE_NOTES_URL?.trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

export interface UpdatesInputs {
  stamp: BuildStamp;
  check: () => Promise<UpdateCheck>;
  configured: boolean;
  journal: () => Promise<UpdaterJournal | null>;
  /** The product's own switch (Arctic). Omitted: the updater's loop (`journal.auto.on`) is the answer, read-only. */
  ownAuto?: boolean;
  notesUrl?: string | null;
}

/**
 * The two halves are independent: a registry outage must not hide the journal, and a down updater must not hide a
 * newer version. Neither read throws.
 */
export async function readUpdatesStatus(i: UpdatesInputs): Promise<UpdatesStatus> {
  const check = await i.check();
  const journal = i.configured ? await i.journal() : null;
  return {
    check,
    stamp: i.stamp,
    updater: { configured: i.configured, journal },
    autoUpdate: i.ownAuto ?? journal?.auto?.on === true,
    autoEditable: i.ownAuto !== undefined,
    notesUrl: i.notesUrl ?? null,
  };
}

export interface Answer {
  status: number;
  body: Record<string, unknown>;
}

/**
 * Validate EVERYTHING before acting. The browser confirms what the server offered and never names a tag, so the
 * check is run again.
 */
export async function answerApply(i: {
  body: unknown;
  configured: boolean;
  check: () => Promise<UpdateCheck>;
  request: (tag: string) => Promise<{ ok: true } | { ok: false; error: string }>;
}): Promise<Answer> {
  const tag = i.body && typeof i.body === "object" ? (i.body as Record<string, unknown>).tag : undefined;
  if (i.body === undefined) return { status: 400, body: { error: "That is not a version this install can run." } };
  if (!i.configured) return { status: 409, body: { error: "One-click update is not enabled on this install." } };
  if (typeof tag !== "string" || !TAG_PATTERN.test(tag)) {
    return { status: 400, body: { error: "That is not a version this install can run." } };
  }
  const check = await i.check();
  if (check.state !== "available" || tag !== check.latest) {
    return { status: 409, body: { error: "That version is no longer the current release; reload the page and try again." } };
  }
  const r = await i.request(tag);
  return r.ok ? { status: 202, body: { ok: true } } : { status: 502, body: { error: r.error } };
}

/** PATCH on a product that owns the switch. Turning it on without the updater would do nothing; off is always allowed. */
export async function answerAutoSwitch(i: {
  body: unknown;
  configured: boolean;
  set: (on: boolean) => Promise<void>;
}): Promise<Answer> {
  const on = i.body && typeof i.body === "object" ? (i.body as { autoUpdate?: unknown }).autoUpdate : undefined;
  if (typeof on !== "boolean") return { status: 400, body: { error: "autoUpdate must be true or false." } };
  if (on && !i.configured) {
    return { status: 409, body: { error: "Automatic updates need the updater. Run `foxden update` once to turn it on." } };
  }
  await i.set(on);
  return { status: 200, body: { autoUpdate: on } };
}

/** The journal says a sequence is in flight. */
export function updaterBusy(journal: UpdaterJournal | null): boolean {
  return !!journal && UPDATER_BUSY.includes(journal.state);
}
