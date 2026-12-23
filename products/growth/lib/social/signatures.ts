import { and, eq, inArray, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { posts, postSnippets, socialAccounts } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { HEAD } from "@/lib/brand/head";
import { NETWORKS } from "./networks";
import type { NetworkId } from "./networks/types";
import { SOCIAL_REFUSE } from "./words";

/**
 * Added at render. It changes every post to its account, so it is a manager's for a company account and its owner's
 * for a person's own, never an agent's.
 */

const SIGNATURE_MAX = 500;

const SIGNATURE_REFUSE = {
  long: `Keep a signature under ${SIGNATURE_MAX} characters.`,
  agent: `A signature changes every post to its account: a person who can manage ${HEAD.name} sets it, never an assistant.`,
  company: `Only a person who can manage ${HEAD.name} sets a company account's signature.`,
  own: "Only its owner sets the signature of a person's own account.",
} as const;

export async function signaturesOf(dbx: DbOrTx, accountIds: readonly string[]): Promise<Map<string, string>> {
  if (!accountIds.length) return new Map();
  const rows = await dbx.select({ accountId: postSnippets.accountId, words: postSnippets.words }).from(postSnippets).where(and(eq(postSnippets.kind, "signature"), inArray(postSnippets.accountId, [...accountIds])));
  return new Map(rows.map((r) => [r.accountId!, r.words]));
}

export function signatureRefusal(by: User, account: { ownerId: string | null }): string | null {
  if (by.kind === "agent") return SIGNATURE_REFUSE.agent;
  if (account.ownerId) return account.ownerId === by.id ? null : SIGNATURE_REFUSE.own;
  return canManage(by) ? null : SIGNATURE_REFUSE.company;
}

/** Empty words remove it. Scheduled posts and waiting asks keep what they froze. */
export async function setSignature(db: Db, by: User, accountId: string, raw: unknown): Promise<Refused | { accountId: string; words: string | null }> {
  const [account] = await db.select({ id: socialAccounts.id, ownerId: socialAccounts.ownerId, network: socialAccounts.network, state: socialAccounts.state }).from(socialAccounts).where(eq(socialAccounts.id, accountId)).limit(1);
  if (!account || account.state === "disconnected" || (account.ownerId && account.ownerId !== by.id && !(canManage(by) && by.kind !== "agent"))) return { error: SOCIAL_REFUSE.notFound };
  const refused = signatureRefusal(by, account);
  if (refused) return { error: refused };
  const words = typeof raw === "string" ? raw.trim() : "";
  if (words.length > SIGNATURE_MAX) return { error: SIGNATURE_REFUSE.long };
  const network = NETWORKS[account.network as NetworkId];
  if (words && network.measure(words) > network.limits.text.max) return { error: `${network.label} takes ${network.limits.text.max.toLocaleString("en-GB")} characters in all: this signature alone is longer.` };
  const now = new Date();
  await db.transaction(async (tx) => {
    const [had] = await tx.select({ id: postSnippets.id }).from(postSnippets).where(and(eq(postSnippets.kind, "signature"), eq(postSnippets.accountId, accountId))).limit(1);
    if (!words) {
      if (had) await tx.delete(postSnippets).where(eq(postSnippets.id, had.id));
    } else if (had) await tx.update(postSnippets).set({ words, updatedBy: by.id, updatedAt: now }).where(eq(postSnippets.id, had.id));
    else await tx.insert(postSnippets).values({ id: newId("psn"), kind: "signature", words, accountId, ownerId: account.ownerId, createdBy: by.id, updatedBy: by.id });
    // A person saw a draft with the old signature: its version moves, so a release carrying the version they saw is
    // refused as stale.
    if (words || had) await tx.update(posts).set({ version: sql`${posts.version} + 1` }).where(and(eq(posts.state, "draft"), sql`${accountId} = ANY(${posts.accountIds})`));
    if (words || had) await writeAudit(tx, { actor: { type: "user", id: by.id }, action: words ? "social.signature_set" : "social.signature_removed", targetType: "social_account", targetId: accountId, meta: { network: account.network } });
  });
  return { accountId, words: words || null };
}
