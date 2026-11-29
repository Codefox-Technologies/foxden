import type { Sql } from "postgres";
import { newId } from "@/lib/ids";

/**
 * A provider number's `numbers` row (stage 6 B3: moved here from
 * `scripts/telnyx-setup.ts --apply`, now shared with Settings → Provider's attach
 * and the number-order poll; and Twilio's attach, which points a number at
 * Cape the same way). An existing row is switched to the driver; a new
 * one needs the client it routes to, whose tenant it takes. Takes the caller's
 * `postgres` connection, so the script needs no more of the instance's
 * environment than it did.
 */
export type ProviderNumberRow = { id: string; e164: string; driver: string };
export type UpsertResult = { status: "updated" | "created"; row: ProviderNumberRow } | { status: "client_required" } | { status: "client_not_found" };

const PROVIDER_NAME = { telnyx: "Telnyx", twilio: "Twilio" } as const;

export async function upsertProviderNumber(sql: Sql, input: { e164: string; driver: "telnyx" | "twilio"; clientId?: string | null }): Promise<UpsertResult> {
  const updated = await sql<ProviderNumberRow[]>`UPDATE numbers SET driver = ${input.driver} WHERE e164 = ${input.e164} RETURNING id, e164, driver`;
  if (updated.length) return { status: "updated", row: updated[0] };
  if (!input.clientId) return { status: "client_required" };
  const [client] = await sql<{ tenant_id: string }[]>`SELECT tenant_id FROM clients WHERE id = ${input.clientId}`;
  if (!client) return { status: "client_not_found" };
  const [row] = await sql<ProviderNumberRow[]>`INSERT INTO numbers (id, e164, tenant_id, client_id, label, driver)
    VALUES (${newId("num")}, ${input.e164}, ${client.tenant_id}, ${input.clientId}, ${`${PROVIDER_NAME[input.driver]} ${input.e164}`}, ${input.driver}) RETURNING id, e164, driver`;
  return { status: "created", row };
}
