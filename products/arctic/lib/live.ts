import "server-only";

/**
 * A signal carries a topic and at most a meeting's id, never any content: subscribers read again through the
 * authorized routes, so this bus can never leak across a tenant or to someone who may not see a meeting.
 * In-process, because the app runs as one container; with several it must move to Postgres LISTEN/NOTIFY. On
 * globalThis so all route bundles share it.
 */

export type RealtimeEvent =
  | { topic: "meeting"; id: string }
  /**
   * Apart from `meeting`, because a live call sends one every ~15s and it means "fetch only what is newer than
   * your cursor". It never carries a cursor: it also reaches people who may not read this meeting.
   */
  | { topic: "transcript"; id: string }
  | { topic: "meetings" }
  | { topic: "calendar" }
  | { topic: "people" }
  | { topic: "glossary" };

type Listener = (evt: RealtimeEvent) => void;

const globalForLive = globalThis as unknown as {
  __recallLive?: Map<string, Set<Listener>>;
};
const channels: Map<string, Set<Listener>> =
  globalForLive.__recallLive ?? (globalForLive.__recallLive = new Map());

export function publish(orgId: string, evt: RealtimeEvent): void {
  const subs = channels.get(orgId);
  if (!subs) return;
  for (const cb of subs) {
    try {
      cb(evt);
    } catch {
      /* One broken stream must not break the rest. */
    }
  }
}

export function subscribe(orgId: string, cb: Listener): () => void {
  let subs = channels.get(orgId);
  if (!subs) channels.set(orgId, (subs = new Set()));
  subs.add(cb);
  return () => {
    subs.delete(cb);
    // The map never keeps dead org keys.
    if (subs.size === 0) channels.delete(orgId);
  };
}
