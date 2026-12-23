import { randomBytes } from "node:crypto";
import { sql as q } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db/client";

/**
 * A new console whose owner has a personal address. The attack: everybody else at the provider getting in beside
 * them, because the company took gmail.com for its own domain.
 */

const OWNER = `ada-${randomBytes(3).toString("hex")}@gmail.com`;
const STRANGER = `eve-${randomBytes(3).toString("hex")}@gmail.com`;
const HOME = `org_first_owner_${randomBytes(3).toString("hex")}`;
const google = (email: string) => ({ provider: "google", subject: `g-${email}`, email, name: "Somebody", picture: null }) as const;

/** A console nobody has signed in to, whatever other tests left in the database. All of it is undone at the end. */
async function onANewConsole(allowed: string, work: (db: Db) => Promise<void>) {
  // Env parses once per import.
  vi.resetModules();
  vi.stubEnv("HOME_ORG_ID", HOME);
  vi.stubEnv("BOOTSTRAP_ADMIN_EMAIL", OWNER);
  vi.stubEnv("SIGNIN_ALLOWED_DOMAINS", allowed);
  const { db } = await import("@/db/client");
  const undo = new Error("undo");
  const done = db.transaction(async (tx) => {
    await tx.execute(q`update orgs set kind = 'client' where kind = 'home'`);
    await tx.execute(q`update app_grants set revoked_at = now() where app = 'management' and revoked_at is null`);
    await work(tx as unknown as Db);
    throw undo;
  });
  await done.catch((error: unknown) => {
    if (error !== undo) throw error;
  });
}

describe("a first owner with a personal address", () => {
  afterAll(async () => {
    await (await import("@/db/client")).sql.end();
    vi.unstubAllEnvs();
  });

  it("gets in by the setup link and becomes the Owner; the company is the domain the server is for, and nobody else at the provider gets in", async () => {
    await onANewConsole("brightpath.test", async (db) => {
      const { signInWithEmail } = await import("@/modules/signin/email");
      const { signInWithSso } = await import("@/modules/signin/service");
      const { getOrg } = await import("@/modules/orgs/service");

      expect(await signInWithSso(db, google(STRANGER))).toMatchObject({ ok: false, refusal: "domain_not_allowed" });
      expect(await signInWithEmail(db, OWNER)).toMatchObject({ ok: true, role: "owner", bootstrapped: true });
      expect(await getOrg(db, HOME)).toMatchObject({ kind: "home", domain: "brightpath.test", autoProvision: false });
      expect(await signInWithSso(db, google(STRANGER))).toMatchObject({ ok: false, refusal: "domain_not_allowed" });
      expect(await signInWithSso(db, google(OWNER))).toMatchObject({ ok: true, role: "owner", bootstrapped: false });
    });
  });

  it("gets in with Google first as well; with no domain to go by the company has none", async () => {
    await onANewConsole("", async (db) => {
      const { signInWithSso } = await import("@/modules/signin/service");
      const { getOrg } = await import("@/modules/orgs/service");

      expect(await signInWithSso(db, google(OWNER))).toMatchObject({ ok: true, role: "owner", bootstrapped: true });
      expect(await getOrg(db, HOME)).toMatchObject({ kind: "home", domain: null });
      expect(await signInWithSso(db, google(STRANGER))).toMatchObject({ ok: false, refusal: "domain_not_allowed" });
    });
  });
});
