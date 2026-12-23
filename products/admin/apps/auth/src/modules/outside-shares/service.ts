import "server-only";
import {
  OUTSIDE_SHARE_PRODUCTS,
  outsideSharesAnswerSchema,
  outsideShareStoppedSchema,
  type OutsideShare,
  type OutsideShareOutcome,
  type OutsideShareProduct,
  type OutsideSharesAnswer,
  type OutsideShareStop,
} from "@codefox/shared/contracts/outside-shares.ts";
import { outsideShareClose, outsideSharesRead } from "@codefox/shared/suite/admin-messages.ts";
import { feedSecretFor } from "@/config/env";
import { productOrigin } from "@/modules/mirror/service";
import { askProduct } from "@/modules/suite-ask";

/** Admin stores none of it. A product that could not be read is said to be unread, never to share nothing. */

const TIMEOUT_MS = 15_000;
/** Long enough to turn the pages of one look. A stop lets go of it at once. */
const KEEP_MS = 30_000;

/** Each of these is "not read", which is not "nothing shared". */
export type NotRead = "not_installed" | "not_connected" | "too_old" | "no_answer";
export type ProductRead = { app: OutsideShareProduct } & ({ answer: OutsideSharesAnswer } | { notRead: NotRead });
export type SharedOutside = OutsideShare & { app: OutsideShareProduct };

type Peer = { origin: string | undefined; secret: string | null };
const peerOf = (app: OutsideShareProduct): Peer => ({ origin: productOrigin(app), secret: feedSecretFor(app) });

export async function readProduct(app: OutsideShareProduct, peer: Peer): Promise<ProductRead> {
  if (!peer.origin) return { app, notRead: "not_installed" };
  if (!peer.secret) return { app, notRead: "not_connected" };
  try {
    const { origin, secret } = peer;
    const response = await askProduct({ app, origin, secret }, outsideSharesRead, {}, TIMEOUT_MS);
    if (response.status === 404) {
      const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
      return { app, notRead: body?.error === "not_configured" ? "not_connected" : "too_old" };
    }
    if (!response.ok) return { app, notRead: "no_answer" };
    const answer = outsideSharesAnswerSchema.parse(await response.json());
    return answer.app === app ? { app, answer } : { app, notRead: "no_answer" };
  } catch {
    return { app, notRead: "no_answer" };
  }
}

export interface SharedOutsideLook {
  at: Date;
  reads: ProductRead[];
  /** The newest first; what has no date last. */
  shared: SharedOutside[];
}

export function gather(reads: readonly ProductRead[]): SharedOutside[] {
  return reads
    .flatMap((read) => ("answer" in read ? read.answer.entries.map((entry) => ({ ...entry, app: read.app })) : []))
    .sort((a, b) => (a.since === b.since ? 0 : a.since === null ? 1 : b.since === null ? -1 : a.since < b.since ? 1 : -1));
}

let kept: { until: number; look: Promise<SharedOutsideLook> } | null = null;

/** The caller has checked that they are an Owner. */
export function sharedOutsideLook(): Promise<SharedOutsideLook> {
  if (kept && kept.until > Date.now()) return kept.look;
  const look = Promise.all(OUTSIDE_SHARE_PRODUCTS.map((app) => readProduct(app, peerOf(app)))).then((reads) => ({ at: new Date(), reads, shared: gather(reads) }));
  const mine = (kept = { until: Date.now() + KEEP_MS, look });
  setTimeout(() => {
    if (kept === mine) kept = null;
  }, KEEP_MS).unref();
  return look;
}

export type StopResult = OutsideShareOutcome | "unreachable";

/**
 * The caller has checked that they are an Owner; `by` is that Owner, for the product's activity log. Never
 * retries: pressing again is safe, since a product answers `already` for something no longer open.
 */
export async function stopSharedOutside(stop: Omit<OutsideShareStop, "v"> & { app: OutsideShareProduct }, peer: Peer = peerOf(stop.app)): Promise<StopResult> {
  if (!peer.origin || !peer.secret) return "unreachable";
  // Whatever the answer, the list this page drew is no longer the truth.
  kept = null;
  try {
    const { origin, secret } = peer;
    const response = await askProduct({ app: stop.app, origin, secret }, outsideShareClose, { v: 1, ...stop }, TIMEOUT_MS);
    if (!response.ok) return "unreachable";
    return outsideShareStoppedSchema.parse(await response.json()).outcome;
  } catch {
    return "unreachable";
  }
}
