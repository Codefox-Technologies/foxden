import { askPeer } from "@codefox/shared/suite/call.ts";
import { companyRead, companySearch, dealRead } from "@codefox/shared/suite/fennec-sechura-messages.ts";
import { originFor } from "@codefox/shared/apps/registry.ts";
import { placeName } from "@codefox/shared/apps/places.ts";
import {
  type SechuraCompaniesResponse,
  type SechuraCompanyResponse,
  type SechuraDealResponse,
} from "@codefox/shared/contracts/fennec-sechura.ts";
import type { Peer } from "@codefox/shared/contracts/peer.ts";
import type { Actor } from "@/lib/access/actor";
import { env } from "@/lib/config/env";
import { peerRefused } from "@/lib/ops/log";

export const CUSTOMERS = placeName("fennec", "Fennec");

/**
 * What is read from Fennec is never stored, beyond the one id an account keeps. Each read names the person
 * it is for: managing Sechura opens nothing of Fennec by itself. `fennecDeal` is asked with nobody
 * looking, about a won deal. Staff surfaces only: the client portal never imports this module.
 */
const READ_TIMEOUT_MS = 4_000;

/** Null while this install is not linked to a Fennec. */
export function fennecPeer(): Peer | null {
  const secret = env().SECHURA_FENNEC_SECRET;
  const origin = originFor("fennec", process.env);
  return secret && origin ? { origin, secret } : null;
}

/** Only links into the Fennec this install is linked to are drawn. */
export function opensInFennec(url: string): boolean {
  const peer = fennecPeer();
  return !!peer && url.startsWith(`${peer.origin}/`);
}

/** The reader has no address, so Fennec can place nobody. */
const NOBODY = { state: "no_access" } as const;
/** Fennec holds another secret: asking again changes nothing. */
const REFUSED = { state: "refused" } as const;

/** As `viewer` may see them, or null when Fennec is not linked or did not answer. */
export async function searchFennecCompanies(viewer: Actor, q: string): Promise<SechuraCompaniesResponse | typeof REFUSED | null> {
  const peer = fennecPeer();
  if (!peer) return null;
  const viewerEmail = viewer.principal.email;
  if (!viewerEmail) return NOBODY;
  const answer = await askPeer(companySearch, { q, viewerEmail }, { from: "sechura", to: "fennec", peer, timeoutMs: READ_TIMEOUT_MS });
  return answer.ok ? answer.data : peerRefused("fennec", answer) ? REFUSED : null;
}

/**
 * Null when Fennec is not linked or did not answer. `gone` is Fennec's own answer: it has no such company
 * any more. `people`: its contacts who have an email address.
 */
export async function fennecCompany(viewer: Actor, companyId: string, people: boolean): Promise<SechuraCompanyResponse | typeof REFUSED | null> {
  const peer = fennecPeer();
  if (!peer) return null;
  const viewerEmail = viewer.principal.email;
  if (!viewerEmail) return NOBODY;
  const answer = await askPeer(companyRead, { companyId, viewerEmail, people }, { from: "sechura", to: "fennec", peer, timeoutMs: READ_TIMEOUT_MS });
  return answer.ok ? answer.data : peerRefused("fennec", answer) ? REFUSED : null;
}

/**
 * As Fennec holds it now, or only that it is open, lost or gone since. Null when Fennec is not linked, or
 * will not say. A Fennec that is down throws, so the event is delivered again rather than a won deal's
 * project lost.
 */
export async function fennecDeal(dealId: string): Promise<SechuraDealResponse | null> {
  const peer = fennecPeer();
  if (!peer) return null;
  const answer = await askPeer(dealRead, { dealId }, { from: "sechura", to: "fennec", peer, timeoutMs: READ_TIMEOUT_MS });
  if (answer.ok) return answer.data;
  if (answer.why === "timeout" || answer.why === "network" || (answer.why === "status" && (answer.status >= 500 || answer.status === 429)))
    throw new FennecDown();
  console.warn(`[fennec] a deal was not answered: ${answer.why}${answer.why === "status" ? ` ${answer.status}` : ""}`);
  return null;
}

export class FennecDown extends Error {
  constructor() { super("Fennec did not answer about a deal."); this.name = "FennecDown"; }
}
