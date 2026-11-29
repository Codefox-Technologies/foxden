import {
  LIBRARY_FENNEC_PATH,
  libraryCompanyAnswerSchema,
  libraryMoveAnswerSchema,
  signFennecToLibrary,
  type FennecCompanyEvent,
  type FennecDocumentMove,
  type LibraryCompanyAnswer,
  type LibraryMoveAnswer,
} from "@codefox/shared/contracts/library-fennec.ts";
// The suite contracts this parses are zod/v4 schemas since #2485.
import type { z } from "zod/v4";
import { env, features } from "@/config/env";

/**
 * Posting to Library's one door (`LIBRARY_FENNEC_PATH`), signed over the exact
 * bytes sent with the pair's secret. A 2xx whose body Library's answer schema
 * reads is done; anything else throws, so the outbox tries the job again with
 * backoff. A move is answered after Library has fetched every version, so it
 * waits longer than a company event.
 */

const COMPANY_TIMEOUT_MS = 30_000;
const MOVE_TIMEOUT_MS = 180_000;

async function post<T>(message: FennecCompanyEvent | FennecDocumentMove, schema: z.ZodType<T>, timeoutMs: number, fetchImpl: typeof fetch): Promise<T> {
  const { LIBRARY_ORIGIN, LIBRARY_FENNEC_SECRET } = env();
  if (!features.libraryPair() || !LIBRARY_ORIGIN || !LIBRARY_FENNEC_SECRET) throw new Error("Library is not connected (LIBRARY_FENNEC_SECRET and LIBRARY_ORIGIN)");
  const body = JSON.stringify(message);
  let response: Response;
  try {
    response = await fetchImpl(`${LIBRARY_ORIGIN.replace(/\/+$/, "")}${LIBRARY_FENNEC_PATH}`, {
      method: "POST",
      headers: signFennecToLibrary(body, LIBRARY_FENNEC_SECRET),
      body,
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    // The error's name only: a raw error can carry the URL and its chain.
    throw new Error(`Vulpes unreachable (${err instanceof Error ? err.name : "transport_error"})`);
  }
  const answer = await response.json().catch(() => null);
  if (!response.ok) {
    const code = typeof (answer as { error?: unknown } | null)?.error === "string" ? (answer as { error: string }).error : `http_${response.status}`;
    throw new Error(`Vulpes answered ${response.status} (${code.slice(0, 40)})`);
  }
  const parsed = schema.safeParse(answer);
  if (!parsed.success) throw new Error("Vulpes' answer did not parse");
  return parsed.data;
}

export function sendCompanyEvent(event: FennecCompanyEvent, fetchImpl: typeof fetch = fetch): Promise<LibraryCompanyAnswer> {
  return post(event, libraryCompanyAnswerSchema, COMPANY_TIMEOUT_MS, fetchImpl);
}

export function sendDocumentMove(move: FennecDocumentMove, fetchImpl: typeof fetch = fetch): Promise<LibraryMoveAnswer> {
  return post(move, libraryMoveAnswerSchema, MOVE_TIMEOUT_MS, fetchImpl);
}
