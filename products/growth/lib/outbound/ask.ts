import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { companyName } from "@/lib/company/name";
import type { Db, DbOrTx } from "@/lib/db/client";
import { channelPermissions, contacts, enrolments, enrolmentSteps, type ChannelPermissionState } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { linkTokens } from "@/lib/links/secrets";
import { ASK_COPY } from "./words";
import { stopFor } from "./engine/stop";
import { noToAllEmail } from "./no";
import { ASK_WAIT_DAYS, type DecidePerson } from "./rules/decide";
import { ruleFor } from "./rules/store";

/**
 * "Yes" writes a granted `outreach` agreement (evidence a tool must never invent, so no tool writes one); "No" writes
 * `refused`, stops all email to the person, and they are never asked again. Opening the page changes nothing (a mail
 * scanner opens links too). The token never expires while the company keeps the contact: an answer must be able to
 * arrive months later.
 */

const ask = linkTokens("growth-outreach-ask");

const ID = /^[a-z]{3}_[A-Za-z0-9]{8,40}$/;
const SIGNATURE = /^[A-Za-z0-9_-]{43}$/;

export function askToken(parts: { enrolmentId: string; contactId: string }): string {
  return `${parts.enrolmentId}.${parts.contactId}.${ask.mint([parts.enrolmentId, parts.contactId])}`;
}

/** Null when it is not one this server signed. */
export function readAskToken(token: string): { enrolmentId: string; contactId: string } | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [enrolmentId, contactId, signature] = parts as [string, string, string];
  if (!ID.test(enrolmentId) || !ID.test(contactId) || !SIGNATURE.test(signature)) return null;
  return ask.verify([enrolmentId, contactId], signature) ? { enrolmentId, contactId } : null;
}

export const askPath = (token: string): string => `/ask/${token}`;

export async function askView(dbx: DbOrTx, parts: { enrolmentId: string; contactId: string }): Promise<{ company: string; words: string; to: string | null } | null> {
  const [row] = await dbx
    .select({ region: enrolments.region, address: enrolments.address })
    .from(enrolments)
    .where(eq(enrolments.id, parts.enrolmentId));
  if (!row) return null;
  const rule = await ruleFor(dbx, row.region);
  // When the rule changed or was turned off after the ask went, the words the ask was sent with, so a No is never lost.
  const words = rule.rule.must_carry.consent_ask ?? (await sentAskWords(dbx, parts.enrolmentId));
  if (!words) return null;
  const [contact] = await dbx.select({ firstName: contacts.firstName, lastName: contacts.lastName }).from(contacts).where(eq(contacts.id, parts.contactId));
  // Erased: there is nobody to record an answer for.
  if (!contact) return null;
  const to = [contact.firstName, contact.lastName].filter(Boolean).join(" ") || row.address || null;
  return { company: await companyName(dbx), words, to };
}

async function sentAskWords(dbx: DbOrTx, enrolmentId: string): Promise<string | null> {
  const [step] = await dbx
    .select({ text: enrolmentSteps.text })
    .from(enrolmentSteps)
    .where(and(eq(enrolmentSteps.enrolmentId, enrolmentId), sql`${enrolmentSteps.text} LIKE ${`%\n\n${ASK_COPY.answerLine} %/ask/%`}`))
    .limit(1);
  const words = step?.text?.split(`\n\n${ASK_COPY.answerLine} `)[0]?.trim();
  return words || null;
}

/** The state is whatever the newest row says. */
export async function latestAgreement(dbx: DbOrTx, contactId: string, channel: "outreach" | "whatsapp"): Promise<{ state: ChannelPermissionState; at: Date; wording: string | null } | null> {
  const [row] = await dbx
    .select({ state: channelPermissions.state, at: channelPermissions.at, wording: channelPermissions.wording })
    .from(channelPermissions)
    .where(and(eq(channelPermissions.contactId, contactId), eq(channelPermissions.channel, channel)))
    .orderBy(desc(channelPermissions.at))
    .limit(1);
  return row ?? null;
}

export type AskEvidence = Record<string, string | number | boolean | null> & {
  time: string;
  from: "ask_page";
  browser: string | null;
};

