import { newId } from "@/common/ids";
import type { DbOrTx } from "@/db/client";
import { auditLog } from "@/db/schema";

/**
 * Actions are `lowercase_noun.past_tense_verb`. Two rules for call sites:
 * 1. **Write it inside the same transaction as the act**, or the log records a history that did not happen.
 * 2. **`before`/`after` carry only the fields that changed**: never a token hash, an encrypted key or an email
 * address. Everybody with console access reads this table, for years.
 */

interface AuditInput {
  actorIdentityId: string | null;
  /** `noun.past_tense_verb` — `grant.revoked`, `org.suspended`. */
  action: string;
  entityType: string;
  entityId: string;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
}

export async function writeAudit(db: DbOrTx, input: AuditInput): Promise<void> {
  await db.insert(auditLog).values({
    id: newId("aud"),
    actorIdentityId: input.actorIdentityId,
    action: input.action,
    entityType: input.entityType,
    entityId: input.entityId,
    before: input.before ?? null,
    after: input.after ?? null,
  });
}
