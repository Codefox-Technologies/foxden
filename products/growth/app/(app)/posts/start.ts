import type { ComposerAccount } from "./Composer";

/**
 * Never every account: a post would go wherever nobody unticked. One that cannot post now is left unticked, as
 * the composer leaves it unpickable.
 */
export function startingAccountIds(accounts: readonly Pick<ComposerAccount, "id" | "whose" | "canPost">[], last: readonly string[] | null): string[] {
  if (!last?.length) return [];
  return accounts.filter((a) => a.whose === "company" && a.canPost && last.includes(a.id)).map((a) => a.id);
}
