/**
 * Called on every way a space is linked to a record: every call waiting on that company, or filed with no
 * company for want of its space, is asked about again by the next hourly sweep. Only while `makeSpaces` is
 * on. The calls are found by `waiting_on`'s index, never by reading every call. It imports only the
 * schema, because the link's seam is under lib/spaces.
 */
import { and, eq, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { brainCalls, brainSettings, spaces, spaceTypes } from "@/lib/db/schema";

export async function companyGotSpace(tx: DbOrTx, organisationId: string, spaceId: string): Promise<void> {
  const [on] = await tx
    .select({ capability: brainSettings.capability })
    .from(brainSettings)
    .where(and(eq(brainSettings.organisationId, organisationId), eq(brainSettings.capability, "listen"), sql`${brainSettings.options} @> '{"makeSpaces": true}'::jsonb`));
  if (!on) return;
  const [linked] = await tx
    .select({ record: spaces.linkedRecordId })
    .from(spaces)
    .innerJoin(spaceTypes, eq(spaceTypes.id, spaces.typeId))
    .where(and(eq(spaces.organisationId, organisationId), eq(spaces.id, spaceId), eq(spaceTypes.linkApp, "fennec"), eq(spaceTypes.linkRecordType, "company")));
  if (!linked?.record) return;
  await tx
    .update(brainCalls)
    .set({ placeAfter: sql`now()` })
    .where(
      and(
        eq(brainCalls.organisationId, organisationId),
        sql`${brainCalls.status} IN ('waiting', 'placed')`,
        sql`${brainCalls.waitingOn} IS NOT NULL`,
        sql`${brainCalls.waitingOn} -> 'companies' @> ${JSON.stringify([{ id: linked.record }])}::jsonb`,
      ),
    );
}
