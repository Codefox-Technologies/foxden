/**
 * An export for an operator (design §5.5), as `GET /api/export` makes one:
 *
 *   node --import tsx scripts/export.ts --as <address> [--space <slug or id>] --out <file.tar.gz>
 *
 * Without `--space`, the whole organisation (an admin only); with it, that space (its managers, or an
 * admin). Needs the app's environment (DATABASE_URL, the file store). Prints the manifest's header.
 */
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { parseArgs } from "node:util";
import { closeDb, getDb } from "@/lib/db/client";
import { startExport } from "@/lib/export/export";
import { operator } from "@/lib/import/operator";
import { getSpace } from "@/lib/spaces/access";

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { as: { type: "string" }, space: { type: "string" }, out: { type: "string" } } });
  if (!values.out) throw new Error("usage: export.ts --as <address> [--space <slug or id>] --out <file.tar.gz>");
  const db = getDb();
  const viewer = await operator(db, values.as);
  let spaceId: string | undefined;
  if (values.space) {
    const space = (await getSpace(db, viewer, { slug: values.space })) ?? (await getSpace(db, viewer, { id: values.space }));
    if (!space) throw new Error(`${values.as} cannot open a space called ${values.space}.`);
    spaceId = space.id;
  }
  const started = await startExport({ viewer, scope: spaceId ? { kind: "space", spaceId } : { kind: "organisation" } });
  if (!started.ok) throw new Error(started.message);
  await pipeline(started.stream, createWriteStream(values.out));
  console.log(`Wrote ${values.out}`);
}

main()
  .then(closeDb)
  .catch(async (e) => {
    console.error(e instanceof Error ? e.message : e);
    await closeDb();
    process.exit(1);
  });
