import { eq } from "drizzle-orm";
import type twilio from "twilio";
import { logAccess } from "@/lib/admin/access-log";
import { db } from "@/lib/db/client";
import { instanceSettings } from "@/lib/db/schema/ops";
import { FALLBACK_BIN_URL } from "@/lib/driver/twilio/fallback-bin";
import { AttachNotApplied } from "../not-applied";
import { listTwilioNumbers, pointTwilioNumber, targetOf, type CapeWebhooks } from "./numbers";

/**
 * Twilio has no public API that creates a TwiML Bin, so the admin makes both in its console. They stay at Twilio,
 * outside this server's failure domain: Cape only names one.
 */
type Client = ReturnType<typeof twilio>;

export async function readTwilioFallback(): Promise<string | null> {
  const [row] = await db.select({ url: instanceSettings.twilioFallbackUrl }).from(instanceSettings).where(eq(instanceSettings.id, "default"));
  return row?.url ?? null;
}

/**
 * Bin 2 must not be Bin 1 pasted twice: with the hangup Bin as the fallback, every caller during an outage would hear
 * nothing and be hung up on.
 */
export function fallbackUrlProblem(url: string, hangupBinUrl?: string): { code: "fallback_bin_url_invalid" | "fallback_bin_is_hangup_bin"; field: "url" | "hangupBinUrl" } | null {
  if (hangupBinUrl !== undefined && !FALLBACK_BIN_URL.test(hangupBinUrl)) return { code: "fallback_bin_url_invalid", field: "hangupBinUrl" };
  if (!FALLBACK_BIN_URL.test(url)) return { code: "fallback_bin_url_invalid", field: "url" };
  if (hangupBinUrl !== undefined && url.toLowerCase() === hangupBinUrl.toLowerCase()) return { code: "fallback_bin_is_hangup_bin", field: "url" };
  return null;
}

/** Save the Bin URL, with its access-log row in the same transaction. The caller validated it (`fallbackUrlProblem`). */
export async function saveTwilioFallback(actor: { userId: string; req: Request }, url: string): Promise<void> {
  await db.transaction(async tx => {
    const [current] = await tx.select({ url: instanceSettings.twilioFallbackUrl }).from(instanceSettings).where(eq(instanceSettings.id, "default")).for("update");
    await tx.insert(instanceSettings).values({ id: "default", twilioFallbackUrl: url })
      .onConflictDoUpdate({ target: instanceSettings.id, set: { twilioFallbackUrl: url, updatedAt: new Date() } });
    await logAccess(tx, { userId: actor.userId, action: "admin.provider.fallback", subject: "provider:twilio-fallback", req: actor.req,
      detail: { url, previous: current?.url ?? null } });
  });
}

export type FallbackApplied =
  | { e164: string; status: "attached" | "already" }
  | { e164: string; status: "not_pointed_here" }
  | { e164: string; status: "not_applied"; readsBack: string };

/**
 * A number not on the account or not pointed at Cape is left alone and said so. A refused key or Twilio not answering
 * throws, for `twilioRefusal`.
 */
export async function applyTwilioFallback(client: Client, want: CapeWebhooks & { fallbackUrl: string }, ours: string[]): Promise<FallbackApplied[]> {
  const listed = await listTwilioNumbers(client);
  // All at once: an install with hundreds of numbers would want a bounded pool.
  return Promise.all(ours.map(async (e164): Promise<FallbackApplied> => {
    const number = listed.find(n => n.e164 === e164);
    if (!number || targetOf(number, want).kind !== "cape") return { e164, status: "not_pointed_here" };
    try {
      const done = await pointTwilioNumber(client, number, want, false);
      return done.status === "refused" ? { e164, status: "not_pointed_here" } : { e164, status: done.status };
    } catch (error) {
      if (!(error instanceof AttachNotApplied)) throw error;
      return { e164, status: "not_applied", readsBack: error.readsBack };
    }
  }));
}
