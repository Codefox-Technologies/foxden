import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { randomId } from "@codefox/shared/ids/index.ts";
import { orgIdForDomain } from "@codefox/shared/tenancy/domains.ts";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { findOrCreateSsoUser, needsSetup } from "@/lib/auth/provision";
import { getDb, pgClient } from "@/lib/db/client";
import { brainSettings, spaces, users } from "@/lib/db/schema";
import { listenOptions } from "@/lib/brain/settings";
import { MIRROR_JOB } from "@/lib/mirror/jobs";
import { seedOrg, seedPerson } from "@/lib/test/shell-factories";
import { applySetup, type SetupChange } from "./apply";
import { configuration, differences, fromSnapshot } from "./compare";
import { parseSetup } from "./format";

/**
 * "The file proves the install" (hardening H16): an operator's own setup file, applied to a new organisation made the
 * way provisioning makes one, reproduces the install it was taken from, as `scripts/setup-compare.ts` reads both, the
 * source read on its own box into a snapshot (`--snapshot`) kept beside the file. Run against Codefox's
 * (instances/codefox/library: `setup.json`, and `configuration.json`, library.codefox.ai read only); a tree without
 * that folder (the public export) skips it. Refresh both together: export the
 * file, take the snapshot, and re-record what this test expects only where the difference is meant.
 */

const INSTANCE = path.join(process.cwd(), "../../instances/codefox/library");
const FILE = path.join(INSTANCE, "setup.json");
const SNAPSHOT = path.join(INSTANCE, "configuration.json");
const db = () => getDb();
const made: string[] = [];

/** A new organisation and its first admin, through provisioning (`firstPersonIn`), so it starts with what first setup gives one. */
async function emptyInstall() {
  if (await needsSetup(db())) await seedPerson(await seedOrg(), { role: "admin" });
  const domain = `${randomId(8).toLowerCase().replace(/[^a-z0-9]/g, "x")}.test`;
  const person = await findOrCreateSsoUser(db(), { email: `ada@${domain}`, name: "Ada Admin", orgId: orgIdForDomain(domain) });
  if ("refuse" in person) throw new Error("no organisation");
  await db().update(users).set({ role: "admin" }).where(eq(users.id, person.id));
  made.push(person.organisationId);
  return { domain, admin: { id: person.id, organisationId: person.organisationId, role: "admin" as const, kind: "person" as const } };
}

const lines = async (domain: string) =>
  differences(fromSnapshot(JSON.parse(readFileSync(SNAPSHOT, "utf8"))), await configuration(pgClient(), domain))
    .flatMap((d) => d.lines.map((l) => `${d.part}${l}`))
    .sort();

// The file's mirror queues a run against its real repository: none is left for a later test's worker to lease. Nor is
// the mirror itself, which a later file's poll on the same database (lib/mirror/mirror.int.test.ts polls every mirror)
// would reach, and with a key that GitHub takes, clone.
afterAll(async () => {
  if (made.length) await pgClient()`DELETE FROM job_outbox WHERE kind = ${MIRROR_JOB} AND payload->>'spaceId' IN (SELECT id FROM spaces WHERE organisation_id IN ${pgClient()(made)})`;
  if (made.length) await pgClient()`DELETE FROM mirrors WHERE organisation_id IN ${pgClient()(made)}`;
});

