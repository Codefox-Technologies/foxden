/**
 * node --import tsx scripts/mirror.ts --as <admin address> --config <mirror.json> [--repo <address>]
 * [--readers-chosen] [--dry-run]
 * `--readers-chosen` is the admin's explicit choice that everyone who reads the space reads these files. A
 * credential is set in the space's settings, never here.
 */
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod/v3";
import { closeDb, getDb } from "@/lib/db/client";
import { spaces } from "@/lib/db/schema";
import { operator } from "@/lib/import/operator";
import { setMirror } from "@/lib/mirror/config";
import { planMirror, runMirror } from "@/lib/mirror/run";
import { createSpace } from "@/lib/spaces/write";

const MirrorFile = z.object({
  format: z.literal("library-mirror.v1"),
  space: z.object({ name: z.string().min(1).max(80), visibility: z.enum(["org", "admins", "private"]) }),
  repository: z.string().min(1),
  branch: z.string().min(1),
  paths: z.array(z.string().min(1)).min(1),
});

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { as: { type: "string" }, config: { type: "string" }, repo: { type: "string" }, "readers-chosen": { type: "boolean" }, "dry-run": { type: "boolean" } },
  });
  if (!values.config) throw new Error("usage: mirror.ts --as <admin address> --config <mirror.json> [--repo <address>] [--readers-chosen] [--dry-run]");
  const file = MirrorFile.parse(JSON.parse(await readFile(values.config, "utf8")));
  const repository = values.repo ?? file.repository;
  if (values["dry-run"]) {
    if (!values.repo) throw new Error("A dry run reads a clone on this machine: --repo <path>.");
    console.log(JSON.stringify({ dryRun: true, space: file.space.name, repository, branch: file.branch, ...(await planMirror(repository, file.branch, file.paths)) }, null, 2));
    return;
  }
  const admin = await operator(getDb(), values.as);
  // As createSpace keeps the name.
  const name = file.space.name.replace(/\s+/g, " ").trim();
  const [found] = await getDb()
    .select({ id: spaces.id, slug: spaces.slug })
    .from(spaces)
    .where(and(eq(spaces.organisationId, admin.organisationId), eq(spaces.kind, "mirrored"), eq(spaces.name, name)))
    .orderBy(asc(spaces.createdAt))
    .limit(1);
  const { id: spaceId, slug } = found ?? (await createSpace(getDb(), admin, { name, kind: "mirrored", visibility: file.space.visibility }));
  await setMirror(getDb(), admin, spaceId, { repository, branch: file.branch, paths: file.paths, readersChosen: !!values["readers-chosen"] });
  const started = Date.now();
  const result = await runMirror(spaceId);
  console.log(JSON.stringify({ spaceId, slug, seconds: (Date.now() - started) / 1000, ...result }, null, 2));
  if (!result.ok) process.exitCode = 1;
}

main()
  .then(closeDb)
  .catch(async (e) => {
    console.error(e instanceof Error ? e.message : e);
    await closeDb();
    process.exit(1);
  });
