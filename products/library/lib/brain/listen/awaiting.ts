/**
 * A space was just linked to a record (H3b): lib/spaces/logo.ts `linkedRecordChanged` calls this on
 * every way a link is made (a Fennec event, a person's link, an import, the brain's own space for a company). Every
 * call that waits on that company, or sits in the space for calls with no company for want of its space
 * (`brain_calls.waiting_on`'s companies), is asked about again by the next hourly sweep (`place_after`), so it is filed
 * in the company's space within the hour, and moved there from the space for calls with no company (./file.ts).
 *
 * Only while call notes' `makeSpaces` is on: off, a link changes nothing for any call, as before H3b, and costs one
 * indexed read of the organisation's call notes setting. On, the calls are found by `waiting_on`'s companies through
 * their own index (0083), never by reading every call of the organisation.
 *
 * Its own module, importing only the schema, because the link's seam is under lib/spaces.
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
