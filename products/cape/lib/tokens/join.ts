import { createHash, randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { joinTokens } from "@/lib/db/schema/engine";
import { newId } from "@/lib/ids";

/**
 * A bearer secret: only its hash is stored, and a receipt keeps the hash only once it matches a minted row.
 * Single-use, and bound to the agent session's and the interaction's generations. The token authorises the join
 * decision, which writes the admission row itself before the join is issued.
 */
/**
 * How long a tab closed right after Accept can hold the caller back and show its agent as ringing. Must outlast the
 * console's own Connecting limit (`CONNECT_LIMIT_MS`, 20 s); 5 s more is margin.
 */
const JOIN_TOKEN_TTL_SECONDS = 25;
export const JOIN_TOKEN = /^[A-Za-z0-9_-]{43}$/;

export function joinTokenHash(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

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
