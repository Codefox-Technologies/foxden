import { eq, sql } from "drizzle-orm";
import { handlePostmarkReport } from "@codefox/shared/email/reports-postmark.ts";
import { handleSendgridReport } from "@codefox/shared/email/reports-sendgrid.ts";
import { awsSnsUrl, cachedCertPort, handleSnsReport, type ConfirmPort, type SnsCertPort } from "@codefox/shared/email/reports-sns.ts";
import type { ProviderReport, ReportAnswer, ReportHeaders } from "@codefox/shared/email/provider-reports.ts";
import { getDb, type Db } from "@/lib/db/client";
import { mailServices } from "@/lib/db/schema";
import { applyReport } from "@/lib/mail/reports";
import { openReportsPassword } from "../box";
import { practiceAllowed } from "../drivers/practice";
import { deliveryFetch } from "../drivers/seams";
import { getServiceRow, type ServiceRow } from "../router";
import { PRACTICE_CERT_URL, practiceCertPem, practicePublicKey } from "./practice-keys";

/**
 * A service with no reports set up answers 503, so the provider keeps trying; one that does not exist answers 404.
 * The outside calls (Amazon's signing certificate, a subscription's confirmation) go only to an SNS host, checked by
 * the shared reader first, with a timeout.
 */

export type ReportSourceOf = "ses" | "postmark" | "sendgrid" | null;

export function reportSourceOf(row: Pick<ServiceRow, "kind" | "reports">): ReportSourceOf {
  if (row.reports === "ses" || row.reports === "postmark" || row.reports === "sendgrid") return row.reports;
  if (row.reports === "own" && row.kind === "ses") return "ses";
  if (row.reports === "own" && row.kind === "postmark") return "postmark";
  return null;
}

const FETCH_TIMEOUT_MS = 10_000;

const realCerts: SnsCertPort = cachedCertPort({
  async get(url) {
    const res = await (deliveryFetch() ?? fetch)(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`certificate answered ${res.status}`);
    const pem = (await res.text()).slice(0, 16 * 1024);
    if (!pem.includes("BEGIN CERTIFICATE")) throw new Error("not a certificate");
    return pem;
  },
});

function certsFor(row: ServiceRow): SnsCertPort {
  return {
    get: async (url) => (row.practice && url === PRACTICE_CERT_URL && practiceAllowed() ? practiceCertPem() : realCerts.get(url)),
  };
}

/** Only at the pinned topic's own region's SNS host (checked again here, as the reader does). */
const confirmPortFor = (topicArn: string): ConfirmPort => ({
  async confirm(url) {
    if (!awsSnsUrl(url, false, topicArn)) throw new Error("not this topic's SNS address");
    const res = await (deliveryFetch() ?? fetch)(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`the confirmation answered ${res.status}`);
  },
});

export async function handleServiceReport(db: Db, serviceId: string, rawBody: string, headers: ReportHeaders): Promise<ReportAnswer | null> {
  const row = await getServiceRow(db, serviceId);
  if (!row || row.archivedAt) return null;
  const source = reportSourceOf(row);
  const onReport = async (report: ProviderReport) => {
    await applyReport(db, report, { serviceId: row.id });
    // Postmark's own unsubscribe handling needs its SubscriptionChange webhook: the page says so until one has come.
    if (report.provider === "postmark" && report.deliveryId.includes(":SubscriptionChange:") && !row.reportsSettings.subscription_seen_at) {
      await db.update(mailServices).set({ reportsSettings: sql`${mailServices.reportsSettings} || ${JSON.stringify({ subscription_seen_at: new Date().toISOString() })}::jsonb` }).where(eq(mailServices.id, row.id));
    }
  };
  switch (source) {
    case "ses":
      return handleSnsReport({
        rawBody,
        headers,
        topicArn: row.reportsSettings.topic_arn,
        certs: certsFor(row),
        confirm: confirmPortFor(row.reportsSettings.topic_arn ?? ""),
        onReport,
        onConfirmed: async () => {
          await db.update(mailServices).set({ reportsSettings: sql`${mailServices.reportsSettings} || ${JSON.stringify({ confirmed_at: new Date().toISOString() })}::jsonb` }).where(eq(mailServices.id, row.id));
        },
      });
    case "postmark": {
      const password = row.reportsBox ? openReportsPassword(row.id, row.reportsBox) : null;
      return handlePostmarkReport({ rawBody, headers, credentials: row.reportsSettings.user && password ? { user: row.reportsSettings.user, password } : null, onReport });
    }
    case "sendgrid":
      return handleSendgridReport({ rawBody, headers, publicKey: row.practice ? practicePublicKey() : row.reportsSettings.public_key, onReport });
    default:
      return { status: 503, body: { error: "mail reports are not set up" } };
  }
}

export async function serviceReportResponse(req: Request, serviceId: string): Promise<Response> {
  const answer = await handleServiceReport(getDb(), serviceId, await req.text(), req.headers);
  if (!answer) return Response.json({ error: "no such mail service" }, { status: 404, headers: { "cache-control": "no-store" } });
  return Response.json(answer.body, { status: answer.status, headers: { "cache-control": "no-store" } });
}
