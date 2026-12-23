import { sql } from "drizzle-orm";
import { oncePerSnapshot, one, type Tx } from "@/lib/db/tx";
import { ident } from "../ddl/manager";
import type { Id, ObjectTypeDef } from "../types";
import { rankBetween, type Place } from "./rank";

/**
 * Every write of a key on a board holds the board's order lock, taken BEFORE any record row lock and held
 * to commit, so two people placing at once never land on the same key. The unique index (board_id, rank)
 * is the backstop.
 * Keys are read over archived records too: a restore puts a record back where it was, so its key stays
 * taken.
 */
export type { Place };

/** Serialises writes to one board's order. Reentrant within a transaction. */
export async function lockBoardOrder(tx: Tx, boardId: Id): Promise<void> {
  await oncePerSnapshot(tx, lockBoardOrder, boardId, async () => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`work_rank:${boardId}`}, 0))`);
  });
}

/** The board's first or last key, or null for a board with no records. */
export async function edgeRank(tx: Tx, defs: ObjectTypeDef, boardId: Id, end: "top" | "bottom"): Promise<string | null> {
  const r = await one<{ rank: string }>(tx, sql`
    SELECT rank FROM ${ident(defs.tableName)} WHERE board_id = ${boardId} ORDER BY rank ${sql.raw(end === "top" ? "ASC" : "DESC")} LIMIT 1`);
  return r?.rank ?? null;
}

/** Null at that end. */
export async function neighbourRank(tx: Tx, defs: ObjectTypeDef, boardId: Id, rank: string, side: "before" | "after"): Promise<string | null> {
  const r = await one<{ rank: string }>(tx, side === "before"
    ? sql`SELECT rank FROM ${ident(defs.tableName)} WHERE board_id = ${boardId} AND rank < ${rank} ORDER BY rank DESC LIMIT 1`
    : sql`SELECT rank FROM ${ident(defs.tableName)} WHERE board_id = ${boardId} AND rank > ${rank} ORDER BY rank ASC LIMIT 1`);
  return r?.rank ?? null;
}

/** A new key at the top or the bottom of the board. The caller holds lockBoardOrder. */
export async function rankAtEdge(tx: Tx, defs: ObjectTypeDef, boardId: Id, end: "top" | "bottom"): Promise<string> {
  const edge = await edgeRank(tx, defs, boardId, end);
  return end === "top" ? rankBetween(null, edge) : rankBetween(edge, null);
}
