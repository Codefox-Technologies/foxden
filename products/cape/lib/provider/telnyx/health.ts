import { allPages } from "./idle";
import { db, sql } from "@/lib/db/client";
import { readProfileBounds } from "@/lib/outbound/provider-profile";
import type { Env } from "@/lib/config/env";
import { envManagesTelnyx, providerConfigPending, readProviderRow } from "@/lib/config/provider";
import type { TelnyxApi } from "@/lib/driver/telnyx/api";
import { verifyTelnyxAccount } from "./connect";
import { checkResources, type ResourceCheck } from "./resources";
import { backupsRow } from "../backups";
import { readBackupStamps } from "@/lib/recording/backup-stamps";
import { engineRunning, receivedRows, row, type HealthRow, type SelfCheck, type Tone } from "../health-rows";
import { PHONE } from "@/lib/place-names";

export interface Health { checkedAt: string; rows: HealthRow[]; resources: ResourceCheck[] | null }

/** Under this balance the key row is amber: calls stop when the account runs dry. */
const BALANCE_FLOOR = 5;

export interface HealthInput {
  api: TelnyxApi; env: Env; accountSid: string; publicKey: string; appId: string | null; connectionId: string | null;
  selfCheck?: SelfCheck;
  now?: Date;
}

export async function providerHealth(input: HealthInput): Promise<Health> {
  const { api, env: e } = input, now = input.now ?? new Date(), rows: HealthRow[] = [];

  const verified = await verifyTelnyxAccount(api, { publicKey: input.publicKey, accountSid: input.accountSid });
  if (!verified.ok) rows.push(row("key", "Telnyx key", "danger", `Telnyx refused the account (${verified.refusal.code})`, "Connect the account again with a working key"));
  else {
    const amount = Number(verified.balance.amount), money = `${verified.balance.currency} ${amount.toFixed(2)}`;
    if (verified.balance.amount === null) rows.push(row("key", "Telnyx key", "on", "Key works; it cannot see the balance", "The balance shows in Mission Control → Billing"));
    else rows.push(amount < BALANCE_FLOOR ? row("key", "Telnyx key", "warn", `Key works; balance ${money} is under ${verified.balance.currency} ${BALANCE_FLOOR.toFixed(2)}`, "Top up in Mission Control → Billing")
      : row("key", "Telnyx key", "on", `Key works; balance ${money}`));
  }

  let resources: ResourceCheck[] | null = null;
  if (verified.ok) {
    resources = await checkResources(api, { baseUrl: e.BASE_URL, orgName: e.ORG_NAME, appId: input.appId, connectionId: input.connectionId, now,
      bounds: await readProfileBounds(db) });
    const ours = await sql<{ e164: string }[]>`SELECT e164 FROM numbers WHERE driver = 'telnyx' ORDER BY e164`;
    const onAccount = await allPages<{ phone_number: string; connection_id: string | null }>(api, "/v2/phone_numbers");
    const off = ours.filter(n => onAccount.find(a => a.phone_number === n.e164)?.connection_id !== input.appId).map(n => n.e164);
    const bad = resources.filter(r => r.state !== "ok");
    const tone: Tone = off.length || bad.some(r => r.state === "foreign" || r.state === "missing") ? "danger" : bad.length ? "warn" : "on";
    const why = [off.length ? `${off.join(", ")} not on ${PHONE}'s app` : `${ours.length} ${ours.length === 1 ? "number" : "numbers"} on ${PHONE}'s app`,
      bad.length ? `${bad.map(r => `${r.label.toLowerCase()} ${r.state === "drift" ? "drifted" : r.state === "foreign" ? `not ${PHONE}'s` : "missing"}`).join(", ")}` : `every resource as ${PHONE} needs it`].join("; ");
    rows.push(row("resources", "Numbers and resources", tone, why, tone === "on" ? null : "Attach the number, or Repair the rows below"));
  } else rows.push(row("resources", "Numbers and resources", "off", "Needs a working key first"));

  rows.push(...await receivedRows("telnyx", e, now, { testCall: `Make a test call to a number on ${PHONE}'s app`,
    signatureFix: "Public key wrong or rotated? Copy it again from Mission Control" }, input.selfCheck));

  try {
    const failed = await api.get<{ data: unknown[]; meta?: { total_results?: number } }>("/v2/webhook_deliveries", { "filter[status][eq]": "failed",
      "filter[started_at][gte]": new Date(now.getTime() - 24 * 3_600_000).toISOString(), "filter[attempts][contains]": `${e.BASE_URL}/api/voice/telnyx/`, "page[size]": "1" });
    const count = failed.meta?.total_results ?? failed.data.length;
    if (count > 0) rows.push(row("failed", "Deliveries Telnyx says failed", "warn", `${count} in 24 h, as Telnyx reports them (possibly incomplete for TeXML)`, "Check the server was up at those times"));
  } catch { /* An extra, read where Telnyx answers; the rows above stand without it. */ }

  rows.push(backupsRow(e, await readBackupStamps(e.STORAGE_DIR)));

  const pending = !envManagesTelnyx(e) && providerConfigPending(await readProviderRow());
  rows.push(!await engineRunning() ? row("engine", "Engine on the current account", "danger", "The engine is not running", "Start the engine")
    : pending ? row("engine", "Engine on the current account", "warn", `Saved: used after ${PHONE} restarts`, `Restart ${PHONE}`)
    : row("engine", "Engine on the current account", "on", envManagesTelnyx(e) ? "Running on the server's environment" : "Running on the account as saved"));

  return { checkedAt: now.toISOString(), rows, resources };
}
