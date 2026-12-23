import type { AppId } from "@codefox/shared/contracts/events.ts";
import type { Db } from "@/db/client";
import { answerAsk } from "@/modules/access-asks/service";
import { inviteIntoProduct } from "@/modules/provision/service";
import { GrantRefused, grantsForIdentity, ownerManagesProducts, ownersBehind, revokeApp, setAppRole } from "./service";

/**
 * Shared by the console's actions and Admin's MCP tools. Every change goes through the grant service, then the
 * product push (`inviteIntoProduct`), which returns every outcome as a value and can never undo the change.
 */

async function ownerTakesProducts(db: Db, identityId: string, app: AppId, role: string, actorIdentityId: string): Promise<boolean> {
  if (app !== "management" || role !== "owner") return false;
  const products = await ownerManagesProducts(db, { identityId, actorIdentityId });
  for (const product of products) await inviteIntoProduct(db, identityId, product);
  return true;
}

/** A person's act, because it gives people access. Answers how many Owners it brought in. */
export async function ownersTakeProducts(db: Db, actorIdentityId: string): Promise<number> {
  const behind = await ownersBehind(db);
  for (const owner of behind) {
    const products = await ownerManagesProducts(db, { identityId: owner.identityId, actorIdentityId });
    for (const product of products) await inviteIntoProduct(db, owner.identityId, product);
  }
  return behind.length;
}

export class PersonAccessPartlySaved extends Error {
  readonly done: ReadonlyArray<{ app: AppId; role: string }>;
  readonly refusal: GrantRefused;
  constructor(
    done: ReadonlyArray<{ app: AppId; role: string }>,
    refusal: GrantRefused,
  ) {
    super(refusal.message);
    this.done = done;
    this.refusal = refusal;
    this.name = "PersonAccessPartlySaved";
  }
}

/**
 * Writes only what differs; an empty role is No access. Admin's own level goes first: becoming an Owner gives
 * every product, and stepping down is what lets a product's level be lowered. A refusal with nothing saved is
 * thrown as it came; after a save it is {@link PersonAccessPartlySaved}.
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
      if (held === "") await answerAsk(db, input.identityId, app);
      done.push({ app, role });
    }
  } catch (error) {
    if (done.length > 0 && error instanceof GrantRefused) throw new PersonAccessPartlySaved(done, error);
    throw error;
  }
  return done;
}
