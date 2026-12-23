import { createHmac } from "node:crypto";
import { inArray, sql } from "drizzle-orm";
import { normalizeEmail } from "@/lib/audience/email";
import { env } from "@/lib/config/env";
import type { DbOrTx, Tx } from "@/lib/db/client";
import { erasedNoes, scoreObjections, visitObjections } from "@/lib/db/schema";

/**
 * A person's own noes (to ads, to joining their visits, to scoring) outlive their erase as a key: an HMAC of the
 * normalized address under the app's secret, never the address itself. Every path that makes a contact gives them
 * back (`keepNoesOnNewContacts`). A key never found again before its secret is dropped from `APP_SECRET_PREVIOUS` is
 * lost.
 */

/** The current secret's first. */
export function erasedKeysOf(address: string): string[] {
  const e = env();
  return [e.APP_SECRET, ...e.APP_SECRET_PREVIOUS].map((secret) => createHmac("sha256", secret).update(`growth-erased-no:${normalizeEmail(address)}`).digest("hex"));
}

export interface ErasedNoes {
  adsNo: boolean;
  joinsStopped: boolean;
  scoreStopped?: boolean;
}

export async function keepErasedNoes(tx: DbOrTx, address: string, noes: ErasedNoes): Promise<void> {
  const scoreStopped = noes.scoreStopped === true;
  if (!noes.adsNo && !noes.joinsStopped && !scoreStopped) return;
  await tx
    .insert(erasedNoes)
    .values({ key: erasedKeysOf(address)[0]!, adsNo: noes.adsNo, joinsStopped: noes.joinsStopped, scoreStopped })
    .onConflictDoUpdate({
      target: erasedNoes.key,
      set: { adsNo: sql`${erasedNoes.adsNo} OR excluded.ads_no`, joinsStopped: sql`${erasedNoes.joinsStopped} OR excluded.joins_stopped`, scoreStopped: sql`${erasedNoes.scoreStopped} OR excluded.score_stopped` },
    });
}

/** An address with none is absent. */
export async function erasedNoesOf(dbx: DbOrTx, addresses: readonly string[]): Promise<Map<string, Required<ErasedNoes>>> {
  const out = new Map<string, Required<ErasedNoes>>();
  if (!addresses.length) return out;
  const byKey = new Map<string, string>();
  for (const a of new Set(addresses)) for (const k of erasedKeysOf(a)) byKey.set(k, a);
  const rows = await dbx.select().from(erasedNoes).where(inArray(erasedNoes.key, [...byKey.keys()]));
  for (const r of rows) {
    const a = byKey.get(r.key)!;
    const had = out.get(a);
    out.set(a, { adsNo: r.adsNo || (had?.adsNo ?? false), joinsStopped: r.joinsStopped || (had?.joinsStopped ?? false), scoreStopped: r.scoreStopped || (had?.scoreStopped ?? false) });
  }
  // Kept again under the current secret, so it outlives the old one's leaving APP_SECRET_PREVIOUS. The old row stays:
  // the app never deletes a kept no.
  for (const [a, noes] of out) {
    if (!rows.some((r) => r.key === erasedKeysOf(a)[0])) await keepErasedNoes(dbx, a, noes);
  }
  return out;
}

/**
 * In the transaction that makes the contact. The person's own later yes replaces one. The no to ads has its own
 * source, `kept`, so the card says where it came from.
 */
export async function keepNoesOnNewContacts(tx: Tx, made: ReadonlyArray<{ id: string; email: string }>): Promise<void> {
  if (!made.length) return;
  const kept = await erasedNoesOf(tx, made.map((m) => m.email));
  if (!kept.size) return;
  const adsNo = made.filter((m) => kept.get(m.email)?.adsNo);
  const stopped = made.filter((m) => kept.get(m.email)?.joinsStopped);
  if (adsNo.length) {
    const { recordAdsPermission } = await import("@/lib/paid/permission");
    await recordAdsPermission(tx, adsNo.map((m) => ({ contactId: m.id, answer: "no" as const, source: "kept" as const })));
  }
  if (stopped.length) await tx.insert(visitObjections).values(stopped.map((m) => ({ contactId: m.id, how: "person" as const }))).onConflictDoNothing();
  const unscored = made.filter((m) => kept.get(m.email)?.scoreStopped);
  if (unscored.length) await tx.insert(scoreObjections).values(unscored.map((m) => ({ contactId: m.id, how: "person" as const }))).onConflictDoNothing();
}
