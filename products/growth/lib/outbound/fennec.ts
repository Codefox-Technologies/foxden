import type { DbOrTx } from "@/lib/db/client";
import { nudgeFennec } from "@/lib/fennec/report";
import type { StopResult } from "./engine/stop";

/** A stop asks for the delivery at once, after its transaction commits. */

export async function timelineAfterStop(tx: DbOrTx, stop: StopResult): Promise<void> {
  if (stop.stopped.some((e) => e.contactId)) await nudgeFennec(tx, "outreach-stop");
}
