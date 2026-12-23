import { and, eq, inArray, ne } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { postTargets, replies } from "@/lib/db/schema";
import type { AccountRow } from "@/lib/social/accounts";
import { isSocialError, kindOfStatus, redact, SocialError } from "@/lib/social/errors";
import type { SocialResponse } from "@/lib/social/http";
import type { Found, NetworkId, Outcome } from "@/lib/social/networks/types";
import { Unreadable } from "@/lib/social/routes";
import type { Heard, OwnReader, ReadableState, ReplyCtx } from "./types";

export type OwnReading = Pick<OwnReader, "readable" | "read" | "again" | "reply" | "find"> & { network: NetworkId | "any" };

/** Publishing goes on. */
export class NeedsPermission extends Error {
  constructor(readonly words: string) {
    super(words);
  }
}

/** The network's own words, redacted. */
export function readFailure(res: SocialResponse, network: string): SocialError {
  let said = "";
  try {
    const b = res.json<{ error?: string | { message?: string }; message?: string; error_description?: string }>();
    said = (typeof b.error === "object" ? b.error?.message : b.error) ?? b.message ?? b.error_description ?? "";
  } catch {
  }
  const wait = Number(res.headers["retry-after"] ?? "");
  const retry = res.status === 429 ? new Date(Date.now() + (Number.isFinite(wait) && wait > 0 ? wait : 15 * 60) * 1000) : undefined;
  return new SocialError(kindOfStatus(res.status, { wrote: false }), redact(said || `${network} answered ${res.status}.`), retry);
}

export async function postsByRemote(db: Db, account: Pick<AccountRow, "id">, remoteIds: readonly (string | null | undefined)[]): Promise<Map<string, string>> {
  const ids = [...new Set(remoteIds.filter((x): x is string => !!x))];
  if (!ids.length) return new Map();
  const rows = await db.select({ postId: postTargets.postId, remoteId: postTargets.remoteId }).from(postTargets).where(and(eq(postTargets.accountId, account.id), inArray(postTargets.remoteId, ids)));
  return new Map(rows.filter((r) => r.remoteId).map((r) => [r.remoteId!, r.postId]));
}

export function textOf(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>\s*<p[^>]*>/gi, "\n\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&(#\d+|#x[\da-f]+|amp|lt|gt|quot|apos|nbsp);/gi, (all, e: string) => {
      const k = e.toLowerCase();
      if (k.startsWith("#")) {
        const n = k.startsWith("#x") ? parseInt(k.slice(2), 16) : Number(k.slice(1));
        // Past Unicode's last character, or half a surrogate pair: the replacement character, never a throw.
        return Number.isInteger(n) && n >= 0 && n <= 0x10ffff && (n < 0xd800 || n > 0xdfff) ? String.fromCodePoint(n) : "\uFFFD";
      }
      return ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " } as Record<string, string>)[k] ?? all;
    })
    .trim();
}

export const linksOf = (html: string): string[] => [...html.matchAll(/href="([^"]+)"/gi)].map((m) => m[1]!).filter((u) => /^https?:/i.test(u));

export const OK: ReadableState = "ok";

export const oldestFirst = (heard: Heard[]): Heard[] => [...heard].sort((a, b) => (a.publishedAt?.getTime() ?? 0) - (b.publishedAt?.getTime() ?? 0));

/** With "wrote" set: a server error after the answer was sent is in doubt (it may have taken it), never "did not go". */
export function sendFailure(res: SocialResponse, network: string): Outcome {
  const err = readFailure(res, network);
  const kind = res.status >= 500 ? "in_doubt" : err.kind;
  return { kind, detail: err.detail, ...(err.retryAfter ? { retryAfter: err.retryAfter } : {}) };
}

export function thrownOutcome(err: unknown): Outcome {
  if (err instanceof Unreadable) return { kind: "auth", detail: err.detail, unreadable: true };
  if (isSocialError(err)) return { kind: err.kind, detail: err.detail, ...(err.retryAfter ? { retryAfter: err.retryAfter } : {}) };
  throw err;
}

/** The exact words, made since the first attempt (a minute's slack for clocks). */
export const sameAnswer = (text: string | null | undefined, at: string | number | null | undefined, words: string, since: Date): boolean =>
  (text ?? "").trim() === words.trim() && (at === null || at === undefined || new Date(at).getTime() >= since.getTime() - 60_000);

/** The first attempt, less a minute's slack for clocks. */
export const searchFrom = (t: Pick<ReplyCtx, "firstAttemptAt">): number => t.firstAttemptAt.getTime() - 60_000;

/** Past them, nobody can tell. */
export const FIND_PAGES = 10;

export interface Said {
  remoteId: string;
  mine: boolean;
  text: string | null | undefined;
  at: string | number | null | undefined;
  url: string;
}

/**
 * For a network with no key for an answer (LinkedIn, Meta): among the account's own comments since the first attempt,
 * less any another answer already holds. Two or more cannot be told apart. None is absent only when the search read
 * back past the first attempt or to the list's end (`complete`).
 */
export async function byWords(db: Db, t: Pick<ReplyCtx, "replyId" | "text" | "firstAttemptAt">, said: readonly Said[], complete: boolean): Promise<Found> {
  const hits = said.filter((s) => s.mine && sameAnswer(s.text, s.at, t.text, t.firstAttemptAt));
  const ids = [...new Set(hits.map((h) => h.remoteId))];
  const held = ids.length ? new Set((await db.select({ id: replies.remoteId }).from(replies).where(and(inArray(replies.remoteId, ids), ne(replies.id, t.replyId)))).map((r) => r.id)) : new Set<string | null>();
  const left = [...new Map(hits.filter((h) => !held.has(h.remoteId)).map((h) => [h.remoteId, h])).values()];
  if (left.length > 1) return "cannot_tell";
  const [hit] = left;
  if (hit) return { found: { remoteId: hit.remoteId, url: hit.url, at: hit.at === null || hit.at === undefined ? new Date() : new Date(hit.at) } };
  return complete ? "absent" : "cannot_tell";
}