describe.skipIf(!existsSync(FILE) || !existsSync(SNAPSHOT))("Codefox's setup file rebuilds library.codefox.ai (H16)", () => {
  it("applied by a person: nothing kept or skipped, exactly as previewed, a second time nothing, and configured as production but for what first setup made and the founder's ruling", async () => {
    const file = readFileSync(FILE, "utf8");
    const setup = parseSetup(file);
    const { domain, admin } = await emptyInstall();
    const preview = await applySetup(db(), admin, file, { dryRun: true, by: "cli" });
    const applied = await applySetup(db(), admin, file, { dryRun: false, by: "cli" });
    expect(applied.changes).toEqual(preview.changes);
    expect(applied.changes.filter((c) => c.kind === "kept" || c.kind === "skipped")).toEqual([]);
    // Every space the file names, made or (Templates, which first setup made too) found.
    expect(applied.changes.filter((c) => c.part === "spaces" && c.kind === "added")).toHaveLength(setup.spaces.length - 1);
    expect((await applySetup(db(), admin, file, { dryRun: false, by: "cli" })).changes).toEqual([]);

    expect(setup.brain?.parts.listen?.options?.calls).toBe("matched");
    expect(await lines(domain)).toEqual(
      [
        // First setup's own (H7, H6): a Wiki and a Company space, and the Overview starter, which an install from before
        // them does not have. A setup never deletes, so they stay; library.codefox.ai's Company space is the file's own.
        "spaces  company: only in b",
        "spaces  wiki: only in b",
        "templates  templates/overview: only in b",
        // What a new organisation starts with so that it connects by itself (product owner
        // lib/brain/automatic.ts), which an install from before it has only where a manager chose it: every call
        // matched to a client (the file holds that ruling too, of 10 November), a space for a company with none, the
        // deal's stage, every moment, and mentions linked. A setup never switches off what the file does not name.
        'brain  listen.options: a {"unmatchedSpace":"company-dtabo5"}, b {"calls":"matched","makeSpaces":true,"unmatchedSpace":"company-dtabo5"}',
        'brain  moments.options: a {}, b {"cape-calls":true,"fennec-stage":true,"corsac-signed":true}',
        'brain  page.options: a {}, b {"showStage":true}',
        'spaceTypes  clients.link_mentions: a "suggest", b "on"',
        'spaceTypes  team.link_mentions: a "suggest", b "on"',
      ].sort(),
    );
  });

  it("over MCP, applies the rest and skips, naming each, what stays a person's on screen", async () => {
    const setup = parseSetup(readFileSync(FILE, "utf8"));
    const { admin } = await emptyInstall();
    const applied = await applySetup(db(), admin, setup, { dryRun: false, by: "mcp" });
    expect(applied.changes.filter((c) => c.kind === "kept")).toEqual([]);
    const why = (c: SetupChange) => `${c.part} ${c.key}: ${c.detail!.replace(/ (lets AI do more here|makes the notes).*$/, "")}`;
    // "AI edits save at once" in every shared space the file says so of (a new space starts without it). Nothing else in
    // the file lets AI do more than a new organisation already does: which calls arrive is as a new one starts.
    expect(applied.changes.filter((c) => c.kind === "skipped").map(why).sort()).toEqual(
      [
        ...setup.spaces.filter((s) => s.kind === "shared" && s.aiWritesDirectly).map((s) => `spaces ${s.slug}: "AI edits save at once"`),
      ].sort(),
    );
    // What was skipped stays as a new organisation has it; the rest of the same part and spaces applied.
    const org = admin.organisationId;
    const named = setup.spaces.map((s) => s.slug);
    const made = await db().select({ slug: spaces.slug, aiw: spaces.aiWritesDirectly, id: spaces.id }).from(spaces).where(and(eq(spaces.organisationId, org), inArray(spaces.slug, named)));
    expect(made.map((s) => s.slug).sort()).toEqual([...named].sort());
    expect(made.filter((s) => s.aiw)).toEqual([]);
    const [listen] = await db().select({ options: brainSettings.options }).from(brainSettings).where(and(eq(brainSettings.organisationId, org), eq(brainSettings.capability, "listen")));
    const options = listenOptions(listen?.options);
    // Every matched call: what a new organisation starts with, and what the file asks for.
    expect(options.calls).toBe("matched");
    expect(options.unmatchedSpaceId).toBe(made.find((s) => s.slug === setup.brain?.parts.listen?.options?.unmatchedSpace)!.id);
  });
});
