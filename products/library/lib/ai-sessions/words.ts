import type { RevertOutcome } from "@/lib/db/schema/ai-sessions";

/**
 * How a revert's outcome for one page reads, on the session's page, in a toast and
 * over MCP. Two tenses: `would` before anyone reverts (a dry run), `did` after.
 */
export const REVERT_WORDS: Record<RevertOutcome, { would: string; did: string }> = {
  reverted: { would: "Goes back to how it was before the session.", did: "Back to how it was before the session." },
  merged: { would: "The session's changes are taken out; later changes by others stay.", did: "The session's changes were taken out; later changes by others stayed." },
  trashed: { would: "The session made it: it goes to the trash.", did: "The session made it: it is in the trash." },
  unchanged: { would: "Nothing to undo: it already reads as it did before the session.", did: "Nothing to undo: it already read as it did before the session." },
  conflict: { would: "Someone has changed it since, in the same place: it stays as it is, for a person to decide.", did: "Left as it is: someone changed it since, in the same place. Compare and decide." },
  clash: { would: "Live edits on it are waiting to be resolved: try again once they are.", did: "Not reverted yet: live edits on it are waiting to be resolved. Try again once they are." },
  "read-only": { would: "You can read it but not edit it, so a revert leaves it.", did: "Left: you can read it but not edit it." },
  purged: { would: "The file it had before was purged, so there is nothing to go back to.", did: "Left: the file it had before was purged." },
  "in-trash": { would: "It is in the trash: restore it first to revert it.", did: "Left: it is in the trash." },
  "no-earlier": { would: "No version from before the session is kept here, so there is nothing to go back to.", did: "Left: no version from before the session is kept here." },
};

/** Outcomes a later revert may still change: worth trying again. */
export const RETRYABLE: ReadonlySet<RevertOutcome> = new Set(["clash"]);

/** Outcomes that changed the page. */
export const APPLIED: ReadonlySet<RevertOutcome> = new Set(["reverted", "merged", "trashed"]);

/** Where a session's own page is: its id, which may hold a ":" or an "@", made safe for a path. */
export const sessionHref = (sessionId: string) => `/ai-sessions/${encodeURIComponent(sessionId)}`;
