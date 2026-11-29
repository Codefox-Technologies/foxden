import type { AppId } from "@codefox/shared/contracts/events.ts";
import type { Db } from "@/db/client";
import { inviteIntoProduct } from "@/modules/provision/service";
import { GrantRefused, grantsForIdentity, ownerManagesProducts, ownersBehind, revokeApp, setAppRole } from "./service";

/**
 * A person's access as People saves it, shared by the console's actions and Admin's MCP tools so both run the same
 * steps: every change through the grant service (the feed, the audit log and every rule hold for free), then the
 * product push (`inviteIntoProduct`), which returns every outcome as a value and can never undo the change.
 */

/**
 * Somebody was just made an Owner: give them every connected product (`owner-rule.ts`) and tell each product to
 * expect them. True when the rule applied, false for any other change.
 */
export async function ownerTakesProducts(db: Db, identityId: string, app: AppId, role: string, actorIdentityId: string): Promise<boolean> {
  if (app !== "management" || role !== "owner") return false;
  const products = await ownerManagesProducts(db, { identityId, actorIdentityId });
  for (const product of products) await inviteIntoProduct(db, identityId, product);
  return true;
}

/**
 * Bring every Owner the rule has not reached into line (`ownersBehind`): a person's act, because it gives people
 * access. Answers how many Owners it brought in.
 */
export async function ownersTakeProducts(db: Db, actorIdentityId: string): Promise<number> {
  const behind = await ownersBehind(db);
  for (const owner of behind) {
    const products = await ownerManagesProducts(db, { identityId: owner.identityId, actorIdentityId });
    for (const product of products) await inviteIntoProduct(db, owner.identityId, product);
  }
  return behind.length;
}

/** A refusal part-way through a save: what was saved before it, and the refusal itself. */
export class PersonAccessPartlySaved extends Error {
  constructor(
    readonly done: ReadonlyArray<{ app: AppId; role: string }>,
    readonly refusal: GrantRefused,
  ) {
    super(refusal.message);
    this.name = "PersonAccessPartlySaved";
  }
}

/**
 * One level per product (an empty role is No access); only what differs from what they hold is written. Admin's own
 * level goes first: becoming an Owner gives every product, and stepping down is what lets a product's level be
 * lowered. A refusal stops there: with nothing saved yet it is thrown as it came, after a save it is
 * {@link PersonAccessPartlySaved}. Answers what changed, in order.
 */
export async function savePersonAccess(
  db: Db,
  input: { identityId: string; levels: ReadonlyArray<readonly [AppId, string]>; actorIdentityId: string },
): Promise<Array<{ app: AppId; role: string }>> {
  const asked = [...input.levels].sort(([a], [b]) => Number(b === "management") - Number(a === "management"));
  const done: Array<{ app: AppId; role: string }> = [];
  try {
    for (const [app, role] of asked) {
      // Read again each time: making somebody an Owner has just changed what they hold in every product.
      const held = (await grantsForIdentity(db, input.identityId)).find((grant) => grant.app === app)?.role ?? "";
      if (role === held) continue;
      if (role === "") {
        await revokeApp(db, { identityId: input.identityId, app, reason: "grant_revoked", actorIdentityId: input.actorIdentityId });
        done.push({ app, role: "" });
        continue;
      }
      await setAppRole(db, { identityId: input.identityId, app, role, actorIdentityId: input.actorIdentityId });
      await ownerTakesProducts(db, input.identityId, app, role, input.actorIdentityId);
      await inviteIntoProduct(db, input.identityId, app);
      done.push({ app, role });
    }
  } catch (error) {
    if (done.length > 0 && error instanceof GrantRefused) throw new PersonAccessPartlySaved(done, error);
    throw error;
  }
  return done;
}
