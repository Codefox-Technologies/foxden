import { eq, inArray, sql, type SQL } from "drizzle-orm";
import { OPEN_SOURCES } from "./sources";
import { mayUseWords } from "./source-policy";
import type { DbOrTx } from "@/lib/db/client";
import { listeningSources, mentions } from "@/lib/db/schema";

/**
 * The company's own channels, or a source whose row says so (`listening_sources.sends_to_ai`), and never Reddit's,
 * whatever its row says. The one rule every door to a model reads.
 */
export async function mayGoToAi(dbx: DbOrTx, source: string): Promise<boolean> {
  if (source === "own") return true;
  if (!mayUseWords(source, true)) return false;
  const [row] = await dbx.select({ to: listeningSources.sendsToAi }).from(listeningSources).where(eq(listeningSources.id, source)).limit(1);
  return row?.to === true;
}

export const mayGoToAiSql = (): SQL =>
  sql`(${mentions.kind} <> 'message' AND (${mentions.source} = 'own' OR ((${inArray(mentions.source, OPEN_SOURCES.filter(s => s.sendsToAi).map(s => s.id))} OR ${mentions.source} LIKE 'provider:%') AND EXISTS (SELECT 1 FROM listening_sources s WHERE s.id = ${mentions.source} AND s.sends_to_ai))))`;
