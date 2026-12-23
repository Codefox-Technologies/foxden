import type { Actor } from "@/lib/access/actor";
import { createRecord } from "@/lib/core/records/commands";
import type { Id } from "@/lib/core/types";
import type { Tx } from "@/lib/db/tx";
import type { ConfigOp } from "./ops";

export interface ProjectTask { title: string; who?: Id | null; due?: string | null }

/**
 * In the transaction that made the board, so both exist or neither does. Made as the person who typed
 * them, by the record command, so whoever is named is told.
 */
export async function createProjectTasks(tx: Tx, proposer: Actor, ops: readonly ConfigOp[], tasks: readonly ProjectTask[]): Promise<void> {
  const board = ops.find((o) => o.op === "create_board")!.key;
  for (const t of tasks) {
    await createRecord({ tx, actor: proposer, cause: "command" }, {
      board, title: t.title, values: { status: "todo", ...(t.who ? { owner: t.who } : {}), ...(t.due ? { due: t.due } : {}) },
    });
  }
}
