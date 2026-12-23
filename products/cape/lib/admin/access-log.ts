import { sql } from "drizzle-orm";
import { clientIp } from "@/lib/auth/request-guard";
import { db, type DbOrTx } from "@/lib/db/client";
import { accessLog } from "@/lib/db/schema/admin";
import { CUSTOMERS } from "@/lib/place-names";

/**
 * A change writes its row in the same transaction, so neither exists without the other; a read writes it before the bytes are
 * served.
 */
/**
 * Every action Cape writes, with the words a person reads, here and (as `activityKey`) in Admin. The key is the stored
 * fact.
 */
const ACCESS_ACTIONS = {
  "recording.audio": "Recording played", "recording.peaks": "Recording waveform read", "call.view": "Call details viewed", "caller.history": "All calls with a number viewed",
  "admin.number.update": "Phone number changed", "admin.queue.update": "Queue changed", "admin.hours.update": "Hours changed",
  "admin.hours.day_set": "Hours date override set", "admin.hours.day_delete": "Hours date override removed",
  "admin.user.invite": "Person invited", "admin.user.update": "Person changed", "admin.agent.provision": "Agent added", "admin.recording_policy.update": "Recording settings changed",
  "admin.transfer_destination.add": "Transfer number added", "admin.transfer_destination.update": "Transfer number changed", "admin.transfer_destination.remove": "Transfer number removed",
  "admin.provider.update": "Phone provider changed", "admin.provider.number_attach": "Phone number connected", "admin.provider.number_order": "Phone number bought",
  "admin.provider.repair": "Phone provider setup repaired", "admin.provider.create": "Phone provider setup created",
  "admin.provider.raise_daily_limit": "Phone provider daily limit raised", "admin.provider.fallback": "Outage message set up", "admin.missed_offer_limit.update": "Missed call limit changed",
  "admin.voicemail_limit.update": "Voicemail length changed", "admin.wrapup_limit.update": "After-the-call time changed",
  "admin.recording.release": "Held recording released",
  "admin.suppression.add": "Do not call number added", "admin.suppression.remove": "Do not call number removed",
  "admin.calling.view": "Calling settings viewed", "admin.calling.update": "Calling settings changed", "admin.calling.own_sales": "Own sales calls switched on or off",
  "admin.calling.limits": "Client calling limits changed", "admin.calling.provider_cap": "Provider daily spend cap changed",
  "admin.calling.provider_profile": "Telnyx outbound limits changed",
  "admin.consent.add": "Customer consent recorded", "call.consent": "Consent recorded on a call",
  "lead.force_offline": "Agent taken offline", "lead.assign": "Call assigned", "lead.pull": "Call pulled", "lead.priority": "Queue priority changed",
  "lead.reset_away": "Agent's away status cleared", "lead.alert_ack": "Alert acknowledged", "lead.callback_reassign": "Callbacks reassigned",
  "supervision.start": "Listen in started", "supervision.mode": "Changed between Listen in, Coach and Join the call", "supervision.end": "Listen in ended",
  "admin.monitoring_notice.update": "Listening-in notice changed",
  "report.view": "Report viewed", "report.export": "Report exported", "report.quarantine": "Call held out of reports", "report.retry": "Report retried for a call",
  "report.restate": "Held calls released into reports",
  "admin.ai_policy.update": "AI settings changed", "admin.ai_never_send.add": "Number kept from AI added", "admin.ai_never_send.remove": "Number kept from AI removed",
  "admin.ai_job.retry": "AI job retried",
  "admin.list.upload": "Call list uploaded", "admin.list.map": "Call list columns matched", "admin.list.view": "Call list viewed", "admin.list.report": "Call list report viewed",
  "admin.list.rejected_download": "Call list rejected rows downloaded", "admin.list.archive": "Call list archived", "lead.preview": "Person on a call list opened",
  "call.transcript_view": "Transcript viewed", "lead.outcome_label": "Outcome reviewed",
  "call.ai_draft_view": "AI draft of the notes viewed",
  "admin.outcome_set.create": "Call outcomes created", "admin.outcome_set.update": "Call outcomes changed", "admin.campaign.create": "Campaign created",
  "admin.campaign.update": "Campaign changed", "admin.campaign.state": "Campaign status changed", "admin.campaign.lists": "Campaign lists changed",
  "admin.campaign.leads": "Campaign’s people viewed", "admin.campaign.lead_caller_id": "Number a person is called from changed", "admin.campaign.lead_release": "Held person released",
  // A contact lookup is logged by the number's key, never the number.
  "admin.fennec.update": `${CUSTOMERS} link changed`, "admin.fennec.test": `${CUSTOMERS} link tested`, "admin.fennec.resend": `${CUSTOMERS} delivery sent again`, "admin.fennec.offer_contacts": `Saved contacts offered to ${CUSTOMERS}`,
  "fennec.recording": `Recording played in ${CUSTOMERS}`, "fennec.lookup": `Caller looked up by ${CUSTOMERS}`,
  "fennec.do_not_call": `Do not call number sent to ${CUSTOMERS}`, "fennec.do_not_call_ended": `Do not call number allowed again in ${CUSTOMERS}`,
  "call.fennec_lead": `Caller added as a lead in ${CUSTOMERS}`,
  "library.call": "Call notes filed in Library",
  // The row names the person, and `detail.app` the product that asked.
  "call.suite_read": "Call read through another product",
  "admin.prompt.create": "Caller prompt created", "admin.prompt.update": "Caller prompt changed", "admin.prompt.upload": "Caller prompt recording uploaded",
  "admin.prompt.delete": "Caller prompt removed", "admin.prompt.preview": "Caller prompt voice previewed",
  // No longer written; kept so old rows still read.
  "admin.mcp_key.create": "Assistant key created", "admin.mcp_key.revoke": "Assistant key revoked",
  "contact.create": "Contact added", "contact.update": "Contact changed", "contact.archive": "Contact archived", "contact.restore": "Contact restored",
} as const satisfies Record<string, string>;
export type AccessAction = keyof typeof ACCESS_ACTIONS;

