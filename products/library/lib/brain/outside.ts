/**
 * What a version a person makes from the brain's proposal is marked as: every version the brain writes
 * of a page that holds words written outside the organisation is marked as outside text (`untrusted_sources`, 0050),
 * and where AI only suggests the brain writes none itself, so the version a person makes by accepting its proposed
 * page, or its suggestion on the page, is marked the same way, by the page's key:
 *
 * - a call's page (`calls/…`, B2): `transcript`, as each of its versions is;
 * - the overview (`overview`, H6): `other`;
 * - a briefing (`briefings/…`, B4): `other` where it cites a call's page, whose decisions and actions it quotes
 *   (lib/brain/brief/render.ts `holdsOutsideText`), and nothing otherwise.
 *
 * Only the brain's own proposals (`writtenByBrain`): another proposer's page under one of these keys is its people's.
 */
import { and, inArray, like } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { pages, type UntrustedSource } from "@/lib/db/schema";

import { writtenByBrain } from "./identity";
import { OVERVIEW_KEY } from "./page/key";

export async function outsideSourceOfAccepted(
  db: DbOrTx,
  at: { organisationId: string; key: string | null; markdown: string; proposerId: string; mcpSessionId: string | null },
): Promise<UntrustedSource | null> {
  const { key } = at;
  if (!key || !(key === OVERVIEW_KEY || key.startsWith("calls/") || key.startsWith("briefings/"))) return null;
  if (!(await writtenByBrain(db, at.organisationId, at.proposerId, at.mcpSessionId))) return null;
  if (key === OVERVIEW_KEY) return "other";
  if (key.startsWith("calls/")) return "transcript";
  const cited = [...new Set([...at.markdown.matchAll(/\/p\/(pge_[A-Za-z0-9]+)/g)].map((m) => m[1]!))];
  if (!cited.length) return null;
  const [call] = await db.select({ id: pages.id }).from(pages).where(and(inArray(pages.id, cited), like(pages.key, "calls/%"))).limit(1);
  return call ? "other" : null;
}
