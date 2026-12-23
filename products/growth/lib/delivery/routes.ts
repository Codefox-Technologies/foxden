import type { SendResult } from "@codefox/shared/email/transport.ts";
import type { Db } from "@/lib/db/client";
import type { MailServiceState, MailServiceUse, RestCause } from "@/lib/db/schema";
import type { GrowthMail } from "@/lib/email/transport";
import { namedIdentity } from "./identity";
import { canCarry, driverFor, driverService, openKey, servicesInUse } from "./router";
import { suiteTagged } from "./tagging";

/** A named service's key is opened once for the batch, never kept beyond it. */
export interface Route {
  serviceId: string;
  name: string;
  use: MailServiceUse;
  /** `smtp` sends one at a time; an API up to 16 at once. */
  kind: string;
  identity: string;
  /** A second. */
  maxRate: number | null;
  send(msg: GrowthMail): Promise<SendResult>;
  state: MailServiceState;
  restCause: RestCause | null;
  restingUntil: Date | null;
  stateWords: string | null;
  /** A message taken then clears them. */
  failuresInRow: number;
  /** It can carry mail and does not rest (one its provider stopped may be tried). */
  usable: boolean;
}

export interface SuiteSide {
  send(msg: GrowthMail): Promise<SendResult>;
  identity(): string;
  provider(): string;
}

/**
 * Resting ones too: a retry waits for its own service, and the pick needs to know why the main cannot go. A named
 * service whose key is gone is left out.
 */
export async function routesInUse(db: Db, suite: SuiteSide): Promise<Route[]> {
  const { main, fallback } = await servicesInUse(db);
  const out: Route[] = [];
  for (const row of [main, fallback]) {
    if (!row?.use) continue;
    const state = { state: row.state, restCause: row.restCause, restingUntil: row.restingUntil, stateWords: row.stateWords, failuresInRow: row.failuresInRow };
    // A service its provider stopped may still be tried (a person resumed after looking); nothing moves from it.
    const open = row.state !== "resting" && row.state !== "unreadable";
    if (row.kind === "suite") {
      const provider = suite.provider();
      out.push({ serviceId: row.id, name: row.name, use: row.use, kind: provider, identity: suite.identity(), maxRate: null, send: (msg) => suite.send(suiteTagged(msg, row, provider)), ...state, usable: open && canCarry(row) });
      continue;
    }
    if (!canCarry(row)) continue;
    const secrets = await openKey(db, row);
    if (!secrets) continue;
    const driver = driverFor(row);
    const service = driverService(row);
    out.push({ serviceId: row.id, name: row.name, use: row.use, kind: row.kind, identity: namedIdentity(row, secrets), maxRate: row.maxRate, send: (msg) => driver.send(service, secrets, msg), ...state, usable: open });
  }
  return out;
}
