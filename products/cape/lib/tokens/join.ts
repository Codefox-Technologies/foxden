import { createHash, randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { joinTokens } from "@/lib/db/schema/engine";
import { newId } from "@/lib/ids";

/**
 * The browser join token (`05` v3 SP-1, OR-2): what an accepted offer hands the
 * console, and the only thing the console passes when it connects to our
 * TwiML App.
 *
 * It is a bearer secret, so only its hash is stored and the receipt of the
 * connect request keeps the hash only once it matches a minted row (rulings
 * 27/28). It is single-use and bound to the agent session generation and the
 * interaction's routing generation it was minted at; the agent-join decision
 * spends it and re-checks both against current state before admitting anyone.
 *
 * `join_tokens` has no admission column (the schema is frozen), so the token
 * authorises the *join decision*, which writes the admission row itself before
 * the join is issued (ADM-2). That is the same order the inbound path uses.
 */
/**
 * Reliability A: 25 s, was 60. Every reader asks only `expires_at > clock_timestamp()` — the join
 * decision (`token_expired`), max wait's unconfirmed-join hold (review EA A1), "connecting" for the agent's state,
 * the transfer picker and the lead's Team view — so this is how long a tab closed right after Accept, with no
 * console left to release it, can hold the caller back and show its agent as ringing. The console gives up
 * Connecting 20 s after the click (`CONNECT_LIMIT_MS`) and releases the accept; 5 s more is margin. Real joins on
 * `cape_dev` (321 on Telnyx, 1–) reached the decision 1.7 s after the accept at the median, 2.3 s at p95,
 * 3.2 s at p99 and 3.7 s at worst.
 */
export const JOIN_TOKEN_TTL_SECONDS = 25;
export const JOIN_TOKEN = /^[A-Za-z0-9_-]{43}$/;

export function joinTokenHash(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Stage 5e (0050): a token names exactly one of an agent session (an agent's accept) or a monitor session (a lead's
 * supervision, `lib/engine/supervise.ts`) — the SQL CHECK refuses both or neither. */
export type JoinTokenArgs = { interactionId: string; mediaSessionId: string; tenantId: string; routingGeneration: number } & (
  | { agentSessionId: string; agentSessionGeneration: number; monitorSessionId?: null; monitorSessionGeneration?: null }
  | { agentSessionId: null; agentSessionGeneration: null; monitorSessionId: string; monitorSessionGeneration: number });

export async function mintJoinToken(args: JoinTokenArgs, writer: DbOrTx): Promise<{ id: string; token: string; expiresAt: Date }> {
  const token = randomBytes(32).toString("base64url");
  const id = newId("jtk");
  const [row] = await writer.insert(joinTokens).values({ id, tokenHash: joinTokenHash(token), ...args,
    expiresAt: sql`clock_timestamp() + ${JOIN_TOKEN_TTL_SECONDS} * interval '1 second'` }).returning({ expiresAt: joinTokens.expiresAt });
  return { id, token, expiresAt: row.expiresAt };
}
