import { and, desc, eq, gt, inArray, isNotNull, or } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import type { DbOrTx } from "@/lib/db/client";
import { contacts, prospectReasons, type ReasonKind } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { ensureProspect } from "./prospects";
import { REASON_COPY } from "./words";

/**
 * About a person, or a company (`company_key`, its registrable domain: it shows beside every person there). No link
 * inside: a link goes in the source, http or https only.
 */

export const REASON_KEEP_DAYS = 60;
export const REASON_KINDS: readonly ReasonKind[] = ["signal", "job_ad", "news", "reply", "event", "person", "agent", "score", "activity"];

const LINK_INSIDE = /(https?:\/\/|www\.|\b[a-z0-9-]+\.(com|net|org|io|co|ai|uk|de|za|example)\b\/?)/i;
const DOMAIN = /^(?=.{3,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export interface ReasonInput {
  contactId?: string | null;
  companyKey?: string | null;
  kind: ReasonKind;
  words: string;
  sourceUrl?: string | null;
  sourceRef?: string | null;
  seenAt?: Date | null;
}

/** What is wrong with a reason before it is kept, in the sentence a person reads, or null. */
export function reasonProblem(input: ReasonInput): string | null {
  const words = input.words.trim();
  if (!input.contactId && !input.companyKey) return REASON_COPY.whom;
  if (input.companyKey && !DOMAIN.test(input.companyKey.trim().toLowerCase())) return REASON_COPY.domain;
  if (!REASON_KINDS.includes(input.kind)) return REASON_COPY.kind;
  if (words.length < 3 || words.length > 140) return REASON_COPY.length;
  if (LINK_INSIDE.test(words) || /javascript:/i.test(words)) return REASON_COPY.link;
  if (input.sourceUrl) {
    let url: URL | null = null;
    try {
      url = new URL(input.sourceUrl);
    } catch {
      url = null;
    }
    if (!url || (url.protocol !== "https:" && url.protocol !== "http:") || input.sourceUrl.length > 2000) return REASON_COPY.source;
  }
  if (input.sourceRef && input.sourceRef.length > 200) return REASON_COPY.ref;
  return null;
}

/** Writes the activity log with ids only. */
export async function addReason(
  dbx: DbOrTx,
  by: User | null,
  input: ReasonInput,
  opts: { source?: "person" | "agent" | "listening" | "scoring" | "acquisition"; now?: Date } = {},
): Promise<Refused | { id: string }> {
  const problem = reasonProblem(input);
  if (problem) return { error: problem };
  const now = opts.now ?? new Date();
  let prospectId: string | null = null;
  if (input.contactId) {
    const [c] = await dbx.select({ id: contacts.id }).from(contacts).where(eq(contacts.id, input.contactId));
    if (!c) return { error: REASON_COPY.noContact };
    prospectId = (await ensureProspect(dbx, input.contactId, opts.source ?? (by?.kind === "agent" ? "agent" : "person"))).id;
  }
  const seen = input.seenAt ?? now;
  const id = newId("rsn");
  await dbx.insert(prospectReasons).values({
    id,
    prospectId,
    companyKey: input.contactId ? null : input.companyKey!.trim().toLowerCase(),
    kind: input.kind,
    words: input.words.trim(),
    sourceUrl: input.sourceUrl ?? null,
    sourceRef: input.sourceRef ?? null,
    seenAt: seen,
    expiresAt: new Date(seen.getTime() + REASON_KEEP_DAYS * 86_400_000),
    addedBy: by?.id ?? null,
  });
  await writeAudit(dbx, {
    actor: by ? { type: "user", id: by.id } : { type: "system" },
    action: "outreach.reason_added",
    targetType: prospectId ? "prospect" : "company",
    targetId: prospectId ?? input.companyKey!.trim().toLowerCase(),
    meta: { kind: input.kind },
  });
  return { id };
}

export interface ReasonRow {
  id: string;
  kind: ReasonKind;
  words: string;
  sourceUrl: string | null;
  seenAt: Date;
  company: boolean;
}

/** Still in force, newest first, by prospect id. */
export async function reasonsFor(dbx: DbOrTx, rows: readonly { prospectId: string | null; domain: string | null }[], now: Date = new Date()): Promise<Map<string, ReasonRow[]>> {
  const ids = rows.map((r) => r.prospectId).filter((v): v is string => Boolean(v));
  const domains = [...new Set(rows.map((r) => r.domain).filter((v): v is string => Boolean(v)))];
  const out = new Map<string, ReasonRow[]>();
  if (ids.length === 0 && domains.length === 0) return out;
  const found = await dbx
    .select()
    .from(prospectReasons)
    .where(
      and(
        gt(prospectReasons.expiresAt, now),
        or(ids.length ? inArray(prospectReasons.prospectId, ids) : undefined, domains.length ? and(isNotNull(prospectReasons.companyKey), inArray(prospectReasons.companyKey, domains)) : undefined),
      ),
    )
    .orderBy(desc(prospectReasons.seenAt));
  for (const r of rows) {
    const key = r.prospectId ?? `@${r.domain}`;
    const mine = found.filter((f) => (r.prospectId && f.prospectId === r.prospectId) || (r.domain && f.companyKey === r.domain));
    out.set(key, mine.map((f) => ({ id: f.id, kind: f.kind, words: f.words, sourceUrl: f.sourceUrl, seenAt: f.seenAt, company: f.companyKey !== null })));
  }
  return out;
}
