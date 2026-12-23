import { createHash } from "node:crypto";
import type { boards } from "@/lib/db/schema";

/**
 * Boards are retired. A shared link made with one keeps drawing its reports while the board is as it was released,
 * which this fingerprint says.
 */

export type BoardRow = typeof boards.$inferSelect;

export const boardFingerprint = (b: Pick<BoardRow, "name" | "description" | "cards" | "period">): string =>
  createHash("sha256").update(JSON.stringify({ name: b.name, description: b.description, cards: b.cards, period: b.period })).digest("hex").slice(0, 32);
