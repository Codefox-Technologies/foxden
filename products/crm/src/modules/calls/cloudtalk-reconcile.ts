import { and, eq, gte } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { calls } from "@/db/schema";
import { recordWebhookDelivery } from "@/modules/capture/service";

/**
 * CloudTalk only pushes a finished call, and a push that lands while Fennec is
 * restarting is retried for a while and then dropped: a 2 min 45 s
 * call never arrived. This asks CloudTalk's own call history for the last two
 * days and files every call Fennec does not hold through the same delivery path
 * as the webhook, so a deploy, an outage or a dropped push costs a call nothing.
 */

const HISTORY_URL = "https://my.cloudtalk.io/api/calls/index.json";

type Cdr = Record<string, unknown>;
type HistoryRow = { Cdr?: Cdr; Agent?: Record<string, unknown> };
type StoredCall = { providerCallId: string; recordingUrl: string | null; startedAt: Date | null; number: string | null };

const last9 = (n: unknown) => String(n ?? "").replace(/\D/g, "").slice(-9);

/**
 * What identifies a call Fennec already holds. The webhook's id is not
 * CloudTalk's numeric call id, so the numeric id is read back out of the
 * recording link (/pub/r/<base64 id>/), with the start second and number as the
 * fallback for a call with no recording.
 */
export function storedCallKeys(rows: readonly StoredCall[]): Set<string> {
  const keys = new Set<string>();
  for (const c of rows) {
    keys.add(`id:${c.providerCallId}`);
    const seg = c.recordingUrl?.match(/\/pub\/r\/([^/]+)\//)?.[1];
    if (seg) keys.add(`id:${Buffer.from(decodeURIComponent(seg), "base64").toString("utf8")}`);
    if (c.startedAt) keys.add(`at:${Math.round(c.startedAt.getTime() / 1000)}|${last9(c.number)}`);
  }
  return keys;
}

/** The history rows Fennec does not hold (internal calls between agents are never filed). */
export function missingCalls(history: readonly HistoryRow[], keys: Set<string>): HistoryRow[] {
  return history.filter((row) => {
    const c = row.Cdr;
    if (c?.id == null || c.type === "internal") return false;
    if (keys.has(`id:${c.id}`)) return false;
    const t = Math.round(Date.parse(String(c.started_at)) / 1000);
    return ![t - 1, t, t + 1].some((s) => keys.has(`at:${s}|${last9(c.public_external)}`));
  });
}

/**
 * A history row as the webhook's own body, so it is stored, matched and
 * transcribed exactly like a pushed call. The history's `recording_link` is a
 * page, not audio; the recording API is the audio, fetched with the account's
 * key (transcription retries a CloudTalk host with it on a 401).
 */
export function recapturePayload(row: HistoryRow): Record<string, unknown> {
  const c = row.Cdr!;
  const recorded = c.recorded === true || c.recorded === 1 || c.recorded === "1";
  return {
    call_id: c.id,
    direction: c.type,
    external_number: c.public_external == null ? null : String(c.public_external),
    agent: typeof row.Agent?.email === "string" ? { email: row.Agent.email } : undefined,
    started_at: c.started_at,
    talking_time: Number(c.talking_time ?? 0) || 0,
    recording_url: recorded ? `https://my.cloudtalk.io/api/calls/recording/${c.id}.json` : null,
    recaptured_from: "cloudtalk_call_history",
  };
}

export async function reconcileCloudtalkCalls(
  db: DbOrTx,
  opts: { auth: string; now?: Date; fetchImpl?: typeof fetch },
): Promise<{ examined: number; filed: number }> {
  const now = opts.now ?? new Date();
  const since = new Date(now.getTime() - 2 * 86_400_000);
  const history: HistoryRow[] = [];
  for (let page = 1; page <= 20; page++) {
    const url = new URL(HISTORY_URL);
    // A whole day earlier than needed: the history reads dates on the account's clock.
    url.searchParams.set("date_from", `${new Date(since.getTime() - 86_400_000).toISOString().slice(0, 10)} 00:00:00`);
    url.searchParams.set("limit", "1000");
    url.searchParams.set("page", String(page));
    const res = await (opts.fetchImpl ?? fetch)(url, { headers: { Authorization: opts.auth, Accept: "application/json" } });
    if (!res.ok) throw new Error(`CloudTalk call history ${res.status}`);
    const body = (await res.json()) as { responseData?: { data?: HistoryRow[]; pageCount?: number } };
    const data = body.responseData?.data ?? [];
    history.push(...data);
    if (page >= Number(body.responseData?.pageCount ?? 1) || data.length === 0) break;
  }

  const ours = await db
    .select({ providerCallId: calls.providerCallId, recordingUrl: calls.recordingUrl, startedAt: calls.startedAt, number: calls.externalNumber })
    .from(calls)
    .where(and(eq(calls.provider, "cloudtalk"), gte(calls.startedAt, new Date(since.getTime() - 2 * 86_400_000))));
  // A call this recent may still be on its way through the webhook: leave the last 15 minutes to it.
  const settled = history.filter((r) => Date.parse(String(r.Cdr?.started_at)) < now.getTime() - 15 * 60_000);
  const missing = missingCalls(settled, storedCallKeys(ours));

  let filed = 0;
  for (const row of missing) {
    const id = await recordWebhookDelivery(db, "cloudtalk", `cloudtalk:${row.Cdr!.id}`, recapturePayload(row));
    if (id) filed++;
  }
  return { examined: settled.length, filed };
}
