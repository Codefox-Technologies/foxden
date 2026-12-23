import { and, eq, isNull } from "drizzle-orm";
import { publicBase } from "@/lib/campaigns/tokens";
import type { Db } from "@/lib/db/client";
import { enrolmentSteps, enrolments, outreachEvents } from "@/lib/db/schema";
import { linkTokens } from "@/lib/links/secrets";
import { AUTOMATIC_WITHIN_MS, clientOf } from "@/lib/tracking/record";
import { clickActivity } from "./activity";

/**
 * Off by default for deliverability; an untracked body goes byte for byte as written. The redirect reads the address
 * from the step row, never from the request. A click within 60 seconds of the send is `automatic` (likely a mail
 * scanner) and sets no `clicked_at`. An open or a click never stops a sequence and is never a reply.
 */

export interface TrackInput {
  stepRowId: string;
  text: string;
  opens: boolean;
  clicks: boolean;
  /**
   * The signature and the foot: carried in the HTML part as written, never rewritten, and not part of the answer's
   * `text`.
   */
  tail?: string;
  baseUrl?: string;
}

export interface TrackedBody {
  text: string;
  /** Null for an untracked email. */
  html: string | null;
  /** By position, as written; empty when nothing was rewritten. */
  links: string[];
  tracked: boolean;
}

const opens = linkTokens("outreach-open");
const clicks = linkTokens("outreach-click");
const ID = /^esr_[A-Za-z0-9]{8,40}$/;
const SIGNATURE = /^[A-Za-z0-9_-]{43}$/;
const MAX_LINKS = 50;

export const outreachOpenToken = (stepRowId: string): string => `${stepRowId}.${opens.mint([stepRowId])}`;
export const outreachClickToken = (stepRowId: string, index: number): string => `${stepRowId}.${index}.${clicks.mint([stepRowId, String(index)])}`;

/** Null when this server did not sign it. */
export function readOutreachOpenToken(token: string): string | null {
  const parts = token.replace(/\.gif$/i, "").split(".");
  if (parts.length !== 2) return null;
  const [stepRowId, signature] = parts as [string, string];
  if (!ID.test(stepRowId) || !SIGNATURE.test(signature)) return null;
  return opens.verify([stepRowId], signature) ? stepRowId : null;
}

/** Null when this server did not sign it. */
export function readOutreachClickToken(token: string): { stepRowId: string; index: number } | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [stepRowId, index, signature] = parts as [string, string, string];
  if (!ID.test(stepRowId) || !/^(0|[1-9]\d{0,2})$/.test(index) || !SIGNATURE.test(signature)) return null;
  return clicks.verify([stepRowId, index], signature) ? { stepRowId, index: Number(index) } : null;
}

