import { eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { scoreModels } from "@/lib/db/schema";
import type { ScoreModel } from "./model";

export interface LiveModel {
  id: string;
  version: number;
  model: ScoreModel;
  clear: boolean;
  /**
   * The oldest activity this version gives points for: its publish less the days it chose to score. Older activity is
   * never scored by it, whenever it is read.
   */
  floor: Date;
}

/** A leaf, so the engine, the rules and every reader can take it from here. */
export async function liveModel(dbx: DbOrTx): Promise<LiveModel | null> {
  const [row] = await dbx
    .select({ id: scoreModels.id, version: scoreModels.version, model: scoreModels.model, clear: scoreModels.clear, publishedAt: scoreModels.publishedAt, rescoreDays: scoreModels.rescoreDays })
    .from(scoreModels)
    .where(eq(scoreModels.state, "live"))
    .limit(1);
  if (!row) return null;
  const published = (row.publishedAt ?? new Date(0)).getTime();
  return { id: row.id, version: row.version, model: row.model, clear: row.clear, floor: new Date(published - (row.rescoreDays ?? 0) * 86_400_000) };
}

export const scoringOn = (live: { model: ScoreModel } | null): boolean => !!live && live.model.rules.length > 0;
