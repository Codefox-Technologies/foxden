import "server-only";

/**
 * In-process realtime event bus, org-scoped.
 *
 * Every server-side mutation (bot webhook, calendar sync, meeting REST edit,
 * rule change, chat command, photo import) publishes a signal here; the
 * `/api/events` SSE route forwards it to that org's connected clients, who
 * refetch the affected slice through the existing authz'd GET path.
 *
 * The signal is payload-LIGHT on purpose — it carries a topic and, for a
 * single-meeting change, that meeting's id, but never any meeting content.
 * Subscribers re-read through `getMeeting`/`listMeetings`/etc., so this bus can
 * never leak data across a tenant boundary (a viewer only receives signals for
 * their own org, and even within it the refetch is authz'd, so a private
 * meeting they can't see returns nothing) and never duplicates the merge logic
 * the client already owns. A meeting id is not sensitive content; the content
 * is what the authz'd refetch gates.
 *
 * In-process is sufficient because the app runs as ONE container (see
 * docker-compose.yml) — every webhook, cron hit, and SSE stream shares
 * this process. If the app is ever scaled to multiple replicas this must move
 * to Postgres LISTEN/NOTIFY; the client's reconciliation poll remains the
 * safety net either way. Keyed on globalThis like the in-memory store
 * (lib/db.ts) so all route bundles + dev HMR reloads share one instance.
 */

/** What changed. The client maps each topic to a refetch of that slice. */
export type RealtimeEvent =
  /** One meeting changed (status, notes, recording, ...). */
  | { topic: "meeting"; id: string }
  /**
   * New transcript segments landed for this meeting. Split out from `meeting`
   * because a live call emits one of these every ~15s and the two deserve
   * opposite handling: a `meeting` signal means "refetch the row", this one
   * means "fetch only what is newer than the cursor you already hold" (see the
   * transcript route). Before the split, every utterance forced a full list
   * refetch AND a full re-download of the whole transcript-so-far.
   *
   * Carries no cursor on purpose. The subscriber already knows its own cursor,
   * and this bus fans out to the whole org — including for meetings the
   * recipient cannot read — so any number attached here would describe a
   * meeting they have no right to observe. The authz'd read is what tells a
   * client what actually changed and how far.
   */
  | { topic: "transcript"; id: string }
  /** An optional extension changed. Content stays behind its authz'd route. */
  | { topic: "extension"; extension: string; id: string }
  /** The meeting list changed in bulk (calendar import, new/removed rows). */
  | { topic: "meetings" }
  /** A calendar connection changed (last-synced, events, auto-join rule). */
  | { topic: "calendar" }
  /** The org's people/photo cache changed. */
  | { topic: "people" }
  /** The glossary or its suggestions changed (a scan finished, a term was accepted). */
  | { topic: "glossary" };

type Listener = (evt: RealtimeEvent) => void;

const globalForLive = globalThis as unknown as {
  __recallLive?: Map<string, Set<Listener>>;
};
const channels: Map<string, Set<Listener>> =
  globalForLive.__recallLive ?? (globalForLive.__recallLive = new Map());

/** Notify everyone connected for this org that something changed. */
export function publish(orgId: string, evt: RealtimeEvent): void {
  const subs = channels.get(orgId);
  if (!subs) return;
  for (const cb of subs) {
    try {
      cb(evt);
    } catch {
      /* one broken stream must not break the rest */
    }
  }
}

/** Subscribe to an org's events; returns the unsubscribe function. */
export function subscribe(orgId: string, cb: Listener): () => void {
  let subs = channels.get(orgId);
  if (!subs) channels.set(orgId, (subs = new Set()));
  subs.add(cb);
  return () => {
    subs.delete(cb);
    // Self-prune the channel when the last viewer for this org disconnects, so
    // the map never accumulates dead org keys.
    if (subs.size === 0) channels.delete(orgId);
  };
}
