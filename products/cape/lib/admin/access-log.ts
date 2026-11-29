import { sql } from "drizzle-orm";
import { clientIp } from "@/lib/auth/request-guard";
import { db, type DbOrTx } from "@/lib/db/client";
import { accessLog } from "@/lib/db/schema/admin";

/**
 * The access log (M0.5 "access logging"; `03` §2.8 "every play and download is
 * logged", §2.7 "the change is audited"). One row per recording audio fetch,
 * call-detail view, caller-history read (plan 02 P1), report read or export
 * (plan 02 P3/P4) and admin or lead change:
 * who, what, subject, when, IP/UA.
 *
 * A change writes its row in the same transaction as the change, so neither
 * exists without the other; a read writes it before the bytes are served.
 */
/**
 * Every action Cape writes, with its words. Cape's Activity log showed the
 * stored keys, and Admin's read `admin.suppression.add` as "Admin suppression add", as if Admin had done it. The key
 * stays the stored fact; the label is what a person reads, here and (as `activityKey`) in Admin. A key with no words
 * here can't be written: `AccessAction` is this map's keys.
 */
export const ACCESS_ACTIONS = {
  "recording.audio": "Recording played", "recording.peaks": "Recording waveform read", "call.view": "Call details viewed", "caller.history": "Caller history viewed",
  "admin.number.update": "Phone number changed", "admin.queue.update": "Queue changed", "admin.hours.update": "Hours changed",
  "admin.hours.day_set": "Hours date override set", "admin.hours.day_delete": "Hours date override removed",
  "admin.user.invite": "Person invited", "admin.user.update": "Person changed", "admin.agent.provision": "Agent added", "admin.recording_policy.update": "Recording settings changed",
  "admin.transfer_destination.add": "Transfer number added", "admin.transfer_destination.update": "Transfer number changed", "admin.transfer_destination.remove": "Transfer number removed",
  "admin.provider.update": "Phone provider changed", "admin.provider.number_attach": "Phone number connected", "admin.provider.number_order": "Phone number bought",
  "admin.provider.repair": "Phone provider setup repaired", "admin.provider.create": "Phone provider setup created",
  "admin.provider.raise_daily_limit": "Phone provider daily limit raised", "admin.provider.fallback": "Outage message set up", "admin.missed_offer_limit.update": "Missed call limit changed",
  // 0080: the tenant's voicemail length and wrap-up window (Settings → Queue), each with what it was.
  "admin.voicemail_limit.update": "Voicemail length changed", "admin.wrapup_limit.update": "Wrap-up time changed",
  // Stage 5d review I5: an admin releases a recording held for review (a sensitive-details pause it could not place).
  "admin.recording.release": "Held recording released",
  "admin.suppression.add": "Do not call number added", "admin.suppression.remove": "Do not call number removed",
  "admin.calling.view": "Calling settings viewed", "admin.calling.update": "Calling settings changed", "admin.calling.own_sales": "Own sales calls switched on or off",
  "admin.calling.limits": "Client calling limits changed", "admin.calling.provider_cap": "Provider daily spend cap changed",
  "admin.calling.provider_profile": "Telnyx outbound profile bounds changed",
  "admin.consent.add": "Customer consent recorded", "call.consent": "Consent recorded on a call",
  "lead.force_offline": "Agent put offline", "lead.assign": "Call assigned", "lead.pull": "Call pulled", "lead.priority": "Queue priority changed",
  "lead.reset_away": "Agent's away status cleared", "lead.alert_ack": "Alert acknowledged", "lead.callback_reassign": "Callbacks reassigned",
  // Stage 5e (plan 04 Phase 4): a lead's monitoring of a call — its start, each mode change, its end (`03` §2.6: every session
  // audited) — and an admin's monitoring notice for a client (D3: silent listening only on a written confirmation).
  "supervision.start": "Call monitoring started", "supervision.mode": "Call monitoring mode changed", "supervision.end": "Call monitoring ended",
  "admin.monitoring_notice.update": "Monitoring notice changed",
  "report.view": "Report viewed", "report.export": "Report exported", "report.quarantine": "Call held out of reports", "report.retry": "Report retried for a call",
  "report.restate": "Held calls released into reports",
  "admin.ai_policy.update": "AI settings changed", "admin.ai_never_send.add": "Number kept from AI added", "admin.ai_never_send.remove": "Number kept from AI removed",
  "admin.ai_job.retry": "AI job retried",
  // Plan 03 P6: lists of people to call, their per-row report and rejected rows (personal data), and a lead an agent was shown.
  "admin.list.upload": "Call list uploaded", "admin.list.map": "Call list columns matched", "admin.list.view": "Call list viewed", "admin.list.report": "Call list report viewed",
  "admin.list.rejected_download": "Call list rejected rows downloaded", "admin.list.archive": "Call list archived", "lead.preview": "Lead previewed",
  // Plan 05 A4: a call's transcript read (call detail, blind labelling), and a lead's blind outcome label.
  "call.transcript_view": "Transcript viewed", "lead.outcome_label": "Call outcome labelled",
  // Review 7c M-7: the wrap-up's AI draft (the summary and follow-up AI wrote about the call) served to its agent.
  "call.ai_draft_view": "AI wrap-up draft viewed",
  // Plan 03 P7: Settings → Campaigns — outcome sets, campaigns, the lists they hold, a page of their leads (names), a lead's own
  // caller ID, and a held lead released by a person (CB-24).
  "admin.outcome_set.create": "Outcome set created", "admin.outcome_set.update": "Outcome set changed", "admin.campaign.create": "Campaign created",
  "admin.campaign.update": "Campaign changed", "admin.campaign.state": "Campaign status changed", "admin.campaign.lists": "Campaign lists changed",
  "admin.campaign.leads": "Campaign leads viewed", "admin.campaign.lead_caller_id": "Lead caller ID changed", "admin.campaign.lead_release": "Held lead released",
  // Plan 06 (stage 9): Settings → Fennec (the link, its test, a delivery sent again), and what Fennec itself read — a
  // recording played there, a contact looked up for a number (logged by the number's key, never the number).
  "admin.fennec.update": "Fennec link changed", "admin.fennec.test": "Fennec link tested", "admin.fennec.resend": "Fennec delivery sent again",
  "fennec.recording": "Recording played in Fennec", "fennec.lookup": "Caller looked up by Fennec",
  // H14 (0091): Vulpes Library read the notes of a call (its outcome, the agent's note, the summary) to file them.
  "library.call": "Call notes filed in Library",
  // 0078: the caller-prompt library — a prompt made, changed (words, source, voice), given a recording, removed, and an
  // AI-voice preview made (it spends characters on the voice service).
  "admin.prompt.create": "Caller prompt created", "admin.prompt.update": "Caller prompt changed", "admin.prompt.upload": "Caller prompt recording uploaded",
  "admin.prompt.delete": "Caller prompt removed", "admin.prompt.preview": "Caller prompt voice previewed",
  // CC-25: Admin → MCP access, a key minted and a key revoked. Retired with the keys; kept so old rows still read.
  "admin.mcp_key.create": "Assistant key created", "admin.mcp_key.revoke": "Assistant key revoked",
} as const satisfies Record<string, string>;
export type AccessAction = keyof typeof ACCESS_ACTIONS;