/** A stored action in words: a key from before it had words (or one no longer written) still reads, never as a key. */
function accessLabel(action: string): string {
  return (ACCESS_ACTIONS as Record<string, string>)[action] ?? "Other activity";
}

/**
 * Admin reads a product's key as words ("_" and "." as spaces, the first letter capital), so Cape sends its label as such a key:
 * "Do not call number added" goes as `do_not_call_number.added`.
 */
export function activityKey(action: string): string {
  const words = accessLabel(action).toLowerCase().replace(/[’']/g, "").split(/[^a-z0-9]+/).filter(Boolean);
  return words.length > 1 ? `${words.slice(0, -1).join("_")}.${words.at(-1)}` : words.join("");
}

export interface RequestMeta { ip: string | null; userAgent: string | null }
export const requestMeta = (req: Request): RequestMeta =>
  ({ ip: clientIp(req)?.slice(0, 64) ?? null, userAgent: req.headers.get("user-agent")?.slice(0, 256) ?? null });

/** `userId: null` only with `app`: another product read, or Foxden Admin changed a person. */
export async function logAccess(q: DbOrTx, entry: { userId: string; app?: undefined; action: AccessAction; subject: string; req?: Request; meta?: RequestMeta; detail?: Record<string, unknown> }
  | { userId: null; app: "fennec" | "codefox-admin" | "library"; action: AccessAction; subject: string; req?: Request; meta?: RequestMeta; detail?: Record<string, unknown> }) {
  const meta = entry.meta ?? (entry.req ? requestMeta(entry.req) : { ip: null, userAgent: null });
  await q.insert(accessLog).values({ userId: entry.userId, app: entry.app ?? null, action: entry.action, subject: entry.subject.slice(0, 200),
    ip: meta.ip?.slice(0, 64) ?? null, userAgent: meta.userAgent?.slice(0, 256) ?? null, detail: entry.detail ?? {} });
}

export interface AccessLogEntry { id: string; at: string; userName: string; action: string; label: string; subject: string; ip: string | null }

export async function listAccessLog(before: bigint | null, limit: number): Promise<{ entries: AccessLogEntry[]; next: string | null }> {
  const rows = await db.execute<{ id: string; at: Date; user_name: string; action: string; subject: string; ip: string | null }>(sql`
    SELECT a.id::text AS id, a.at, COALESCE(NULLIF(u.name, ''), u.email, CASE a.app WHEN 'fennec' THEN ${CUSTOMERS}::text WHEN 'codefox-admin' THEN 'Foxden Admin' WHEN 'library' THEN 'Vulpes Library' END) AS user_name, a.action, a.subject, a.ip
    FROM access_log a LEFT JOIN users u ON u.id = a.user_id
    WHERE ${before === null ? sql`TRUE` : sql`a.id < ${before.toString()}::bigint`}
    ORDER BY a.id DESC LIMIT ${limit + 1}`);
  const page = rows.slice(0, limit);
  return { entries: page.map(r => ({ id: r.id, at: new Date(r.at).toISOString(), userName: r.user_name, action: r.action, label: accessLabel(r.action), subject: r.subject, ip: r.ip })),
    next: rows.length > limit ? page[page.length - 1].id : null };
}
