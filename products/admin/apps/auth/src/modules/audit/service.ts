import { desc, eq, sql } from "drizzle-orm";
import { newId } from "@/common/ids";
import type { DbOrTx } from "@/db/client";
import { auditLog, identities } from "@/db/schema";

/**
 * Every administrative act, recorded. Fennec's `writeAudit` shape, same naming
 * convention: `lowercase_noun.past_tense_verb`.
 *
 * Two rules the call sites must keep:
 *
 *  1. **Write it inside the same transaction as the act.** An audit row that
 *     can be committed without its act (or vice versa) records a history that
 *     did not happen, which is worse than no history — it is a history you
 *     would defend a decision with.
 *  2. **`before`/`after` carry the fields that changed, not the whole row.** A
 *     token hash, an encrypted private key or an email address dumped into
 *     `after` puts a secret in a table designed to be read by everyone with
 *     console access and to be kept for years.
 */

export interface AuditInput {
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

export interface AuditRow {
  id: string;
  action: string;
  entityType: string;
  entityId: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  createdAt: Date;
  actorEmail: string | null;
  actorName: string | null;
}

/**
 * The console's audit view: newest first, with the actor resolved.
 *
 * A LEFT join, not an inner one — `actor_identity_id` is `ON DELETE SET NULL`
 * precisely so removing a person does not erase what they did, and an inner
 * join would hide exactly those rows.
 */
export async function listAudit(
  db: DbOrTx,
  options: { limit?: number; entityType?: string; entityId?: string } = {},
): Promise<AuditRow[]> {
  const limit = Math.min(options.limit ?? 100, 500);
  const conditions = [];
  if (options.entityType) conditions.push(eq(auditLog.entityType, options.entityType));
  if (options.entityId) conditions.push(eq(auditLog.entityId, options.entityId));

  const query = db
    .select({
      id: auditLog.id,
      action: auditLog.action,
      entityType: auditLog.entityType,
      entityId: auditLog.entityId,
      before: auditLog.before,
      after: auditLog.after,
      createdAt: auditLog.createdAt,
      actorEmail: identities.email,
      actorName: identities.name,
    })
    .from(auditLog)
    .leftJoin(identities, eq(auditLog.actorIdentityId, identities.id))
    .orderBy(desc(auditLog.createdAt))
    .limit(limit);

  return conditions.length
    ? query.where(sql.join(conditions, sql` and `))
    : query;
}
