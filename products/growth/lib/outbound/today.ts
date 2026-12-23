import { and, eq } from "drizzle-orm";
import { logAccessDecision } from "@codefox/shared/auth/grants.ts";
import type { TodayAsk, TodayEntry } from "@codefox/shared/contracts/today.ts";
import { decideAccess } from "@/lib/access/feed";
import { getDb } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { listCallsWaiting, listTasks, type TodayCard } from "./tasks";

const HREF = "/outreach#by-hand";

const titleOf = ({ kind, action, person }: TodayCard) =>
  kind === "task" ? `Outreach task for ${person.name}` : action === "message" ? `Message ${person.name} on LinkedIn` : `Connect with ${person.name} on LinkedIn`;

/**
 * A card is due on the last day its step allows; a call has none. Cape's own answer holds missed calls and callbacks,
 * never the people on a call list, so a call step is listed here alone.
 */
export async function outreachToday({ user, day }: TodayAsk): Promise<{ items: TodayEntry[] }> {
  const db = getDb();
  const [person] = await db.select({ id: users.id }).from(users).where(and(eq(users.id, user), eq(users.kind, "person"))).limit(1);
  if (!person || !logAccessDecision(person.id, await decideAccess(person.id))) return { items: [] };
  const [cards, calls] = await Promise.all([listTasks(db, { ownerId: person.id }), listCallsWaiting(db, { ownerId: person.id })]);
  return {
    items: [
      ...cards.map((card): TodayEntry => {
        const last = card.dueBy.toISOString().slice(0, 10);
        return {
          id: card.stepRowId, kind: card.kind === "task" ? "task" : "message", title: titleOf(card),
          detail: card.kind === "task" ? card.text || card.sequence.name : card.sequence.name, at: null, href: HREF,
          ...(last <= day.date ? { due: last } : { due: null, since: card.dueAt.toISOString() }),
        };
      }),
      ...calls.map((call): TodayEntry => ({
        id: call.stepRowId, kind: "call", title: `Call ${call.person.name}`, detail: call.person.company ?? call.sequence.name,
        at: null, due: null, since: call.since.toISOString(), href: HREF,
      })),
    ],
  };
}
