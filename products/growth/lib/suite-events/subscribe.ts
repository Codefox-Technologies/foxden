import type { SuiteEventType } from "@codefox/shared/contracts/suite-events.ts";
import type { Env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { handlersOn } from "./handlers";

/** The union of the types every handler that is on wants now. Empty removes the subscription. */
export async function suiteWantedTypes(dbx: DbOrTx, e: Env): Promise<SuiteEventType[]> {
  const wanted: SuiteEventType[] = [];
  for (const h of handlersOn(e)) if (!wanted.includes(h.type) && (await h.wanted(dbx, e))) wanted.push(h.type);
  return wanted;
}
