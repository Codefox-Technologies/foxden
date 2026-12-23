/**
 * Which AI session a tool call belongs to. A session is what a revert undoes, so it must be one
 * credential's work and nobody else's.
 * - The gateway sends its client's session id in `x-foxden-session`; the first call that carries one
 * records a session derived from the person and the id, so another person sending the same id gets their
 * own.
 * - `start_ai_session` names one the agent passes back as `session_id` (`ownSession`: the same person,
 * organisation and credential).
 * - A call with neither is in the credential's current `ais_` run: writes with no gap longer than
 * `LIBRARY_AI_SESSION_IDLE_MINUTES`. A run nothing has written in is reused however old it is, so reading
 * alone leaves no rows behind.
 */
import { createHash } from "node:crypto";
import { randomId } from "@codefox/shared/ids/index.ts";
import { SUITE_GATEWAY_KEY_REF } from "@codefox/shared/mcp/suite-token.ts";
import { and, desc, eq, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { aiSessions, versions } from "@/lib/db/schema";
import { alphabet } from "@/lib/ids";

const nano = () => randomId(16, alphabet);

/** A new id of the shape 0034 holds: `ais_` for an idle run, `srv_` for a revert. */
export const newSessionRowId = (prefix: "ais" | "srv") => `${prefix}_${nano()}`;

export interface Credential {
  organisationId: string;
  userId: string;
  /** The key's row id, or `foxden_gateway`. */
  keyRef: string;
  client: string;
}

export const GATEWAY_CLIENT = "Foxden";

/** A recorded session's client as a screen names it: a session recorded before the gateway's rename says Foxden too. */
export function clientName(recorded: string): string {
  return recorded === "Codefox" ? GATEWAY_CLIENT : recorded;
}

const NAMED_SHAPE = /^mcs_[0-9A-Za-z]{16}$/;
const HANDLE_SHAPE = /^(?:mcs|ais)_[0-9A-Za-z]{16}$/;

/** Whether `id` is a session of this credential's (the same person, organisation and credential), so its writes may join it. */
export async function ownSession(db: DbOrTx, who: Pick<Credential, "organisationId" | "userId" | "keyRef">, id: string): Promise<boolean> {
  if (!HANDLE_SHAPE.test(id)) return false;
  const [row] = await db
    .select({ organisationId: aiSessions.organisationId, userId: aiSessions.userId, keyRef: aiSessions.keyRef })
    .from(aiSessions)
    .where(eq(aiSessions.id, id));
  return !!row && row.organisationId === who.organisationId && row.userId === who.userId && row.keyRef === who.keyRef;
}

export async function recordNamedSession(db: DbOrTx, id: string, credential: Credential): Promise<void> {
  await db
    .insert(aiSessions)
    .values({ id, organisationId: credential.organisationId, userId: credential.userId, keyRef: credential.keyRef, client: credential.client, kind: "named" })
    .onConflictDoNothing();
}

/** An `mcs_` id derived from `parts`: the same parts give the same id, and any other parts another. */
export function derivedSessionId(parts: readonly string[]): string {
  const digest = createHash("sha256").update(JSON.stringify(parts)).digest();
  let tail = "";
  for (let i = 0; i < 16; i++) tail += alphabet[digest[i]! % alphabet.length];
  return `mcs_${tail}`;
}

/** A session id as a header carries one (visible ASCII, the transport's rule), at a length worth keeping. */
const RELAYED_SHAPE = /^[\x21-\x7E]{1,128}$/;

/**
 * Null when this call is not one: only the gateway's credential relays, and Library's own `mcs_` ids keep
 * their rule (`ownSession`) whoever sends them.
 */
function relayedSession(credential: Credential, sent: string): string | null {
  if (credential.keyRef !== SUITE_GATEWAY_KEY_REF || NAMED_SHAPE.test(sent) || !RELAYED_SHAPE.test(sent)) return null;
  return derivedSessionId([credential.organisationId, credential.userId, credential.keyRef, "relayed", sent]);
}

export async function sessionForCall(db: DbOrTx, credential: Credential, sent: string | null, idleMs: number, now = new Date()): Promise<string> {
  const relayed = sent ? relayedSession(credential, sent) : null;
  if (relayed) {
    await recordNamedSession(db, relayed, credential);
    return relayed;
  }
  return currentRun(db, credential, idleMs, now);
}

/** Two calls at once wait for each other on the credential's advisory lock, so they never start two runs. */
export async function currentRun(db: DbOrTx, credential: Credential, idleMs: number, now = new Date()): Promise<string> {
  return db.transaction(async (tx) => {
    const lockKey = `library.ai_session:${credential.organisationId}:${credential.userId}:${credential.keyRef}`;
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`);
    const [latest] = await tx
      .select({ id: aiSessions.id })
      .from(aiSessions)
      .where(
        and(
          eq(aiSessions.organisationId, credential.organisationId),
          eq(aiSessions.userId, credential.userId),
          eq(aiSessions.keyRef, credential.keyRef),
          eq(aiSessions.kind, "idle"),
        ),
      )
      .orderBy(desc(aiSessions.startedAt))
      .limit(1);
    if (latest) {
      const [last] = await tx
        .select({ at: sql<Date | null>`max(${versions.createdAt})` })
        .from(versions)
        .where(and(eq(versions.organisationId, credential.organisationId), eq(versions.mcpSessionId, latest.id)));
      const at = last?.at ? new Date(last.at) : null;
      if (!at || now.getTime() - at.getTime() <= idleMs) return latest.id;
    }
    const id = newSessionRowId("ais");
    await tx.insert(aiSessions).values({ id, organisationId: credential.organisationId, userId: credential.userId, keyRef: credential.keyRef, client: credential.client, kind: "idle" });
    return id;
  });
}
