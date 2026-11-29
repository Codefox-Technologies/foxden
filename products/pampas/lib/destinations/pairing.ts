import { eq } from "drizzle-orm";
import { writeAudit } from "@/lib/audit/write";
import { stepUpSatisfied, type StepUpActor } from "@/lib/auth/reauth";
import { env, type Env } from "@/lib/config/env";
import { encryptSecret } from "@/lib/crypto/secretbox";
import { db } from "@/lib/db/client";
import { type Pairing, pairings } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { assertOutboundUrl, OutboundBlockedError } from "./outbound";

/**
 * Instance-level pairing with a sibling product (spec §14): Fennec's
 * WEBSITE_WEBHOOK_SECRET is shared INTO the pairing. The secret lands
 * secretbox-encrypted, is never returned by a read path other than the
 * deliverer decrypting it, and mutations require a fresh password
 * step-up (ruling 14) from an account that has a password; one signed in
 * through Codefox Admin has none, and its session is the step-up
 * (`stepUpSatisfied`).
 *
 * A server can pair itself: with FENNEC_ORIGIN and FENNEC_WEBSITE_SECRET in
 * its env (the `pampas->fennec` link, which `foxden init` and `foxden link
 * set` write into both products), that is the pairing. It wins over a row
 * kept here, because the installer writes both ends together, while a row
 * may hold a secret Fennec no longer has.
 */

/** Fennec refuses to boot with a shorter secret — mirror its env floor here. */
export const PAIRING_SECRET_MIN_LENGTH = 16;

export type PairingActor = StepUpActor;

/** The pairing in force, and where it came from: an Owner in Settings (a row here), or this server's env. */
export type ActivePairing = Pairing & { source: "settings" | "server" };

type PairingEnv = Pick<Env, "FENNEC_ORIGIN" | "FENNEC_WEBSITE_SECRET">;

/** The server's own pairing: Fennec's origin and website secret from the env, or null while either is blank. */
export function serverPairing(e: PairingEnv): { baseUrl: string; secret: string } | null {
  const baseUrl = e.FENNEC_ORIGIN?.trim().replace(/\/+$/, "");
  const secret = e.FENNEC_WEBSITE_SECRET?.trim();
  if (!baseUrl || !secret || secret.length < PAIRING_SECRET_MIN_LENGTH) return null;
  return { baseUrl, secret };
}

/** The env pairing has no row and no moment it was made: the epoch stands in, and Settings does not show it. */
const SERVER_PAIRED_AT = new Date(0);

export async function getPairing(kind: "fennec", e: PairingEnv = env()): Promise<ActivePairing | null> {
  const server = serverPairing(e);
  if (server) {
    return {
      id: `par_server_${kind}`,
      kind,
      baseUrl: server.baseUrl,
      secretEnc: encryptSecret(server.secret),
      pairedBy: null,
      pairedAt: SERVER_PAIRED_AT,
      lastOkAt: null,
      source: "server",
    };
  }
  const [row] = await db.select().from(pairings).where(eq(pairings.kind, kind)).limit(1);
  return row ? { ...row, source: "settings" } : null;
}

export async function setPairing(
  actor: PairingActor,
  input: { kind: "fennec"; baseUrl: string; secret: string },
): Promise<{ ok: true } | { error: "reauth_required" | "webhook_url_blocked" | "invalid" }> {
  if (!stepUpSatisfied(actor)) return { error: "reauth_required" };
  if (input.secret.length < PAIRING_SECRET_MIN_LENGTH) return { error: "invalid" };
  try {
    await assertOutboundUrl(input.baseUrl);
  } catch (caught) {
    if (caught instanceof OutboundBlockedError) return { error: "webhook_url_blocked" };
    throw caught;
  }

  const now = new Date();
  const values = {
    baseUrl: input.baseUrl,
    secretEnc: encryptSecret(input.secret),
    pairedBy: actor.userId,
    pairedAt: now,
    lastOkAt: null,
  };
  const [row] = await db
    .insert(pairings)
    .values({ id: newId("par"), kind: input.kind, ...values })
    .onConflictDoUpdate({ target: pairings.kind, set: values })
    .returning({ id: pairings.id });
  await writeAudit(db, {
    actor: { type: "user", id: actor.userId },
    action: "pairing.set",
    targetType: "pairing",
    targetId: row.id,
    meta: { kind: input.kind }, // ids/kind only — never the URL or secret
  });
  return { ok: true };
}

export async function clearPairing(
  actor: PairingActor,
  kind: "fennec",
): Promise<{ ok: true } | { error: "reauth_required" }> {
  if (!stepUpSatisfied(actor)) return { error: "reauth_required" };
  const deleted = await db.delete(pairings).where(eq(pairings.kind, kind)).returning({ id: pairings.id });
  await writeAudit(db, {
    actor: { type: "user", id: actor.userId },
    action: "pairing.clear",
    targetType: "pairing",
    targetId: deleted[0]?.id,
    meta: { kind },
  });
  return { ok: true };
}

/** Task 7's deliverer stamps this on every 2xx from the paired endpoint. */
export async function markPairingOk(kind: "fennec", now = new Date()): Promise<void> {
  await db.update(pairings).set({ lastOkAt: now }).where(eq(pairings.kind, kind));
}
