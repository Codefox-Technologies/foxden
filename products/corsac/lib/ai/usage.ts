import { lt, sql } from "drizzle-orm";
import type { CompletionRequest, LlmClient } from "@codefox/shared/ai";
import type { DbOrTx } from "@/lib/db/client";
import { aiDailyUsage } from "@/lib/db/schema";
import { playground, PlaygroundRefusalError } from "@/lib/playground";

/**
 * The playground's AI allowance: `PLAYGROUND_AI_DAILY_LIMIT` calls per person
 * per UTC day (lib/playground.ts). Every other install has no allowance and
 * nothing here touches its database.
 *
 * A call is counted when it is about to go out, never before: a document with
 * one signer, which never asks the model anything, costs nothing. The count
 * and the check are one statement (the conditional upsert below), so two calls
 * at once cannot both take the last one.
 */

export class AiDailyLimitError extends PlaygroundRefusalError {}

/** The UTC calendar day of `now`, as Postgres writes a `date`. */
export function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

export function aiLimitMessage(limit: number): string {
  if (limit === 0) return "AI suggestions are turned off on the playground. Everything else still works.";
  const calls = limit === 1 ? "1 AI call" : `${limit} AI calls`;
  return `You have used today's ${calls} on the playground. They come back at midnight UTC; everything else still works.`;
}

/**
 * Take one call from this person's allowance for today, or throw
 * `AiDailyLimitError` when there is none left. A no-op off the playground.
 * A call made for nobody (an ownerless document) has no allowance to take from.
 */
export async function consumeAiCall(
  dbx: DbOrTx,
  userId: string | null,
  now: Date = new Date(),
): Promise<void> {
  const config = playground();
  if (!config) return;
  if (!userId || config.aiDailyLimit <= 0) throw new AiDailyLimitError(aiLimitMessage(config.aiDailyLimit));
  const taken = await dbx
    .insert(aiDailyUsage)
    .values({ userId, day: utcDay(now), calls: 1 })
    .onConflictDoUpdate({
      target: [aiDailyUsage.userId, aiDailyUsage.day],
      set: { calls: sql`${aiDailyUsage.calls} + 1` },
      setWhere: lt(aiDailyUsage.calls, config.aiDailyLimit),
    })
    .returning({ calls: aiDailyUsage.calls });
  if (taken.length === 0) throw new AiDailyLimitError(aiLimitMessage(config.aiDailyLimit));
}

/**
 * This person's client: the same one, with each call naming them to Codefox
 * Admin's gateway (`externalUserId`, their Corsac user id and nothing else, so
 * Admin meters it on them) and, on the playground, taken from their allowance
 * first (`consumeAiCall`). When no backend is configured (nothing would go
 * out), or the call is for nobody off the playground, it is the client unchanged.
 */
export function meteredLlmClient(client: LlmClient, userId: string | null, dbx: DbOrTx): LlmClient {
  const metered = playground() !== null;
  if (!client.configured || (!metered && !userId)) return client;
  const named = <R extends CompletionRequest>(request: R): R => (userId ? { ...request, externalUserId: userId } : request);
  return {
    configured: client.configured,
    provider: client.provider,
    async complete(request) {
      if (metered) await consumeAiCall(dbx, userId);
      return client.complete(named(request));
    },
    async completeDetailed(request) {
      if (metered) await consumeAiCall(dbx, userId);
      return client.completeDetailed(named(request));
    },
  };
}

/** Forget the days that can no longer refuse anything: everything before yesterday (UTC). */
export async function purgeOldAiUsage(dbx: DbOrTx, now: Date = new Date()): Promise<number> {
  const yesterday = utcDay(new Date(now.getTime() - 86400e3));
  const gone = await dbx
    .delete(aiDailyUsage)
    .where(lt(aiDailyUsage.day, yesterday))
    .returning({ userId: aiDailyUsage.userId });
  return gone.length;
}
