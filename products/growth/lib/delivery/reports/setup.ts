import { and, eq, gt, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import { env } from "@/lib/config/env";
import type { Db, DbOrTx } from "@/lib/db/client";
import { bounceReports, mailServices, type MailReportsSettings, type MailServiceReports } from "@/lib/db/schema";
import { sendgridKey } from "@codefox/shared/email/reports-sendgrid.ts";
import { snsHostFor } from "@codefox/shared/email/reports-sns.ts";
import { newReportsPassword, sealReportsPassword } from "../box";
import { getServiceRow, type ServiceRow } from "../router";
import { serviceManageRefusal } from "../services";
import { SERVICE_REFUSE } from "../words";
import { reportSourceOf } from "./route";

/**
 * Set by a person on its page only: each names whom Growth believes about bounces and complaints, and a wrong one
 * could put the whole list on the do-not-mail list, so no tool sets one. Changing one starts the confirmation again.
 */

export const REPORTS_USER = "growth";

export const REPORTS_REFUSE = {
  topic: "Paste the topic's ARN, such as arn:aws:sns:eu-west-1:123456789012:growth-ses-events.",
  key: "Paste the verification key SendGrid shows for its signed event webhook.",
  configurationSet: "Give the configuration set your mail server's messages name, as Amazon SES has it.",
  stream: "Give the id of the Postmark stream your mail server's messages go on.",
  source: "Choose where this mail server's reports come from.",
  noMailbox: "Set up the bounce mailbox first: Settings, Sending, Bounce mailbox.",
} as const;

export const reportAddress = (serviceId: string): string => `${env().BASE_URL.replace(/\/+$/, "")}/api/hooks/email/${serviceId}`;

export const suiteReportAddress = (): string => `${env().BASE_URL.replace(/\/+$/, "")}/api/hooks/email`;

function postmarkAddressWith(id: string, user: string, password: string): string {
  const url = new URL(reportAddress(id));
  url.username = user;
  url.password = password;
  return url.toString();
}

/** What the page shows after the one time it was shown whole. */
export function postmarkAddressHidden(row: Pick<ServiceRow, "id" | "reportsBox" | "reportsSettings">): string | null {
  if (!row.reportsBox || !row.reportsSettings.user) return null;
  return reportAddress(row.id).replace("://", `://${row.reportsSettings.user}:••••••••@`);
}

export interface ReportsInput {
  source?: unknown;
  topicArn?: unknown;
  publicKey?: unknown;
  configurationSet?: unknown;
  stream?: unknown;
  newCredentials?: unknown;
}

const text = (v: unknown, max = 4096) => (typeof v === "string" ? v.trim().slice(0, max) : "");

export async function setReports(db: Db, by: User, id: string, input: ReportsInput, now: Date = new Date()): Promise<Refused | { reports: MailServiceReports; changed: boolean; credentials?: string }> {
  const refused = serviceManageRefusal(by);
  if (refused) return { error: refused };
  const row = await getServiceRow(db, id);
  if (!row || row.archivedAt) return { error: SERVICE_REFUSE.notFound };
  // Amazon SES and Postmark report through their own channel; a mail server chooses one.
  const source = row.kind === "ses" ? "ses" : row.kind === "postmark" ? "postmark" : (text(input.source, 20) as MailServiceReports);
  if (!["ses", "postmark", "sendgrid", "mailbox", "none"].includes(source)) return { error: REPORTS_REFUSE.source };
  const reports: MailServiceReports = row.kind === "ses" || row.kind === "postmark" ? "own" : source;
  const settings: MailReportsSettings = {};
  let box: string | null = row.reportsBox;
  /** Shown this once, to the person who made it. */
  let made: string | null = null;
  if (source === "ses") {
    const arn = text(input.topicArn, 300);
    // The certificate and the confirmation must come from its region's SNS host.
    if (!snsHostFor(arn)) return { error: REPORTS_REFUSE.topic };
    settings.topic_arn = arn;
    // A changed topic is confirmed again; the same one keeps its confirmation.
    if (row.reportsSettings.topic_arn === arn && row.reportsSettings.confirmed_at) settings.confirmed_at = row.reportsSettings.confirmed_at;
    if (row.kind !== "ses") {
      const set = text(input.configurationSet, 64);
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(set)) return { error: REPORTS_REFUSE.configurationSet };
      settings.configuration_set = set;
    }
  } else if (source === "postmark") {
    settings.user = REPORTS_USER;
    if (row.kind !== "postmark") {
      const stream = text(input.stream, 64) || row.reportsSettings.stream || "";
      if (!/^[a-z0-9-]{1,64}$/i.test(stream)) return { error: REPORTS_REFUSE.stream };
      settings.stream = stream;
    }
    if (!box || input.newCredentials === true || input.newCredentials === "on" || input.newCredentials === "true") {
      made = newReportsPassword();
      box = sealReportsPassword(row.id, made);
    }
    if (row.reportsSettings.subscription_seen_at) settings.subscription_seen_at = row.reportsSettings.subscription_seen_at;
  } else if (source === "sendgrid") {
    const key = text(input.publicKey, 4096);
    if (!key || !sendgridKey(key)) return { error: REPORTS_REFUSE.key };
    settings.public_key = key;
  } else if (source === "mailbox") {
    const rows = (await db.execute(sql`SELECT address FROM bounce_mailboxes WHERE removed_at IS NULL LIMIT 1`)) as unknown as Array<{ address: string }>;
    if (!rows[0]) return { error: REPORTS_REFUSE.noMailbox };
    settings.mailbox_address = rows[0].address;
  }
  if (source !== "postmark") box = null;
  const changed = row.reports !== reports || JSON.stringify(row.reportsSettings) !== JSON.stringify(settings) || box !== row.reportsBox;
  if (!changed) return { reports, changed: false };
  await db.transaction(async (tx) => {
    await tx.update(mailServices).set({ reports, reportsSettings: settings, reportsBox: box, updatedAt: now }).where(eq(mailServices.id, id));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "mail.reports_set", targetType: "mail_service", targetId: id, meta: { kind: row.kind, source } });
  });
  return { reports, changed: true, ...(made ? { credentials: postmarkAddressWith(row.id, REPORTS_USER, made) } : {}) };
}

