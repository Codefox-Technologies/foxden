import type { User } from "@/lib/auth/session";
import type { DbOrTx } from "@/lib/db/client";
import { accountRow, credentialsOf, getAccount } from "./accounts";
import { isSocialError } from "./errors";
import { searchHandles, type HandleChoice } from "./networks/bluesky.server";
import { searchAccounts, type MastodonCredentials } from "./networks/mastodon.server";

/**
 * Nothing is kept, and a practice account looks nothing up. Never a stop: an answer that fails is said, and the
 * person types the handle.
 */
export const HANDLE_NETWORKS = ["bluesky", "mastodon"] as const;

export const HANDLE_WORDS = {
  notHere: "Handles are looked up for Bluesky and Mastodon accounts only.",
  practice: "A practice account looks nothing up.",
  failed: "The network did not answer: type the full handle instead.",
} as const;

export async function findHandles(dbx: DbOrTx, viewer: User, accountId: string, typed: string): Promise<{ error: string } | { handles: HandleChoice[] }> {
  const q = typed.trim().replace(/^@/, "");
  const view = await getAccount(dbx, viewer, accountId);
  if (!view || view.state === "disconnected") return { error: "That account is not one you can post from." };
  if (!(HANDLE_NETWORKS as readonly string[]).includes(view.network) || view.route === "manual") return { error: HANDLE_WORDS.notHere };
  if (view.practice) return { error: HANDLE_WORDS.practice };
  if (q.length < 2 || q.length > 64 || /\s/.test(q)) return { handles: [] };
  try {
    if (view.network === "bluesky") return { handles: await searchHandles(q) };
    const row = await accountRow(dbx, accountId);
    if (!row?.server) return { error: HANDLE_WORDS.failed };
    return { handles: await searchAccounts(row.server, credentialsOf<MastodonCredentials>(row), q) };
  } catch (err) {
    if (isSocialError(err)) return { error: HANDLE_WORDS.failed };
    throw err;
  }
}
