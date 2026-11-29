/**
 * Hardening H7 (a fresh install's Company space, lib/templates/company-space.int.test.ts) over an install that existed
 * before it: an organisation from before space types, run through every migration, then everything that happens to it
 * once this build runs (people signing in, the first boot, an admin naming the brain's agent and switching call notes
 * on, H5's one step). None of it makes a Company space, names a space for calls with no client, adds a member or
 * changes what AI may do in a type. Its own database, so not as the runtime role (library-verify.yml's NOT_AS_APP).
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { randomId } from "@codefox/shared/ids/index.ts";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, describe, expect, it } from "vitest";
import { bootstrapAdmin, findOrCreateSsoUser } from "@/lib/auth/provision";
import { setBrainIdentity } from "@/lib/brain/identity";
import { setOrgBrain } from "@/lib/brain/settings";
import { getDb } from "@/lib/db/client";
import * as schema from "@/lib/db/schema";
import { brainSettings, spaceMembers, spaces, spaceTypes, users } from "@/lib/db/schema";
import { addStarterTemplates } from "@/lib/templates/starters";

const name = `library_h7_old_${randomId(8).toLowerCase().replace(/[^a-z0-9]/g, "x")}_test`;
let client: ReturnType<typeof postgres> | undefined;
afterAll(async () => {
  await client?.end();
  await getDb().execute(sql.raw(`DROP DATABASE IF EXISTS ${name}`));
});

describe("an organisation that exists, upgraded to H7", () => {
  it("is given none of it by the migrations, by people signing in, by naming the brain's agent or by switching call notes on", async () => {
    await getDb().execute(sql.raw(`CREATE DATABASE ${name}`));
    const url = new URL(process.env.DATABASE_URL!);
    url.pathname = `/${name}`;
    client = postgres(url.toString(), { max: 2, onnotice: () => {} });
    const dir = path.join(__dirname, "migrations");
    const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
    // An install from before space types, as production was: an organisation and its admin, then every migration since.
    for (const f of files.filter((f) => f < "0043")) await client.unsafe(readFileSync(path.join(dir, f), "utf8"));
    await client.unsafe(`
      INSERT INTO organisations (id, domain, name) VALUES ('org_old.test', 'old.test', 'Old');
      INSERT INTO users (id, organisation_id, email, name, role) VALUES ('usr_ada', 'org_old.test', 'ada@old.test', 'Ada', 'admin');
      INSERT INTO spaces (id, organisation_id, kind, slug, name, visibility, owner_id, created_by, created_channel) VALUES ('spc_sales', 'org_old.test', 'team', 'sales', 'Sales', 'org', NULL, 'usr_ada', 'editor');`);
    for (const f of files.filter((f) => f >= "0043")) await client.unsafe(readFileSync(path.join(dir, f), "utf8"));
    const old = drizzle(client, { schema });
    const org = "org_old.test";
    const admin = { id: "usr_ada", organisationId: org, role: "admin" as const, kind: "person" as const };
    const state = async () => ({
      spaces: (await old.select({ name: spaces.name, kind: spaces.kind }).from(spaces).where(eq(spaces.organisationId, org)).orderBy(spaces.name)).filter((s) => s.kind !== "personal"),
      members: await old.select({ space: spaceMembers.spaceId, user: spaceMembers.userId, right: spaceMembers.spaceRight }).from(spaceMembers).where(eq(spaceMembers.organisationId, org)).orderBy(spaceMembers.spaceId, spaceMembers.userId),
      agents: await old.select({ key: spaceTypes.key, agents: spaceTypes.agents }).from(spaceTypes).where(eq(spaceTypes.organisationId, org)).orderBy(spaceTypes.key),
      listen: (await old.select({ options: brainSettings.options }).from(brainSettings).where(and(eq(brainSettings.organisationId, org), eq(brainSettings.capability, "listen")))).map((r) => r.options),
    });
    const upgraded = await state();
    expect(upgraded.spaces).toEqual([{ name: "Sales", kind: "shared" }]);
    expect(upgraded.listen).toEqual([]);
    // Every type as 0049 left it: what AI may do there is unset, which reads as suggest.
    expect(upgraded.agents).toEqual([
      { key: "clients", agents: null },
      { key: "team", agents: null },
    ]);

    // People arrive: the admin again, someone new by their domain, and the first boot, which is shut.
    await findOrCreateSsoUser(old, { email: "ada@old.test", name: "Ada" });
    await findOrCreateSsoUser(old, { email: "bea@old.test", name: "Bea" });
    expect(await bootstrapAdmin(old, { email: "eve@old.test", name: "Eve", password: "correct horse battery" })).toBeNull();
    // An admin names the brain's agent and switches call notes on.
    await old.insert(users).values({ id: "usr_brain", organisationId: org, kind: "agent", ownerUserId: "usr_ada", email: "brain@agents.old.test", name: "Brain" });
    await setBrainIdentity(old, admin, "usr_brain");
    await setOrgBrain(old, admin, "listen", { on: true });
    expect(await state()).toEqual({ ...upgraded, listen: [{}] });
    expect(await old.select().from(spaceMembers).where(eq(spaceMembers.userId, "usr_brain"))).toEqual([]);

    // The method's one step (H5) adds the starter templates, and still no Company space and no space for calls with no client.
    await addStarterTemplates(old, admin);
    const after = await state();
    expect(after.spaces).toEqual([
      { name: "Sales", kind: "shared" },
      { name: "Templates", kind: "shared" },
    ]);
    expect(after.listen).toEqual([{}]);
  });
});
