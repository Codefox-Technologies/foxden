/**
 * Follow-up drafts' own card on Settings, Brain (B5): what the last 30 days' drafts became, and the rule
 * that matters most: Vulpes never sends one.
 */
import { and, count, eq, gt } from "drizzle-orm";
import { CardBody, CardSep } from "@/packages/brand/react/Card";
import { getDb } from "@/lib/db/client";
import { brainFollowups } from "@/lib/db/schema";
import type { CardParts } from "./types";

export async function FollowupCard({ organisationId }: { organisationId: string }): Promise<CardParts> {
  const since = new Date(Date.now() - 30 * 86_400_000);
  const rows = await getDb()
    .select({ state: brainFollowups.state, n: count() })
    .from(brainFollowups)
    .where(and(eq(brainFollowups.organisationId, organisationId), gt(brainFollowups.createdAt, since)))
    .groupBy(brainFollowups.state);
  const n = (state: string) => Number(rows.find((r) => r.state === state)?.n ?? 0);
  return {
    extra: rows.length > 0 && (
      <>
        <CardSep />
        <CardBody>
          <p>{`In the last 30 days: ${n("draft")} waiting, ${n("sent")} sent, ${n("discarded")} discarded.`}</p>
        </CardBody>
      </>
    ),
    details: (
      <p>
        Drafts are made from the room&apos;s own items, as the reader was shown them, and every point says which page and version it rests on. Only the room&apos;s people see them. Vulpes
        never sends one: a person sends an answer through the room, or a follow-up from their own mail.
      </p>
    ),
  };
}
