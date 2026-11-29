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

/**
 * The phone provider's health (stage 6 B5; plan 05 B.3): eight rows, each a
 * tone, a word and why — the word carries the state, never the colour alone —
 * and the fix where there is one. Read only. The facts come from Telnyx (the
 * key, the balance, the resources, its own failed deliveries) and from what
 * Cape itself received (signed webhooks, in `observation_inbox`). The row shape
 * and the rows that are not Telnyx's own are `../health-rows.ts`, shared with
 * the Twilio checklist (`../twilio/health.ts`).
 */
export type { HealthRow, Tone } from "../health-rows";
export interface Health { checkedAt: string; rows: HealthRow[]; resources: ResourceCheck[] | null }

/** Under this balance the key row is amber: calls stop when the account runs dry. */
export const BALANCE_FLOOR = 5;

export interface HealthInput {
  api: TelnyxApi; env: Env; accountSid: string; publicKey: string; appId: string | null; connectionId: string | null;
  /** Server-side fetch of BASE_URL/api/healthz (proves DNS and TLS from this server only). */
  selfCheck?: SelfCheck;
  now?: Date;
}

export async function providerHealth(input: HealthInput): Promise<Health> {
  const { api, env: e } = input, now = input.now ?? new Date(), rows: HealthRow[] = [];

  // 1. Key valid + balance.
  const verified = await verifyTelnyxAccount(api, { publicKey: input.publicKey, accountSid: input.accountSid });
  if (!verified.ok) rows.push(row("key", "Telnyx key", "danger", `Telnyx refused the account (${verified.refusal.code})`, "Connect the account again with a working key"));
  else {
    const amount = Number(verified.balance.amount), money = `${verified.balance.currency} ${amount.toFixed(2)}`;
    if (verified.balance.amount === null) rows.push(row("key", "Telnyx key", "on", "Key works; it cannot see the balance", "The balance shows in Mission Control → Billing"));
    else rows.push(amount < BALANCE_FLOOR ? row("key", "Telnyx key", "warn", `Key works; balance ${money} is under ${verified.balance.currency} ${BALANCE_FLOOR.toFixed(2)}`, "Top up in Mission Control → Billing")
      : row("key", "Telnyx key", "on", `Key works; balance ${money}`));
  }

  // 2. Numbers on the app, and every resource as Cape needs it (B4's planners, empty diff).
  let resources: ResourceCheck[] | null = null;
  if (verified.ok) {
    resources = await checkResources(api, { baseUrl: e.BASE_URL, orgName: e.ORG_NAME, appId: input.appId, connectionId: input.connectionId, now,
      bounds: await readProfileBounds(db) });
    const ours = await sql<{ e164: string }[]>`SELECT e164 FROM numbers WHERE driver = 'telnyx' ORDER BY e164`;
    const onAccount = (await api.get<{ data: Array<{ phone_number: string; connection_id: string | null }> }>("/v2/phone_numbers", { "page[size]": "250" })).data;
    const off = ours.filter(n => onAccount.find(a => a.phone_number === n.e164)?.connection_id !== input.appId).map(n => n.e164);
    const bad = resources.filter(r => r.state !== "ok");
    const tone: Tone = off.length || bad.some(r => r.state === "foreign" || r.state === "missing") ? "danger" : bad.length ? "warn" : "on";
    const why = [off.length ? `${off.join(", ")} not on Cape's app` : `${ours.length} ${ours.length === 1 ? "number" : "numbers"} on Cape's app`,
      bad.length ? `${bad.map(r => `${r.label.toLowerCase()} ${r.state === "drift" ? "drifted" : r.state === "foreign" ? "not Cape's" : "missing"}`).join(", ")}` : "every resource as Cape needs it"].join("; ");
    rows.push(row("resources", "Numbers and resources", tone, why, tone === "on" ? null : "Attach the number, or Repair the rows below"));
  } else rows.push(row("resources", "Numbers and resources", "off", "Needs a working key first"));

  // 3–5. What Cape itself received from Telnyx in the last 24 hours.
  rows.push(...await receivedRows("telnyx", e, now, { testCall: "Make a test call to a number on Cape's app",
    signatureFix: "Public key wrong or rotated? Copy it again from Mission Control" }, input.selfCheck));

  // 6. Telnyx's own failed deliveries to Cape's paths — shown only when there are some.
  try {
    const failed = await api.get<{ data: unknown[]; meta?: { total_results?: number } }>("/v2/webhook_deliveries", { "filter[status][eq]": "failed",
      "filter[started_at][gte]": new Date(now.getTime() - 24 * 3_600_000).toISOString(), "filter[attempts][contains]": `${e.BASE_URL}/api/voice/telnyx/`, "page[size]": "1" });
    const count = failed.meta?.total_results ?? failed.data.length;
    if (count > 0) rows.push(row("failed", "Deliveries Telnyx says failed", "warn", `${count} in 24 h, as Telnyx reports them (possibly incomplete for TeXML)`, "Check the server was up at those times"));
  } catch { /* An extra, read where Telnyx answers; the rows above stand without it. */ }

  // 7. Recordings backed up.
  rows.push(backupsRow(e, await readBackupStamps(e.STORAGE_DIR)));

  // 8. The engine runs on the account as saved.
  const pending = !envManagesTelnyx(e) && providerConfigPending(await readProviderRow());
  rows.push(!await engineRunning() ? row("engine", "Engine on the current account", "danger", "The engine is not running", "Start the engine")
    : pending ? row("engine", "Engine on the current account", "warn", "Saved: used after Cape restarts", "Restart Cape")
    : row("engine", "Engine on the current account", "on", envManagesTelnyx(e) ? "Running on the server's environment" : "Running on the account as saved"));

  return { checkedAt: now.toISOString(), rows, resources };
}
