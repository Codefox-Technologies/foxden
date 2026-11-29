import { and, asc, inArray, isNotNull, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { calls, contacts } from "@/db/schema";
import { moveLeadForCall } from "@/modules/leads/outreach";
import { linkCall, matchCallNumber, type CallLine } from "./attribution";

interface RelinkedCall {
  callId: string;
  startedAt: Date;
  direction: "inbound" | "outbound";
  externalNumber: string | null;
  contactId: string;
  contactName: string;
  via: CallLine;
}

/**
 * Re-link the calls stored with nobody to the person who owns the number
 * (`matchCallNumber`): a call to an HQ or direct line used to match nobody,
 * because only the mobile was matched. Touches only calls with no person, so
 * it is safe to run any number of times; a re-linked call moves its lead the
 * way a live call does (`moveLeadForCall`, forward only, once per call).
 * Without `run` it writes nothing and says what it would link.
 *
 * Runs hourly from the worker (`call.relink_unmatched`), which is also what
 * picks up a number added to a person or a company after the call, and on
 * demand from the admin `relink_calls` MCP tool.
 *
 * ponytail: every unmatched call is looked up again each pass, fine at
 * hundreds; remember "matched nobody" per number if that ever grows.
 */
export async function relinkUnmatchedCalls(
  db: DbOrTx,
  { run = false }: { run?: boolean } = {},
): Promise<{ dryRun: boolean; callsWithNobody: number; linked: RelinkedCall[] }> {
  const orphans = await db
    .select()
    .from(calls)
    .where(and(isNull(calls.contactId), isNotNull(calls.externalNumber)))
    .orderBy(asc(calls.startedAt), asc(calls.id));

  const found: Array<{ call: (typeof orphans)[number]; contactId: string; via: CallLine }> = [];
  for (const call of orphans) {
    const lookup = { number: call.externalNumber, ownerId: call.ownerId, at: call.startedAt };
    const match = run
      ? await db.transaction(async (tx) => {
          const m = await matchCallNumber(tx, lookup);
          if (!m || !(await linkCall(tx, call, m.contactId, m.via))) return null;
          await moveLeadForCall(tx, call.id);
          return m;
        })
      : await matchCallNumber(db, lookup);
    if (match) found.push({ call, ...match });
  }

  const ids = [...new Set(found.map((f) => f.contactId))];
  const names = new Map(
    ids.length
      ? (
          await db
            .select({ id: contacts.id, firstName: contacts.firstName, lastName: contacts.lastName })
            .from(contacts)
            .where(inArray(contacts.id, ids))
        ).map((c) => [c.id, `${c.firstName} ${c.lastName}`.trim()])
      : [],
  );
  return {
    dryRun: !run,
    // Before this pass; `linked` is what it linked, or would link on a dry run.
    callsWithNobody: orphans.length,
    linked: found.map(({ call, contactId, via }) => ({
      callId: call.id,
      startedAt: call.startedAt,
      direction: call.direction,
      externalNumber: call.externalNumber,
      contactId,
      contactName: names.get(contactId) ?? "",
      via,
    })),
  };
}
