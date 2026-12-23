import { and, eq, inArray } from "drizzle-orm";
import type { HandOverAnswer, Holdings } from "@codefox/shared/contracts/hand-over.ts";
import { removals } from "@/lib/access/feed";
import { db } from "@/lib/db/client";
import { callbacks, users } from "@/lib/db/schema";
import { reassignCallbacksCall } from "@/lib/voice/inbound";

/**
 * The reassign is a lead's decision, so it runs in the name of the Owner who asked when they can manage Cape or lead a team here;
 * otherwise the call-backs are left and the answer says why. No customer is called or told.
 */

const CHUNK = 200;

async function person(userId: string) {
  const [row] = await db
    .select({ id: users.id, role: users.role, teamLead: users.teamLead, deactivatedAt: users.deactivatedAt })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return row ?? null;
}

async function openCallbacks(userId: string): Promise<string[]> {
  const rows = await db
    .select({ id: callbacks.id })
    .from(callbacks)
    .where(and(eq(callbacks.ownerKind, "user"), eq(callbacks.ownerUserId, userId), inArray(callbacks.state, ["pending", "due"])))
    .orderBy(callbacks.id);
  return rows.map((row) => row.id);
}

export async function holdingsOf(userId: string): Promise<Holdings | null> {
  const who = await person(userId);
  if (!who) return null;
  const open = await openCallbacks(userId);
  // Still on though Admin removed them: the last person who can manage Cape, whom the fold keeps.
  const kept = !who.deactivatedAt && ((await removals().catch(() => null))?.has(userId) ?? false);
  return { person: who.deactivatedAt ? "off" : kept ? "kept" : "on", holdings: [{ kind: "callbacks", count: open.length, private: 0, left: null }] };
}

export async function handOver(input: { person: string; to: string; by: string | null }): Promise<HandOverAnswer["moved"] | { error: "unknown_receiver" }> {
  const to = await person(input.to);
  if (!to || to.deactivatedAt) return { error: "unknown_receiver" };
  const open = await openCallbacks(input.person);
  const by = input.by ? await person(input.by) : null;
  if (!by || by.deactivatedAt || !(by.role === "admin" || by.teamLead)) {
    return [{ kind: "callbacks", moved: 0, private: 0, left: open.length, reason: open.length ? "needs_manager" : null }];
  }
  let moved = 0;
  let left = 0;
  for (let at = 0; at < open.length; at += CHUNK) {
    let ids = open.slice(at, at + CHUNK);
    // One being dialled this moment is not moved, and stops its whole chunk: ask again without it, once.
    for (let attempt = 0; attempt < 2 && ids.length; attempt++) {
      const reply = await reassignCallbacksCall({ byUserId: by.id, ids, to: { kind: "user", userId: to.id }, ip: null, userAgent: "Foxden Admin hand-over" });
      if (reply.status === "reassigned") {
        moved += reply.reassigned;
        ids = [];
      } else if (reply.reason === "not_reassignable") {
        const busy = new Set(reply.ids);
        left += ids.filter((id) => busy.has(id)).length;
        ids = ids.filter((id) => !busy.has(id));
      } else if (reply.reason === "unknown_agent") {
        return { error: "unknown_receiver" };
      } else {
        return [{ kind: "callbacks", moved, private: 0, left: open.length - moved, reason: "needs_manager" }];
      }
    }
    left += ids.length;
  }
  return [{ kind: "callbacks", moved, private: 0, left, reason: null }];
}
