import { and, eq } from "drizzle-orm";
import { mentions, replies } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { saveIdea } from "@/lib/listening/ideas";
import type { SeedCtx } from "./ctx";

/** Made once: a second run finds both and changes nothing. */
const MIN = 60_000;

export async function seedListeningIdeas({ db, tamsin, now }: SeedCtx): Promise<void> {
  const find = async (remoteId: string) => (await db.select().from(mentions).where(and(eq(mentions.source, "own"), eq(mentions.remoteId, remoteId))).limit(1))[0] ?? null;

  const jo = await find("at://did:plc:jo-marsh.example/app.bsky.feed.post/3lseed6");
  if (jo && !jo.ideaAt) {
    const saved = await saveIdea(db, tamsin, jo.id, { note: "Customers love the stool: worth a post of its own." }, now);
    if ("error" in saved) throw new Error(`Listening ideas, the stool: ${saved.error}`);
  }

  const maria = await find("at://did:plc:maria-santos.example/app.bsky.feed.post/3lseed1");
  const requestId = "seed-suggest-maria-lead-time";
  if (maria?.accountId && maria.status === "open") {
    const [has] = await db.select({ id: replies.id }).from(replies).where(and(eq(replies.createdBy, tamsin.id), eq(replies.requestId, requestId))).limit(1);
    if (!has) {
      await db.insert(replies).values({
        id: newId("rpl"),
        mentionId: maria.id,
        accountId: maria.accountId,
        text: "Thanks, Maria. Long-span shelving is running at [lead time] just now. Send us your trade counter plan and we will hold a January fitting slot for you.",
        createdBy: tamsin.id,
        suggestedByAi: true,
        requestId,
        createdAt: new Date(now.getTime() - 20 * MIN),
        updatedAt: new Date(now.getTime() - 20 * MIN),
      });
    }
  }
}
