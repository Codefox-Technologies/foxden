import { sql } from "drizzle-orm";
import { createSecretbox } from "@codefox/shared/crypto/secretbox.ts";
import { one, rows, type Tx } from "@/lib/db/tx";

/**
 * Every stored secret is boxed with a key derived from APP_SECRET, so the boxes are re-sealed first, in
 * one transaction, while the app and the worker are stopped:
 * OLD_APP_SECRET=<current> APP_SECRET=<new> npm run rotate-app-secret
 * A box that already opens with the new secret is left alone, so a re-run is safe; one that opens with
 * neither aborts the run and names its row. What is only signed (cursors, unlock cookies, export links)
 * simply stops verifying.
 * BOXED_COLUMNS must hold every `*_box` column in the schema. A table that doesn't exist on this install
 * is skipped.
 */
export const BOXED_COLUMNS = [
  { table: "identity_provider", column: "client_secret_box", key: "id", salt: "work.identity-provider.v1" },
  { table: "inbound_endpoint", column: "secret_box", key: "id", salt: "work.inbound.v1" },
  { table: "webhook_signing_secret", column: "secret_box", key: "workspace_id", salt: "work.inbound.v1" },
  { table: "inbound_setting", column: "mailgun_key_box", key: "workspace_id", salt: "work.inbound.v1" },
  { table: "public_link", column: "token_box", key: "id", salt: "work.public_link.v1" },
  { table: "agent_webhook", column: "secret_box", key: "agent_id", salt: "work.agent_webhook.v1" },
] as const;

export interface RotationLine { table: string; column: string; resealed: number; alreadyNew: number; skipped?: "no such table" }

export async function rotateAppSecret(tx: Tx, oldSecret: string, newSecret: string): Promise<RotationLine[]> {
  if (oldSecret.length < 32 || newSecret.length < 32) throw new Error("Both secrets must be at least 32 characters.");
  if (oldSecret === newSecret) throw new Error("The new APP_SECRET is the old one.");
  const out: RotationLine[] = [];
  for (const c of BOXED_COLUMNS) {
    const exists = await one<{ t: string | null }>(tx, sql`SELECT to_regclass(${c.table})::text AS t`);
    if (!exists?.t) { out.push({ table: c.table, column: c.column, resealed: 0, alreadyNew: 0, skipped: "no such table" }); continue; }
    const from = createSecretbox({ secret: () => oldSecret, salt: c.salt });
    const to = createSecretbox({ secret: () => newSecret, salt: c.salt });
    const list = await rows<{ k: string; box: string }>(tx, sql`
      SELECT ${sql.identifier(c.key)}::text AS k, ${sql.identifier(c.column)} AS box FROM ${sql.identifier(c.table)}
      WHERE ${sql.identifier(c.column)} IS NOT NULL FOR UPDATE`);
    let resealed = 0;
    let alreadyNew = 0;
    for (const r of list) {
      if (opens(to, r.box)) { alreadyNew++; continue; }
      if (!opens(from, r.box)) throw new Error(`${c.table}.${c.column} for ${c.key} ${r.k} opens with neither secret; nothing was changed.`);
      await tx.execute(sql`UPDATE ${sql.identifier(c.table)} SET ${sql.identifier(c.column)} = ${to.encryptSecret(from.decryptSecret(r.box))}
        WHERE ${sql.identifier(c.key)}::text = ${r.k}`);
      resealed++;
    }
    out.push({ table: c.table, column: c.column, resealed, alreadyNew });
  }
  return out;
}

const opens = (box: { decryptSecret(b: string): string }, b: string): boolean => {
  try { box.decryptSecret(b); return true; } catch { return false; }
};
