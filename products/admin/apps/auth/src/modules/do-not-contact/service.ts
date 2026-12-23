import "server-only";
import { DO_NOT_CONTACT_PRODUCTS, doNotContactAnswerSchema, type DoNotContactProduct } from "@codefox/shared/contracts/do-not-contact.ts";
import { doNotContactRead } from "@codefox/shared/suite/admin-messages.ts";
import { feedSecretFor } from "@/config/env";
import { productOrigin } from "@/modules/mirror/service";
import { askProduct } from "@/modules/suite-ask";
import { gather, type ProductRead, type RefusedAddress } from "./gather";

/**
 * Admin stores none of it, so an address erased in a product is gone here a minute later. Nothing is logged,
 * since an answer is addresses.
 */

const TIMEOUT_MS = 15_000;
/** Long enough to turn the pages of one look; short enough that a new "no" shows. */
const KEEP_MS = 60_000;

export async function readProduct(app: DoNotContactProduct, peer: { origin: string | undefined; secret: string | null }): Promise<ProductRead> {
  if (!peer.origin) return { app, notRead: "not_installed" };
  if (!peer.secret) return { app, notRead: "not_connected" };
  try {
    const { origin, secret } = peer;
    const response = await askProduct({ app, origin, secret }, doNotContactRead, {}, TIMEOUT_MS);
    if (response.status === 404) {
      const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
      return { app, notRead: body?.error === "not_configured" ? "not_connected" : "too_old" };
    }
    if (!response.ok) return { app, notRead: "no_answer" };
    const answer = doNotContactAnswerSchema.parse(await response.json());
    return answer.app === app ? { app, answer } : { app, notRead: "no_answer" };
  } catch {
    return { app, notRead: "no_answer" };
  }
}

export interface DoNotContactLook {
  at: Date;
  reads: ProductRead[];
  addresses: RefusedAddress[];
}

let kept: { until: number; look: Promise<DoNotContactLook> } | null = null;

/** The caller has checked that they are an Owner. */
export function doNotContactLook(): Promise<DoNotContactLook> {
  if (kept && kept.until > Date.now()) return kept.look;
  const look = Promise.all(DO_NOT_CONTACT_PRODUCTS.map((app) => readProduct(app, { origin: productOrigin(app), secret: feedSecretFor(app) }))).then(
    (reads) => ({ at: new Date(), reads, addresses: gather(reads) }),
  );
  const mine = (kept = { until: Date.now() + KEEP_MS, look });
  // Let go of, not only replaced: long lists are a large part of this process's memory.
  setTimeout(() => {
    if (kept === mine) kept = null;
  }, KEEP_MS).unref();
  return look;
}
