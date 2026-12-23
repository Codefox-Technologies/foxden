import {
  libraryAccountPeopleAnswerSchema,
  libraryClientShelfAnswerSchema,
  libraryCompanyAnswerSchema,
  libraryMoveAnswerSchema,
  type FennecAccountPeople,
  type FennecClientShelf,
  type FennecCompanyEvent,
  type FennecDocumentMove,
  type LibraryClientShelfAnswer,
  type LibraryCompanyAnswer,
  type LibraryMoveAnswer,
} from "@codefox/shared/contracts/library-fennec.ts";
import { clientFile } from "@codefox/shared/suite/app-messages.ts";
import { askPeer } from "@codefox/shared/suite/call.ts";
// The suite contracts this parses are zod/v4 schemas.
import type { z } from "zod/v4";
import { env, features } from "@/config/env";

/**
 * A move is answered only after Library has fetched every version, so it waits longer than a company
 * event. Anything but a 2xx with a body the schema reads throws, so the outbox tries again.
 */

const COMPANY_TIMEOUT_MS = 30_000;
const MOVE_TIMEOUT_MS = 180_000;
/** A page waits for this one. */
const SHELF_TIMEOUT_MS = 4_000;

async function post<T>(message: FennecCompanyEvent | FennecDocumentMove | FennecAccountPeople | FennecClientShelf, schema: z.ZodType<T>, timeoutMs: number, fetchImpl: typeof fetch): Promise<T> {
  const { LIBRARY_ORIGIN, LIBRARY_FENNEC_SECRET } = env();
  if (!features.libraryPair() || !LIBRARY_ORIGIN || !LIBRARY_FENNEC_SECRET) throw new Error("Library is not connected (LIBRARY_FENNEC_SECRET and LIBRARY_ORIGIN)");
  const sent = await askPeer(clientFile, message, { from: "fennec", to: "library", peer: { origin: LIBRARY_ORIGIN, secret: LIBRARY_FENNEC_SECRET }, timeoutMs, fetchImpl });
  const read = sent.ok ? schema.safeParse(sent.data) : null;
  if (read?.success) return read.data;
  if (sent.ok || sent.why === "unreadable") throw new Error("Vulpes' answer did not parse");
  // The reason only: a raw error can carry the URL and its chain.
  if (sent.why !== "status") throw new Error(`Vulpes unreachable (${sent.why})`);
  const said = (sent.body as { error?: unknown } | undefined)?.error;
  const code = typeof said === "string" ? said : `http_${sent.status}`;
  throw new Error(`Vulpes answered ${sent.status} (${code.slice(0, 40)})`);
}

export function sendCompanyEvent(event: FennecCompanyEvent, fetchImpl: typeof fetch = fetch): Promise<LibraryCompanyAnswer> {
  return post(event, libraryCompanyAnswerSchema, COMPANY_TIMEOUT_MS, fetchImpl);
}

export function sendDocumentMove(move: FennecDocumentMove, fetchImpl: typeof fetch = fetch): Promise<LibraryMoveAnswer> {
  return post(move, libraryMoveAnswerSchema, MOVE_TIMEOUT_MS, fetchImpl);
}

/** Throws when Library did not take it. */
export async function sendAccountPeople(message: FennecAccountPeople, fetchImpl: typeof fetch = fetch): Promise<void> {
  await post(message, libraryAccountPeopleAnswerSchema, COMPANY_TIMEOUT_MS, fetchImpl);
}

/** Asked as a client's or a deal's page opens. Throws when Library gave no answer. */
export function askClientShelf(ask: FennecClientShelf, fetchImpl: typeof fetch = fetch): Promise<LibraryClientShelfAnswer> {
  return post(ask, libraryClientShelfAnswerSchema, SHELF_TIMEOUT_MS, fetchImpl);
}
