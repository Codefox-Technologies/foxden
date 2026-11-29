import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import { isObjectKey } from "@codefox/shared/storage/library-wire.ts";
import { eq, isNotNull } from "drizzle-orm";
import { newId } from "@/common/ids";
import { proposalsDir } from "@/config/env";
import type { Db } from "@/db/client";
import { partners, proposals } from "@/db/schema";
import { documentStore, storedNameFor } from "./store";

/**
 * Before Fennec's old files move to Library (`scripts/move-files-to-library.ts`): an upload saved before stored names
 * were kept to a store key (a space in its extension, `prop_….p df`) cannot be named through the store, so the move
 * would leave it on the volume. Each one is saved again under a fresh valid name, and its row repointed in the same
 * step, so the move then carries it like any other. The old file is removed only once the row points at the new
 * name and the store gives back the same bytes; nothing refers to it after that. Idempotent: a valid name is never
 * touched.
 */
export async function rekeyUnkeyedUploads(db: Db): Promise<{ rekeyed: Array<{ from: string; to: string }>; missing: string[] }> {
  const result = { rekeyed: [] as Array<{ from: string; to: string }>, missing: [] as string[] };
  const rows = [
    ...(await db.select({ id: proposals.id, name: proposals.storedName }).from(proposals).where(isNotNull(proposals.storedName))).map((r) => ({ ...r, kind: "proposal" as const })),
    ...(await db.select({ id: partners.id, name: partners.agreementStoredName }).from(partners).where(isNotNull(partners.agreementStoredName))).map((r) => ({ ...r, kind: "agreement" as const })),
  ];
  for (const row of rows) {
    const from = path.basename(row.name!);
    if (isObjectKey(from)) continue;
    let bytes: Buffer;
    try {
      bytes = await readFile(path.join(proposalsDir(), from));
    } catch {
      result.missing.push(from);
      continue;
    }
    const to = storedNameFor(newId(row.kind === "proposal" ? "prop" : "pagr"), from);
    await documentStore.putObject(to, bytes);
    if (row.kind === "proposal") await db.update(proposals).set({ storedName: to }).where(eq(proposals.id, row.id));
    else await db.update(partners).set({ agreementStoredName: to }).where(eq(partners.id, row.id));
    if ((await documentStore.getObject(to)).equals(bytes)) await rm(path.join(proposalsDir(), from));
    result.rekeyed.push({ from, to });
  }
  return result;
}
