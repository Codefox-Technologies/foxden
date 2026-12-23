import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { assertCanWrite, recordAccessView } from "@/lib/access/decision";
import { rows, type Tx } from "@/lib/db/tx";
import { DomainError } from "../errors";
import type { CommandContext } from "../records/commands";
import type { Id } from "../types";
import { principalCanRead, readableCard } from "./access";

const CANT_SEE = "That person can't see this record.";

/**
 * A follow NEVER grants access: notifications go to a follower only while they can read. Following
 * yourself needs read; adding someone else needs the `comment` write action, and unknown ids and
 * non-readers get the same refusal, so a follow can't probe who exists.
 */
export async function followRecord(ctx: CommandContext, input: { recordId: Id; principalId?: Id }): Promise<void> {
  const { scope, defs, rec } = await readableCard(ctx.tx, ctx.actor, input.recordId);
  const who = input.principalId ?? ctx.actor.principal.id;
  if (who !== ctx.actor.principal.id) {
    const view = recordAccessView(defs, rec.row);
    assertCanWrite(scope, "comment", view, view);
    if (!(await principalCanRead(ctx.tx, defs, rec.row, who))) throw new DomainError("validation", CANT_SEE, { field: "principalId" });
  }
  if (rec.row.archivedAt) throw new DomainError("validation", "This record is archived. Restore it first.");
  await ctx.tx.execute(sql`
    INSERT INTO follower (record_id, principal_id, added_by) VALUES (${rec.row.id}, ${who}, ${ctx.actor.principal.id})
    ON CONFLICT DO NOTHING`);
}

/** Unfollows. Yourself: read; someone else: the `comment` write action. A missing follow is a no-op. */
export async function unfollowRecord(ctx: CommandContext, input: { recordId: Id; principalId?: Id }): Promise<void> {
  const { scope, defs, rec } = await readableCard(ctx.tx, ctx.actor, input.recordId);
  const who = input.principalId ?? ctx.actor.principal.id;
  if (who !== ctx.actor.principal.id) {
    const view = recordAccessView(defs, rec.row);
    assertCanWrite(scope, "comment", view, view);
  }
  await ctx.tx.execute(sql`DELETE FROM follower WHERE record_id = ${rec.row.id} AND principal_id = ${who}`);
}

export interface FollowerView { id: Id; name: string }

/** A follower who has since lost access is omitted. */
export async function listFollowers(tx: Tx, actor: Actor, recordId: Id): Promise<FollowerView[]> {
  const { defs, rec } = await readableCard(tx, actor, recordId);
  const all = await rows<FollowerView>(tx, sql`
    SELECT p.id, p.name FROM follower f JOIN principal p ON p.id = f.principal_id
    WHERE f.record_id = ${rec.row.id} ORDER BY f.created_at, f.principal_id`);
  const out: FollowerView[] = [];
  for (const f of all) if (await principalCanRead(tx, defs, rec.row, f.id)) out.push(f);
  return out;
}

export async function isFollowing(tx: Tx, actor: Actor, recordId: Id): Promise<boolean> {
  const { rec } = await readableCard(tx, actor, recordId);
  return (await rows(tx, sql`SELECT 1 FROM follower WHERE record_id = ${rec.row.id} AND principal_id = ${actor.principal.id}`)).length > 0;
}