/** A second answer changes nothing. Called only from the public route, in one transaction. */
export async function answerAsk(
  db: Db,
  parts: { enrolmentId: string; contactId: string },
  choice: "yes" | "no",
  evidence: { browser: string | null; at?: Date },
): Promise<Refused | { answered: "granted" | "refused" | "already"; state: ChannelPermissionState }> {
  return db.transaction(async (tx) => {
    const view = await askView(tx, parts);
    if (!view) return { error: ASK_COPY.badLink.title };
    // A No is taken every time, whatever is on record: it is the person's own, and stops them. "One answer" holds for a
    // Yes only.
    const before = await latestAgreement(tx, parts.contactId, "outreach");
    if (choice === "yes" && before && before.state !== "withdrawn" && before.state !== "lifted") return { answered: "already", state: before.state };
    if (choice === "no" && before?.state === "refused") {
      await noToAllEmail(tx, parts, { userId: null, via: "system" }, { at: evidence.at ?? new Date() });
      return { answered: "already", state: "refused" };
    }
    const at = evidence.at ?? new Date();
    const record: AskEvidence = { time: at.toISOString(), from: "ask_page", browser: evidence.browser };
    // The row as one variable: drizzle's `values` typing reads a column literally named `at` as the array method.
    const row: typeof channelPermissions.$inferInsert = {
      id: newId("chp"),
      contactId: parts.contactId,
      channel: "outreach",
      state: choice === "yes" ? "granted" : "refused",
      wording: view.words,
      source: "ask_page",
      evidence: record,
      recordedBy: null,
      at,
    };
    await tx.insert(channelPermissions).values(row);
    if (choice === "no") await noToAllEmail(tx, parts, { userId: null, via: "system" }, { at });
    await writeAudit(tx, {
      actor: { type: "system" },
      action: choice === "yes" ? "outreach.agreement_granted" : "outreach.agreement_refused",
      targetType: "contact",
      targetId: parts.contactId,
      meta: { channel: "outreach", source: "ask_page" },
    });
    return { answered: choice === "yes" ? "granted" : "refused", state: choice === "yes" ? "granted" : "refused" };
  });
}

export const askThanks = (choice: "yes" | "no") => (choice === "yes" ? ASK_COPY.thanks.yes : ASK_COPY.thanks.no);

/** Null when the enrolment's rule has no ask (it changed since), so nothing goes on a guess. */
export async function askMessage(dbx: DbOrTx, parts: { enrolmentId: string; contactId: string }, base: string): Promise<{ text: string; link: string } | null> {
  const view = await askView(dbx, parts);
  if (!view) return null;
  const link = new URL(askPath(askToken(parts)), base).toString();
  return { text: askText(view.words, link), link };
}

export const askText = (words: string, link: string): string => `${words}\n\n${ASK_COPY.answerLine} ${link}`;

const AS_ASK = sql`${enrolments.frozen}->>'decision' = 'ask_once'`;

/**
 * Closed for good once they said No or one ask went unanswered for its 30 days (never asked again, by any sequence);
 * else when the ask went, while it waits; else null. A No a manager lifted starts it again: only what was asked since
 * counts.
 */
export async function askState(dbx: DbOrTx, contactId: string): Promise<DecidePerson["ask"]> {
  const agreed = await latestAgreement(dbx, contactId, "outreach");
  const since = agreed?.state === "lifted" ? agreed.at.toISOString() : "-infinity";
  const [sent] = await dbx
    .select({ at: sql<Date | null>`min(coalesce(${enrolmentSteps.doneAt}, ${enrolmentSteps.dueAt}))`.mapWith((v) => (v ? new Date(v as string) : null)) })
    .from(enrolmentSteps)
    .innerJoin(enrolments, eq(enrolments.id, enrolmentSteps.enrolmentId))
    // An ask in a provider's hands (claimed, or in doubt) has gone as far as a second ask is concerned.
    .where(and(eq(enrolments.contactId, contactId), AS_ASK, inArray(enrolmentSteps.state, ["sent", "claimed", "in_doubt"]), sql`coalesce(${enrolmentSteps.doneAt}, ${enrolmentSteps.dueAt}) > ${since}::timestamptz`));
  const sentAt = sent?.at ?? null;
  if (agreed?.state === "refused") return { sentAt, closed: "refused" };
  const [unanswered] = await dbx
    .select({ id: enrolments.id })
    .from(enrolments)
    .where(and(eq(enrolments.contactId, contactId), eq(enrolments.stopReason, "asked_once_no_answer"), sql`${enrolments.stoppedAt} > ${since}::timestamptz`))
    .limit(1);
  if (unanswered) return { sentAt, closed: "no_answer" };
  return sentAt ? { sentAt, closed: null } : null;
}

/** A second call finds nothing. */
export async function closeUnansweredAsks(db: Db, now: Date = new Date()): Promise<string[]> {
  const before = new Date(now.getTime() - ASK_WAIT_DAYS * 86_400_000);
  return db.transaction(async (tx) => {
    const due = await tx
      .selectDistinct({ id: enrolments.id })
      .from(enrolments)
      .innerJoin(enrolmentSteps, eq(enrolmentSteps.enrolmentId, enrolments.id))
      .where(
        and(
          inArray(enrolments.state, ["active", "paused", "waiting"]),
          AS_ASK,
          eq(enrolmentSteps.state, "sent"),
          sql`coalesce(${enrolmentSteps.doneAt}, ${enrolmentSteps.dueAt}) <= ${before.toISOString()}::timestamptz`,
          sql`coalesce((SELECT p.state FROM channel_permissions p WHERE p.contact_id = ${enrolments.contactId} AND p.channel = 'outreach' ORDER BY p.at DESC LIMIT 1), 'lifted') = 'lifted'`,
        ),
      );
    for (const row of due) await stopFor(tx, { enrolmentId: row.id }, "asked_once_no_answer", { userId: null, via: "system" }, { at: now });
    return due.map((r) => r.id);
  });
}
