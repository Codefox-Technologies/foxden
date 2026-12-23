import { createHmac } from "node:crypto";
import { asc, inArray, sql } from "drizzle-orm";
import { isEmail, normalizeEmail } from "@/lib/audience/email";
import { env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { contacts } from "@/lib/db/schema";
import { mailbox, mailboxSql } from "@/lib/feedback/mailbox";
import { openBox, sealBox } from "@/lib/links/secrets";
import type { PersonSubject } from "../types";

/**
 * Who a person's request is about: an email address, matched as one mailbox (`mailbox()`: case, a `+tag`, Gmail's
 * dots and domains), and the social handles given. The address never goes in an address bar, a log or a job: the
 * page's address carries the subject sealed under Growth's own key for one hour, and an activity entry carries an
 * HMAC of the mailbox.
 */

export const HANDLE_NETWORKS = { bluesky: "Bluesky", mastodon: "Mastodon", linkedin: "LinkedIn", reddit: "Reddit", hacker_news: "Hacker News", facebook: "Facebook", instagram: "Instagram" } as const;
export type HandleNetwork = keyof typeof HANDLE_NETWORKS;

export const HANDLES_MAX = 10;
const REF_TTL_MS = 60 * 60 * 1000;
const SALT = "growth.compliance-subject";

export interface SubjectInput {
  email: string;
  handles: string[];
}

/** Lower case, with no leading @. */
export function handleOf(raw: string): { network: HandleNetwork; handle: string } | null {
  const at = raw.indexOf(":");
  if (at < 1) return null;
  const network = raw.slice(0, at).trim().toLowerCase();
  const handle = raw.slice(at + 1).trim().replace(/^@/u, "").toLowerCase();
  if (!(network in HANDLE_NETWORKS) || !handle || handle.length > 200 || /\s/u.test(handle)) return null;
  return { network: network as HandleNetwork, handle };
}

export function readSubjectInput(email: unknown, handles: unknown): SubjectInput | { error: string } {
  if (typeof email !== "string" || !isEmail(email.trim())) return { error: "Give the person's email address." };
  const list = (Array.isArray(handles) ? handles : typeof handles === "string" && handles.trim() ? handles.split(/[\n,]+/u) : []).map((h) => (typeof h === "string" ? h.trim() : "")).filter(Boolean);
  if (list.length > HANDLES_MAX) return { error: `At most ${HANDLES_MAX} handles in one request.` };
  const read = list.map(handleOf);
  const bad = list.find((_, i) => read[i] === null);
  if (bad !== undefined) return { error: `A handle is a network and a handle, such as bluesky:ana.bsky.social; "${bad.slice(0, 60)}" is not one.` };
  return { email: normalizeEmail(email), handles: [...new Set(read.map((h) => `${h!.network}:${h!.handle}`))] };
}

export async function subjectOf(dbx: DbOrTx, input: SubjectInput): Promise<PersonSubject> {
  const box = mailbox(input.email);
  const rows = await dbx
    .select({ id: contacts.id, email: contacts.normalizedEmail })
    .from(contacts)
    .where(sql`${mailboxSql(sql`${contacts.normalizedEmail}`)} = ${box}`)
    .orderBy(asc(contacts.createdAt), asc(contacts.id));
  return { mailboxes: [...new Set([box, input.email, ...rows.map((r) => r.email)])], contactIds: rows.map((r) => r.id), handles: input.handles };
}

export async function contactsOf(dbx: DbOrTx, ids: readonly string[]) {
  return ids.length ? dbx.select().from(contacts).where(inArray(contacts.id, [...ids])).orderBy(asc(contacts.createdAt), asc(contacts.id)) : [];
}

/** A reference to the subject for the person's page: sealed under Growth's key, for one hour. */
export function subjectRef(input: SubjectInput, now: number = Date.now()): string {
  return Buffer.from(sealBox(JSON.stringify({ e: input.email, h: input.handles, x: now + REF_TTL_MS }), { salt: SALT })).toString("base64url");
}

/** What a reference holds while it is good, or null (expired, or not one this server sealed). */
export function readSubjectRef(ref: string, now: number = Date.now()): SubjectInput | null {
  if (!/^[A-Za-z0-9_-]{20,4000}$/u.test(ref)) return null;
  const opened = openBox(Buffer.from(ref, "base64url").toString("utf8"), { salt: SALT });
  if (!opened) return null;
  try {
    const v = JSON.parse(opened) as { e?: unknown; h?: unknown; x?: unknown };
    if (typeof v.e !== "string" || !Array.isArray(v.h) || typeof v.x !== "number" || v.x < now) return null;
    return { email: v.e, handles: v.h.filter((h): h is string => typeof h === "string") };
  } catch {
    return null;
  }
}

/**
 * The subject key an activity entry carries: an HMAC under the app's secret, never a plain digest any row could help
 * undo. `subjectKeysOf` gives it under every secret the app still reads, to find an earlier request.
 */
export const subjectKeysOf = (address: string): string[] => {
  const e = env();
  return [e.APP_SECRET, ...e.APP_SECRET_PREVIOUS].map((secret) => createHmac("sha256", secret).update(`growth-compliance-subject:${mailbox(address)}`).digest("hex").slice(0, 32));
};
export const subjectKey = (address: string): string => subjectKeysOf(address)[0]!;