/** A stored action in words: a key from before it had words (or one no longer written) still reads, never as a key. */
export function accessLabel(action: string): string {
  return (ACCESS_ACTIONS as Record<string, string>)[action] ?? "Other activity";
}

/**
 * The key Admin's Activity log gets for an action. Admin reads a product's key as words (`plainName`: "_" and "." as
 * spaces, the first letter capital) and shows the product beside it, as it does for Fennec's `deal.created` and
 * Corsac's `document.archived`. So Cape sends its label as such a key: "Do not call number added" goes as
 * `do_not_call_number.added`, which Admin shows as "Do not call number added", in Cape. Admin lowercases what follows the
 * first word, so "AI" reads there as "Ai".
 */
export function activityKey(action: string): string {
  const words = accessLabel(action).toLowerCase().replace(/[’']/g, "").split(/[^a-z0-9]+/).filter(Boolean);
  return words.length > 1 ? `${words.slice(0, -1).join("_")}.${words.at(-1)}` : words.join("");
}

/** The request metadata a row keeps, taken in the route and carried to an engine decision that writes the row itself. */
export interface RequestMeta { ip: string | null; userAgent: string | null }
export const requestMeta = (req: Request): RequestMeta =>
  ({ ip: clientIp(req)?.slice(0, 64) ?? null, userAgent: req.headers.get("user-agent")?.slice(0, 256) ?? null });

/** `userId: null` only with `app`: another product read (0062), or Codefox Admin changed a person (0087), and the row says which. */
export async function logAccess(q: DbOrTx, entry: { userId: string; app?: undefined; action: AccessAction; subject: string; req?: Request; meta?: RequestMeta; detail?: Record<string, unknown> }
  | { userId: null; app: "fennec" | "codefox-admin" | "library"; action: AccessAction; subject: string; req?: Request; meta?: RequestMeta; detail?: Record<string, unknown> }) {
  const meta = entry.meta ?? (entry.req ? requestMeta(entry.req) : { ip: null, userAgent: null });
  await q.insert(accessLog).values({ userId: entry.userId, app: entry.app ?? null, action: entry.action, subject: entry.subject.slice(0, 200),
    ip: meta.ip?.slice(0, 64) ?? null, userAgent: meta.userAgent?.slice(0, 256) ?? null, detail: entry.detail ?? {} });
}

/** `label`: the action in words (`accessLabel`); `action` stays the stored key. */
export interface AccessLogEntry { id: string; at: string; userName: string; action: string; label: string; subject: string; ip: string | null }

/** Newest first. The cursor is the last id of the previous page; `next` is null on the last page. */
export async function listAccessLog(before: bigint | null, limit: number): Promise<{ entries: AccessLogEntry[]; next: string | null }> {
  const rows = await db.execute<{ id: string; at: Date; user_name: string; action: string; subject: string; ip: string | null }>(sql`
    SELECT a.id::text AS id, a.at, COALESCE(NULLIF(u.name, ''), u.email, CASE a.app WHEN 'fennec' THEN 'Fennec' WHEN 'codefox-admin' THEN 'Codefox Admin' WHEN 'library' THEN 'Vulpes Library' END) AS user_name, a.action, a.subject, a.ip
    FROM access_log a LEFT JOIN users u ON u.id = a.user_id
    WHERE ${before === null ? sql`TRUE` : sql`a.id < ${before.toString()}::bigint`}
    ORDER BY a.id DESC LIMIT ${limit + 1}`);
  const page = rows.slice(0, limit);
  return { entries: page.map(r => ({ id: r.id, at: new Date(r.at).toISOString(), userName: r.user_name, action: r.action, label: accessLabel(r.action), subject: r.subject, ip: r.ip })),
    next: rows.length > limit ? page[page.length - 1].id : null };
}