const LINK = /\bhttps?:\/\/[^\s<>"')\]]*[^\s<>"')\].,;:!?]/gi;

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The sequence's two switches, unless their rule says never. */
export function trackingFor(sequence: { opens: boolean; clicks: boolean }, rule: { tracking: "allowed" | "never" } | null): { opens: boolean; clicks: boolean } {
  return rule?.tracking === "never" ? { opens: false, clicks: false } : { opens: sequence.opens, clicks: sequence.clicks };
}

export function trackBody(input: TrackInput): TrackedBody {
  if (!input.opens && !input.clicks) return { text: input.text, html: null, links: [], tracked: false };
  const base = publicBase(input.baseUrl);
  const links: string[] = [];
  const pieces: Array<{ text: string; link: number | null }> = [];
  let from = 0;
  for (const m of input.text.matchAll(LINK)) {
    if (!input.clicks || links.length >= MAX_LINKS) break;
    pieces.push({ text: input.text.slice(from, m.index), link: null });
    pieces.push({ text: m[0], link: links.length });
    links.push(m[0]);
    from = m.index! + m[0].length;
  }
  pieces.push({ text: input.text.slice(from), link: null });
  const clickUrl = (i: number) => `${base}/oc/${outreachClickToken(input.stepRowId, i)}`;
  const text = pieces.map((p) => (p.link === null ? p.text : clickUrl(p.link))).join("");
  const body = pieces.map((p) => (p.link === null ? escapeHtml(p.text) : `<a href="${escapeHtml(clickUrl(p.link))}">${escapeHtml(p.text)}</a>`)).join("") + escapeHtml(input.tail ?? "");
  const picture = input.opens ? `<img src="${escapeHtml(`${base}/oo/${outreachOpenToken(input.stepRowId)}.gif`)}" width="1" height="1" alt="" style="display:block;border:0">` : "";
  const html = `<!DOCTYPE html><html><body><div style="white-space:pre-wrap;font-family:inherit">${body}</div>${picture}</body></html>`;
  return { text, html, links, tracked: true };
}

export async function recordOutreachOpen(db: Db, input: { stepRowId: string; at: Date; userAgent?: string | null }): Promise<boolean> {
  const [step] = await db.select({ id: enrolmentSteps.id, tracked: enrolmentSteps.tracked }).from(enrolmentSteps).where(eq(enrolmentSteps.id, input.stepRowId)).limit(1);
  if (!step?.tracked) return false;
  await db.transaction(async (tx) => {
    await tx.insert(outreachEvents).values({ stepRowId: step.id, kind: "open", at: input.at, client: clientOf(input.userAgent) });
    await tx.update(enrolmentSteps).set({ openedAt: input.at }).where(and(eq(enrolmentSteps.id, step.id), isNull(enrolmentSteps.openedAt)));
  });
  return true;
}

/** Null for a step or position that has none. */
export async function outreachDestination(db: Db, stepRowId: string, index: number): Promise<{ url: string; sentAt: Date | null } | null> {
  const [step] = await db.select({ links: enrolmentSteps.links, tracked: enrolmentSteps.tracked, doneAt: enrolmentSteps.doneAt }).from(enrolmentSteps).where(eq(enrolmentSteps.id, stepRowId)).limit(1);
  const url = step?.tracked ? step.links?.[index] : undefined;
  return url ? { url, sentAt: step!.doneAt } : null;
}

/**
 * An event always; only a click that is not automatic sets the step's first `clicked_at`. Answers whether it was
 * automatic.
 */
export async function recordOutreachClick(db: Db, input: { stepRowId: string; index: number; sentAt: Date | null; at: Date; userAgent?: string | null }): Promise<{ automatic: boolean }> {
  const automatic = input.sentAt !== null && input.at.getTime() - input.sentAt.getTime() < AUTOMATIC_WITHIN_MS;
  await db.transaction(async (tx) => {
    const [event] = await tx
      .insert(outreachEvents)
      .values({ stepRowId: input.stepRowId, kind: "click", linkIndex: input.index, at: input.at, client: clientOf(input.userAgent), automatic })
      .returning({ id: outreachEvents.id });
    if (automatic) return;
    await tx.update(enrolmentSteps).set({ clickedAt: input.at }).where(and(eq(enrolmentSteps.id, input.stepRowId), isNull(enrolmentSteps.clickedAt)));
    // The first click on each link of the step, never a scanner's.
    const [who] = await tx
      .select({ contactId: enrolments.contactId, sequenceId: enrolments.sequenceId, links: enrolmentSteps.links })
      .from(enrolmentSteps)
      .innerJoin(enrolments, eq(enrolments.id, enrolmentSteps.enrolmentId))
      .where(eq(enrolmentSteps.id, input.stepRowId))
      .limit(1);
    if (who && event) await clickActivity(tx, { eventId: event.id, stepRowId: input.stepRowId, index: input.index, contactId: who.contactId, sequenceId: who.sequenceId, url: who.links?.[input.index] ?? null, at: input.at });
  });
  return { automatic };
}
