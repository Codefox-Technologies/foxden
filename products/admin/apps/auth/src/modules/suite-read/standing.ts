import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { STANDING_READ_REQUESTERS, type SuiteReadRequester } from "@codefox/shared/contracts/suite-graph.ts";
import { isUniqueViolation } from "@codefox/shared/http/action.ts";
import { newId } from "@/common/ids";
import type { Db, DbOrTx } from "@/db/client";
import { suiteReadStandingGrants } from "@/db/schema";
import { writeAudit } from "@/modules/audit/service";

/**
 * A routine may read as its owner only while that person has allowed unattended reads, on a screen. Made and
 * taken back only by that person; an Owner never sets it for anyone. Every change, and every token it lets
 * through, is in the person's own activity.
 */

export const STANDING_READ_ACTIONS = {
  granted: "standing_read.granted",
  revoked: "standing_read.revoked",
  used: "standing_read.used",
} as const;

export class StandingReadRefused extends Error {
  readonly code: "not_yours" | "not_needed";
  constructor(
    code: "not_yours" | "not_needed",
    message: string,
  ) {
    super(message);
    this.code = code;
    this.name = "StandingReadRefused";
  }
}

const needsOne = (requester: string): requester is SuiteReadRequester => (STANDING_READ_REQUESTERS as readonly string[]).includes(requester);

/** Null while they have not. */
export async function liveStandingRead(db: DbOrTx, identityId: string, requester: SuiteReadRequester): Promise<{ since: Date } | null> {
  const [row] = await db
    .select({ since: suiteReadStandingGrants.grantedAt })
    .from(suiteReadStandingGrants)
    .where(and(eq(suiteReadStandingGrants.identityId, identityId), eq(suiteReadStandingGrants.requester, requester), isNull(suiteReadStandingGrants.revokedAt)))
    .orderBy(desc(suiteReadStandingGrants.grantedAt))
    .limit(1);
  return row ?? null;
}

export async function listStandingReads(db: DbOrTx, identityId: string): Promise<Array<{ requester: SuiteReadRequester; since: Date | null }>> {
  return Promise.all(STANDING_READ_REQUESTERS.map(async (requester) => ({ requester, since: (await liveStandingRead(db, identityId, requester))?.since ?? null })));
}

/**
 * `actorIdentityId` is who is signed in: anybody else, an Owner included, is refused (`not_yours`).
 * `not_needed`: a requester that never reads with nobody there. Turning on what is on, or off what is off,
 * changes and records nothing.
 */
export async function setStandingRead(
  db: Db,
  input: { identityId: string; requester: SuiteReadRequester; on: boolean; actorIdentityId: string },
): Promise<"granted" | "revoked" | "unchanged"> {
  if (input.actorIdentityId !== input.identityId) {
    throw new StandingReadRefused("not_yours", "Only the person themself can allow or stop reads while they are away.");
  }
  if (!needsOne(input.requester)) throw new StandingReadRefused("not_needed", "That product never reads while you are away.");
  const { identityId, requester } = input;
  const live = and(eq(suiteReadStandingGrants.identityId, identityId), eq(suiteReadStandingGrants.requester, requester), isNull(suiteReadStandingGrants.revokedAt));
  const audit = (tx: DbOrTx, action: string) =>
    writeAudit(tx, { actorIdentityId: identityId, action, entityType: "identity", entityId: identityId, after: { identityId, app: requester } });

  if (!input.on) {
    return db.transaction(async (tx) => {
      const ended = await tx.update(suiteReadStandingGrants).set({ revokedAt: sql`now()` }).where(live).returning({ id: suiteReadStandingGrants.id });
      if (ended.length === 0) return "unchanged";
      await audit(tx, STANDING_READ_ACTIONS.revoked);
      return "revoked";
    });
  }
  try {
    return await db.transaction(async (tx) => {
      const [held] = await tx.select({ id: suiteReadStandingGrants.id }).from(suiteReadStandingGrants).where(live).limit(1);
      if (held) return "unchanged";
      await tx.insert(suiteReadStandingGrants).values({ id: newId("srg"), identityId, requester });
      await audit(tx, STANDING_READ_ACTIONS.granted);
      return "granted";
    });
  } catch (error) {
    // Two presses at once: the other one made the grant, and the partial unique index kept it one.
    if (isUniqueViolation(error)) return "unchanged";
    throw error;
  }
}
