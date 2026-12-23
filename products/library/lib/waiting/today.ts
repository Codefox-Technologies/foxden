import { and, eq, isNull } from "drizzle-orm";
import { logAccessDecision } from "@codefox/shared/auth/grants.ts";
import { roomQuestionSubject, type TodayAsk, type TodayEntry, TODAY_MAX } from "@codefox/shared/contracts/today.ts";
import { decideAccess } from "@/lib/access/feed";
import { viewerOf } from "@/lib/auth/require";
import { FOLLOWUPS_MAX, listFollowups } from "@/lib/brain/followup/outcome";
import { getDb } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { waitingFor } from "./read";

/** Only what they are asked to review (`review_asks`), never all they could accept. */
export async function waitingToday({ user }: TodayAsk): Promise<{ items: TodayEntry[]; left: number }> {
  const db = getDb();
  const [person] = await db.select().from(users).where(and(eq(users.id, user), eq(users.kind, "person"), isNull(users.deactivatedAt))).limit(1);
  if (!person || !logAccessDecision(person.id, await decideAccess(person.id))) return { items: [], left: 0 };
  const viewer = viewerOf(person);
  const [reviews, drafts] = await Promise.all([
    waitingFor(db, viewer, { asked: true, limit: TODAY_MAX }),
    listFollowups(db, viewer, { ownerId: person.id, limit: FOLLOWUPS_MAX }),
  ]);
  const base = { at: null, due: null };
  return {
    items: [
      ...reviews.items.map((one): TodayEntry => ({
        ...base, id: one.id, kind: "review", title: one.kind === "page" ? `Review the suggested page ${one.title}` : `Review a suggestion on ${one.title}`,
        detail: `${one.by.name}, ${one.space.name}`, since: one.since.toISOString(), href: one.href,
      })),
      ...drafts.map((one): TodayEntry => ({
        ...base, id: one.id, kind: "follow_up", title: one.question ? `Check the answer drafted for ${one.to.name}` : `Check the follow-up drafted for ${one.to.name}`,
        detail: one.room.name, since: one.createdAt.toISOString(), href: `/rooms/${one.room.id}/activity#${one.question ? `q-${one.question.id}` : `fu-${one.id}`}`,
        // Fennec makes a task of the same question for a room linked to a deal.
        of: one.question ? roomQuestionSubject(one.question.ref) : undefined,
      })),
    ],
    left: reviews.total - reviews.items.length,
  };
}
