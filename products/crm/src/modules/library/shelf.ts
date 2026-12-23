import { and, eq, isNull } from "drizzle-orm";
import { buildFennecClientShelf, type LibraryClientShelfAnswer } from "@codefox/shared/contracts/library-fennec.ts";
import { newId } from "@/common/ids";
import { env } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { users } from "@/db/schema";
import { passwordIsTheDoor } from "@/modules/auth/onboarding";
import { libraryOrgId, libraryPairIssue } from "./pair";
import { askClientShelf } from "./send";

/**
 * Asked as the person looking, by their address: Library's own access rules decide every line. The address
 * must be proved the person's own: where a password is Fennec's only door, whoever manages Fennec can open
 * an account at any address and would read Library as that person, so nobody is asked for there. Never
 * kept. `off`: no Library is paired, or addresses are not proved. `silent`: Library did not answer.
 * `none`: the person has no place in Library.
 */
export type ClientShelf = { state: "off" } | { state: "silent" } | { state: "none" } | Extract<LibraryClientShelfAnswer, { state: "found" }>;

export async function clientShelf(dbx: DbOrTx, input: { companyId: string | null; dealId: string | null; userId: string }): Promise<ClientShelf> {
  const orgId = libraryOrgId();
  if (libraryPairIssue() || !orgId || passwordIsTheDoor()) return { state: "off" };
  let answer: LibraryClientShelfAnswer;
  // Whatever fails, the record page stands.
  try {
    const [me] = await dbx.select({ email: users.email }).from(users).where(and(eq(users.id, input.userId), isNull(users.disabledAt))).limit(1);
    if (!me) return { state: "none" };
    answer = await askClientShelf(buildFennecClientShelf({ orgId, id: newId("lev"), companyId: input.companyId, dealId: input.dealId, viewerEmail: me.email }));
  } catch {
    return { state: "silent" };
  }
  if (answer.state === "no_access") return { state: "none" };
  // A link is drawn only when it leads to the Library this Fennec is paired with.
  const home = `${env().LIBRARY_ORIGIN!.replace(/\/+$/, "")}/`;
  const ours = (v: { url: string }) => v.url.startsWith(home);
  return {
    state: "found",
    space: answer.space && ours(answer.space) ? { ...answer.space, pages: answer.space.pages.filter(ours) } : null,
    rooms: answer.rooms.filter(ours),
  };
}
