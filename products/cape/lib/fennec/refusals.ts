import type { RefusedClient } from "@codefox/shared/contracts/events.ts";
import { askPeer } from "@codefox/shared/suite/call.ts";
import { contactRefuseCalls } from "@codefox/shared/suite/fennec-messages.ts";
import { sql, type SQL } from "drizzle-orm";
import { logAccess } from "@/lib/admin/access-log";
import { env, type Env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { fennecPeer } from "./settings";

/**
 * Cape's own do-not-call entries, told to Fennec, so Fennec's dial stops offering a number whose owner
 * said no here: one an admin added, or an objection on any call. Run beside the deliveries (`./deliver.ts`), every few
 * seconds.
 *
 * A no said about one client is that client's (owner): it goes with the client's id and name, and Fennec
 * keeps it for that client. An entry for the whole tenant goes without, and is everybody's. A Fennec from before that
 * drops the client and refuses the number for everybody, as it always did: too much, never too little.
 *
 * What is told is read from the list itself, never queued at the write: an entry in force that did not come from
 * Fennec, for the whole tenant or for one client, where a client it covers is linked, and that Fennec has not taken
 * (`fennec_refusals`). So no way of adding one can forget Fennec, the entries from before this go too, and a link
 * switched on later sends what its client already had. Newest first: a refusal made now does not wait behind years of
 * old ones, which go at a few a pass.
 *
 * Nothing is ever given up on. An answer that is not a yes puts that entry off, 5 minutes and doubling to an hour, and
 * ends the pass; the caller then leaves Fennec alone for `REFUSALS_PAUSE_MS`. A Fennec from before this door answers 404
 * and is asked at that pace until it is updated. Fennec acts on an entry once, so a repeat is harmless.
 */
const PER_PASS = 5;
const TIMEOUT_MS = 10_000;
export const REFUSALS_PAUSE_MS = 5 * 60_000;

/**
 * The client a no to `clientId` is for, as Fennec is told it, or null when it is the whole company's. On a server with
 * one client that client is the company itself: nobody else is there to call them for, and Fennec's own people are its
 * people.
 */
export const refusedClientSql = (clientId: SQL): SQL => sql`(SELECT jsonb_build_object('id', c.id, 'name', left(c.name, 200)) FROM clients c
  WHERE c.id = ${clientId} AND (SELECT count(*) FROM clients) > 1)`;

export async function tellRefusals(opts: { env?: Env; fetchImpl?: typeof fetch; timeoutMs?: number; stopped?: () => boolean } = {}):
  Promise<{ told: number; refused: string | null }> {
  const peer = fennecPeer(opts.env ?? env());
  if (!peer) return { told: 0, refused: null };
  const rows = await db.execute<{ id: string; e164: string; source: string; reason: string | null; client: RefusedClient | null }>(sql`
    SELECT s.id, s.e164, s.source, s.reason, CASE WHEN s.scope = 'client' THEN ${refusedClientSql(sql`s.scope_id`)} END AS client FROM suppression_entries s LEFT JOIN fennec_refusals r ON r.entry_id = s.id
    WHERE r.told_at IS NULL AND (r.try_after IS NULL OR r.try_after <= clock_timestamp())
      AND s.source <> 'fennec' AND s.removed_at IS NULL AND (s.expires_at IS NULL OR s.expires_at > clock_timestamp())
      AND EXISTS (SELECT 1 FROM fennec_links f WHERE f.enabled AND f.tenant_id = s.tenant_id
        AND (s.scope = 'tenant' OR (s.scope = 'client' AND s.scope_id = f.client_id)))
    ORDER BY s.version DESC LIMIT ${PER_PASS}`);
  let told = 0;
  for (const r of rows) {
    if (opts.stopped?.()) break;
    const sent = await askPeer(contactRefuseCalls,
      { refusalId: r.id, e164: r.e164, source: r.source, reason: r.reason?.slice(0, 200) ?? null, ...(r.client ? { client: r.client } : {}) },
      { from: "cape", to: "fennec", peer, timeoutMs: opts.timeoutMs ?? TIMEOUT_MS, fetchImpl: opts.fetchImpl });
    if (!sent.ok) {
      const code = sent.why === "status" ? String(sent.status) : sent.why;
      await db.execute(sql`INSERT INTO fennec_refusals (entry_id, attempts, last_code, try_after) VALUES (${r.id}, 1, ${code}, clock_timestamp() + interval '5 minutes')
        ON CONFLICT (entry_id) DO UPDATE SET attempts = fennec_refusals.attempts + 1, last_code = EXCLUDED.last_code,
          try_after = clock_timestamp() + LEAST(5 * power(2, LEAST(fennec_refusals.attempts, 10)), 60) * interval '1 minute'`);
      return { told, refused: code };
    }
    await db.transaction(async tx => {
      await tx.execute(sql`INSERT INTO fennec_refusals (entry_id, attempts, told_at) VALUES (${r.id}, 1, clock_timestamp())
        ON CONFLICT (entry_id) DO UPDATE SET attempts = fennec_refusals.attempts + 1, told_at = EXCLUDED.told_at, last_code = NULL, try_after = NULL`);
      await logAccess(tx, { userId: null, app: "fennec", action: "fennec.do_not_call", subject: `suppression:${r.id}`, detail: { marked: sent.data.marked } });
    });
    told++;
  }
  return { told, refused: null };
}
