import { sql } from "drizzle-orm";
import { readWorkspaceFile } from "@/lib/config/export";
import { flatten } from "@/lib/config/flat";
import type { Id } from "@/lib/core/types";
import { rows, type Tx } from "@/lib/db/tx";
import { advance, type StoredBase, type StoredChange } from "./base";

/**
 * Inside the transaction that ended the change set.
 * applied: each change advances its install's base, to what the workspace now stores
 * withdrawn: each change is rejected, kept in the install's ledger
 */
export async function settleTemplateProposal(tx: Tx, proposalId: Id, outcome: "applied" | "withdrawn"): Promise<void> {
  if (outcome === "withdrawn") {
    await tx.execute(sql`UPDATE template_install_change SET state = 'rejected', decided_at = now() WHERE proposal_id = ${proposalId} AND state = 'pending'`);
  } else {
    await applyPending(tx, proposalId);
  }
}

async function applyPending(tx: Tx, proposalId: Id): Promise<void> {
  const pending = await rows<{ install_id: Id; signature: string; change: StoredChange }>(tx, sql`
    SELECT install_id, signature, change FROM template_install_change WHERE proposal_id = ${proposalId} AND state = 'pending' FOR UPDATE`);
  if (!pending.length) return;
  for (const installId of new Set(pending.map((p) => p.install_id))) {
    const inst = (await rows<{ workspace_id: Id; base: StoredBase }>(tx, sql`SELECT workspace_id, base FROM template_install WHERE id = ${installId} FOR UPDATE`))[0]!;
    const current = flatten((await readWorkspaceFile(tx, inst.workspace_id, { includeArchived: true })).file).entities;
    const base = inst.base;
    for (const p of pending.filter((x) => x.install_id === installId)) advance(base, p.change, current);
    await tx.execute(sql`UPDATE template_install SET base = ${JSON.stringify(base)}::jsonb, updated_at = now() WHERE id = ${installId}`);
  }
  await tx.execute(sql`UPDATE template_install_change SET state = 'applied', decided_at = now() WHERE proposal_id = ${proposalId} AND state = 'pending'`);
}
