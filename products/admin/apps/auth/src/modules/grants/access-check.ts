import { and, eq, inArray } from "drizzle-orm";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import type { DbOrTx } from "@/db/client";
import { appIdentities } from "@/db/schema";
import { isMirroredApp, readAppMirror, type AppMirror } from "@/modules/mirror/service";

/**
 * Whether a person gets into a product, read from what refuses them: their account, their grant, and the
 * product's own record. It changes nothing.
 */

export type CanOpen =
  | "yes"
  /** Allowed in, and their account there is made when they first sign in. */
  | "on_first_sign_in"
  | "no"
  /** Allowed in as far as Admin knows, and the product did not say the rest. */
  | "unknown";

export interface AccessCheck {
  app: AppId;
  canOpen: CanOpen;
  /** Admin's word for them there, or null for no access. */
  level: string | null;
  /** The product's own word, when it says one. */
  roleThere: string | null;
  why: string;
  /** What to do about it, when there is something. */
  fix?: string;
}

export interface CheckedPerson {
  id: string;
  status: string;
  orgStatus: string;
  kind: "person" | "agent";
  apps: ReadonlyArray<{ app: AppId; role: string }>;
}

export function accessVerdict(
  person: CheckedPerson,
  app: AppId,
  here: { installed: boolean; externalUserId: string | null; mirror: AppMirror | null },
): AccessCheck {
  const level = person.apps.find((grant) => grant.app === app)?.role ?? null;
  const say = (canOpen: CanOpen, why: string, fix?: string, roleThere: string | null = null): AccessCheck => ({
    app, canOpen, level, roleThere, why, ...(fix ? { fix } : {}),
  });

  if (person.status !== "active") return say("no", "They are suspended.", "Reinstate them with set_person_status, then give the products back.");
  if (person.orgStatus !== "active") return say("no", "Their organization is not active.");
  if (!here.installed) return say("no", "This product is not connected to Admin on this server.");
  if (!level) return say("no", "They have not been given this product.", "Give it with grant_app or save_person_access.");
  if (app === "management") return say("yes", "Admin reads its own record.", undefined, level);

  const { mirror, externalUserId } = here;
  if (!mirror) return say("unknown", "They have been given it. This product does not report its people to Admin.");
  if (mirror.status !== "ok") {
    return say("unknown", `They have been given it, but Admin could not ask the product: ${mirror.detail ?? mirror.status}.`, "See list_products for the product's state.");
  }
  if (!externalUserId) {
    if (person.kind === "agent") return say("no", "The product has no account for this agent, and an agent never signs in to make one.", "Send it again with resend_product_invitation.");
    if (mirror.users === 0) {
      return say(
        "on_first_sign_in",
        "They have been given it, and nobody has an account there yet: the product is set up by its first sign-in.",
        "If it says it is not set up yet, the owner named in that product's server settings signs in first.",
      );
    }
    return say("on_first_sign_in", "They have been given it. Their account there is made when they first sign in.");
  }
  if (!mirror.roles) return say("unknown", "They have been given it and have an account there. The product does not say its state.");
  const roleThere = mirror.roles[externalUserId] ?? null;
  if (!roleThere) return say("unknown", "They have been given it, but the product does not list the account Admin has for them. It may be switched off there.", "Look at their record in the product.");
  if (roleThere !== level) {
    return mirror.peopleManagedBy === "admin"
      ? say("yes", `They can open it. The product still says ${roleThere}, and takes Admin's level within a few minutes or at their next sign-in.`, undefined, roleThere)
      : say("yes", `They can open it, as ${roleThere}: this product keeps its own roles, so Admin's level does not change it.`, "Change the role in the product.", roleThere);
  }
  return say("yes", "They can open it.", undefined, roleThere);
}

/** One row per person and app, in the order given. Each product is asked once, however many people. */
export async function checkAccess(
  db: DbOrTx,
  people: readonly CheckedPerson[],
  apps: readonly AppId[],
  installed: readonly AppId[],
  readMirror: typeof readAppMirror = readAppMirror,
): Promise<Array<{ identityId: string; products: AccessCheck[] }>> {
  if (people.length === 0 || apps.length === 0) return [];
  const [links, mirrors] = await Promise.all([
    db
      .select({ identityId: appIdentities.identityId, app: appIdentities.app, externalUserId: appIdentities.externalUserId })
      .from(appIdentities)
      .where(and(inArray(appIdentities.identityId, people.map((p) => p.id)), inArray(appIdentities.app, [...apps]))),
    // Only a product somebody here holds is worth asking.
    Promise.all(
      apps
        .filter(isMirroredApp)
        .filter((app) => installed.includes(app) && people.some((p) => p.apps.some((grant) => grant.app === app)))
        .map(async (app) => [app, await readMirror(app)] as const),
    ),
  ]);
  const linkOf = new Map(links.map((l) => [`${l.identityId}:${l.app}`, l.externalUserId]));
  const mirrorOf = new Map<AppId, AppMirror>(mirrors);
  return people.map((person) => ({
    identityId: person.id,
    products: apps.map((app) =>
      accessVerdict(person, app, {
        installed: installed.includes(app),
        externalUserId: linkOf.get(`${person.id}:${app}`) ?? null,
        mirror: mirrorOf.get(app) ?? null,
      }),
    ),
  }));
}
