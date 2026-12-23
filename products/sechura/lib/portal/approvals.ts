import { sql } from "drizzle-orm";
import type { Id } from "@/lib/core/types";
import { rows, type Tx } from "@/lib/db/tx";
import { lockProjections } from "./lock";

/**
 * The portal's copy of the approvals that ask a client contact, written beside the record's own
 * `portal_record` row at the board's TARGET generation, so it is shown only while the record is in the
 * account's copy. A row holds the approval's state, whether this contact is awaited, and their own last
 * vote: never the policy, its steps, other approvers or their votes. The vote binds to
 * `approval_generation`, so a stale page answers "changed".
 * Kept in the writing transaction by the projection and by the approval module.
 */
export async function projectApprovalsOf(tx: Tx, recordIds: Id[]): Promise<void> {
  const ids = [...new Set(recordIds)];
  if (!ids.length) return;
  const arr = sql`${`{${ids.join(",")}}`}::uuid[]`;
  await tx.execute(sql`DELETE FROM portal_approval WHERE record_id = ANY(${arr})`);
  await tx.execute(sql`
    INSERT INTO portal_approval (approval_id, generation, principal_id, record_id, board_id, workspace_id, client_account_id,
                                 approval_generation, state, awaiting, decision, decided_at, requested_at, due_at, resolved_at)
    SELECT a.id, pr.generation, s.principal_id, pr.record_id, pr.board_id, pr.workspace_id, pr.client_account_id,
           a.generation, a.state,
           bool_or(a.state = 'open' AND s.generation = a.generation AND st.state = 'active' AND s.kind <> 'comment_only'
             AND NOT EXISTS (SELECT 1 FROM approval_vote v WHERE v.approval_id = a.id AND v.generation = a.generation
                               AND v.ordinal = s.ordinal AND v.voter_id = s.principal_id AND v.decision <> 'comment')),
           (SELECT v.decision FROM approval_vote v WHERE v.approval_id = a.id AND v.voter_id = s.principal_id AND v.decision <> 'comment'
            ORDER BY v.created_at DESC, v.id DESC LIMIT 1),
           (SELECT v.created_at FROM approval_vote v WHERE v.approval_id = a.id AND v.voter_id = s.principal_id AND v.decision <> 'comment'
            ORDER BY v.created_at DESC, v.id DESC LIMIT 1),
           min(s.requested_at), a.due_at, a.resolved_at
    FROM portal_record pr
    JOIN portal_generation g ON g.board_id = pr.board_id AND g.target = pr.generation
    JOIN approval a ON a.record_id = pr.record_id
    JOIN approval_assignment s ON s.approval_id = a.id AND s.requested_at IS NOT NULL AND s.principal_id IS NOT NULL
    JOIN principal p ON p.id = s.principal_id AND p.kind = 'client' AND p.client_account_id = pr.client_account_id
    JOIN approval_step st ON st.approval_id = s.approval_id AND st.generation = s.generation AND st.ordinal = s.ordinal
    WHERE pr.record_id = ANY(${arr}) AND NOT pr.reference
    GROUP BY a.id, pr.generation, s.principal_id, pr.record_id, pr.board_id, pr.workspace_id, pr.client_account_id,
             a.generation, a.state, a.due_at, a.resolved_at`);
}

/**
 * The approval's commands take the record's projection lock before the approval's row, so here it is
 * already held: a vote can't deadlock with a write of its record, nor write a row a rebuild batch is
 * writing.
 */
export async function approvalChanged(tx: Tx, approvalId: Id): Promise<void> {
  const r = await rows<{ record_id: Id }>(tx, sql`SELECT record_id FROM approval WHERE id = ${approvalId}`);
  if (!r[0]) return;
  await lockProjections(tx, [r[0].record_id]);
  await projectApprovalsOf(tx, [r[0].record_id]);
}
