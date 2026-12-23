import { and, eq, isNull } from "drizzle-orm";
import { finishMail, unsubscribeHeaders } from "@codefox/shared/email/envelope.ts";
import { env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { mailServices, sendingDomains, type SubjectTest } from "@/lib/db/schema";
import { designContext, personValues, previewUnsubscribeUrl } from "@/lib/design/context";
import { checkDocument } from "@/lib/design/document";
import { canvasFooterHtml, renderEmail } from "@/lib/design/render";
import { defaultSender, senderOf } from "@/lib/mail/senders";
import { getTracking } from "@/lib/tracking/setting";
import { scoreSpam, visibleText, type SpamContext, type SpamMessage, type SpamResult } from "./rules";

/** It advises and never stops a send. */
export interface SpamTarget {
  document: unknown;
  subject: string;
  /** Null: the default sender, when there is one. */
  senderId: string | null;
  reader?: { name: string | null; email: string } | null;
}

export interface SpamChecker {
  check(message: SpamMessage, context: SpamContext): Promise<SpamResult>;
}

export const builtInChecker: SpamChecker = { check: async (m, c) => scoreSpam(m, c) };

const SAMPLE = { name: "Sam Reader", email: "sam.reader@example.com" };

/** Null when its design cannot be read (the check stage already says so). */
export async function spamMessage(dbx: DbOrTx, target: SpamTarget): Promise<{ message: SpamMessage; domainId: string | null } | null> {
  const ctx = await designContext(dbx);
  const { document } = checkDocument(target.document, { attributeKeys: new Set(ctx.attributeKeys) });
  if (!document) return null;
  const sender = target.senderId ? await senderOf(dbx, target.senderId) : await defaultSender(dbx);
  const unsubscribe = previewUnsubscribeUrl();
  const look = { ...ctx, unsubscribeUrl: unsubscribe, values: personValues(target.reader ?? SAMPLE, ctx.company.name) };
  const { html, text } = renderEmail(document, { ...look, ...(target.subject.trim() ? { subject: target.subject } : {}) }, { lint: false });
  // Without the footer Growth adds to every email.
  const writtenChars = Math.max(0, visibleText(html).length - visibleText(canvasFooterHtml(document, look)).length);
  const finished = finishMail({ from: sender ? `${sender.name} <${sender.email}>` : "", to: SAMPLE.email, subject: target.subject, html, text, headers: unsubscribeHeaders(unsubscribe, { oneClick: true }) });
  return { message: { subject: finished.subject, html: finished.html, text: finished.text, headers: finished.headers, writtenChars }, domainId: sender?.domainId ?? null };
}

async function contextOf(dbx: DbOrTx, domainId: string | null): Promise<SpamContext> {
  const [main] = await dbx.select({ name: mailServices.name }).from(mailServices).where(and(eq(mailServices.use, "main"), isNull(mailServices.archivedAt))).limit(1);
  const [domain] = domainId ? await dbx.select({ domain: sendingDomains.domain, status: sendingDomains.status, checks: sendingDomains.checks }).from(sendingDomains).where(eq(sendingDomains.id, domainId)).limit(1) : [];
  const tracking = await getTracking(dbx);
  return {
    senderDomain: domain?.domain ?? null,
    domainPasses: domain ? domain.status === "passing" : null,
    serviceName: main?.name ?? "its mail service",
    dmarcPolicy: domain?.checks?.dmarc?.policy ?? null,
    trackingHost: tracking.on ? new URL(env().BASE_URL).hostname.toLowerCase() : null,
  };
}

export async function checkSpam(dbx: DbOrTx, target: SpamTarget, checker: SpamChecker = builtInChecker): Promise<SpamResult | null> {
  const made = await spamMessage(dbx, target);
  if (!made) return null;
  return checker.check(made.message, await contextOf(dbx, made.domainId));
}

export type SpamVersion = "a" | "b" | "c";

export async function campaignSpamTargets(
  dbx: DbOrTx,
  campaign: { id: string; document: unknown; subject: string; senderId: string | null; subjectTest: SubjectTest | null },
  reader?: SpamTarget["reader"],
): Promise<Array<{ key: SpamVersion; target: SpamTarget }>> {
  const { getVersions, otherKeys, readTest } = await import("@/lib/campaigns/versions");
  const a: SpamTarget = { document: campaign.document, subject: campaign.subject, senderId: campaign.senderId, reader };
  const test = readTest(campaign.subjectTest);
  if (!test) return [{ key: "a", target: a }];
  const docs = test.what === "body" ? await getVersions(dbx, campaign.id) : {};
  return [
    { key: "a", target: a },
    ...otherKeys(test).map((key) => ({
      key,
      target: {
        ...a,
        ...(test.what === "subject" ? { subject: (key === "b" ? test.subject : test.c?.subject) ?? "" } : {}),
        ...(test.what === "sender" ? { senderId: (key === "b" ? test.b?.senderId : test.c?.senderId) ?? null } : {}),
        ...(test.what === "body" ? { document: docs[key] ?? campaign.document } : {}),
      },
    })),
  ];
}

export async function campaignSpam(dbx: DbOrTx, campaign: Parameters<typeof campaignSpamTargets>[1], reader?: SpamTarget["reader"]): Promise<Array<{ key: SpamVersion; result: SpamResult | null }>> {
  const targets = await campaignSpamTargets(dbx, campaign, reader);
  return Promise.all(targets.map(async (t) => ({ key: t.key, result: await checkSpam(dbx, t.target) })));
}

/** A when none can be read. */
export function worstOf<T extends { result: { score: number } | null }>(versions: readonly T[]): T | null {
  return versions.reduce<T | null>((worst, v) => (v.result && (!worst?.result || v.result.score > worst.result.score) ? v : worst), null);
}

/** The check never stops a send, so one that fails for any reason keeps nothing rather than refuse the release. */
export async function frozenSpam(dbx: DbOrTx, target: SpamTarget): Promise<{ score: number; band: SpamResult["band"] } | null> {
  try {
    const r = await checkSpam(dbx, target);
    return r ? { score: r.score, band: r.band } : null;
  } catch (err) {
    console.warn("[delivery] the spam check could not run at release:", err instanceof Error ? err.message : err);
    return null;
  }
}

/** Kept with its version, so a sent campaign's page says which of its emails the score is for. */
export async function frozenSpamOfVersions(dbx: DbOrTx, versions: ReadonlyArray<{ key: SpamVersion; target: SpamTarget }>): Promise<{ score: number; band: SpamResult["band"]; version?: SpamVersion } | null> {
  const scored = await Promise.all(versions.map(async (v) => ({ key: v.key, result: await frozenSpam(dbx, v.target) })));
  const worst = worstOf(scored);
  if (!worst?.result) return null;
  return { ...worst.result, ...(versions.length > 1 ? { version: worst.key } : {}) };
}