export interface ReportsView {
  source: ReturnType<typeof reportSourceOf> | "mailbox" | "resend" | null;
  setUp: boolean;
  confirmedAt: Date | null;
  lastReportAt: Date | null;
  week: Record<"hard" | "soft" | "complaint" | "unsubscribed" | "other", number>;
}

export async function reportsView(dbx: DbOrTx, row: ServiceRow, now: Date = new Date()): Promise<ReportsView> {
  const rows = await dbx
    .select({ kind: bounceReports.kind, n: sql<number>`count(*)::int` })
    .from(bounceReports)
    .where(and(eq(bounceReports.serviceId, row.id), gt(bounceReports.receivedAt, new Date(now.getTime() - 7 * 86_400_000))))
    .groupBy(bounceReports.kind);
  const week = { hard: 0, soft: 0, complaint: 0, unsubscribed: 0, other: 0 };
  for (const r of rows) week[r.kind] = r.n;
  const source = row.kind === "suite" && row.reports === "own" ? (env().EMAIL_BACKEND === "resend" ? "resend" : null) : row.reports === "mailbox" ? "mailbox" : reportSourceOf(row);
  const s = row.reportsSettings;
  const setUp =
    source === "ses" ? Boolean(s.topic_arn) : source === "postmark" ? Boolean(s.user && row.reportsBox) : source === "sendgrid" ? Boolean(s.public_key) : source === "mailbox" ? Boolean(s.mailbox_address) : source === "resend" ? Boolean(env().RESEND_WEBHOOK_SECRET) : false;
  return { source, setUp, confirmedAt: s.confirmed_at ? new Date(s.confirmed_at) : null, lastReportAt: row.lastReportAt, week };
}
