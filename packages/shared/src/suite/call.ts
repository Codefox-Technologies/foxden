/**
 * One app's call to another's door (`./door.ts`): the envelope, the signature and the one way its answer is read.
 *
 * Apps on one server are updated one at a time, so the app asked may be a build that does not know this message yet:
 * `no_door`, and nothing was done.
 */
import { randomUUID } from "node:crypto";
import type { AppId } from "../contracts/events.ts";
import { signPairRequest } from "../contracts/door.ts";
import type { Peer, PeerResult } from "../contracts/peer.ts";
import { SUITE_APP_HEADER } from "../contracts/suite-graph.ts";
import { SUITE_CALL_PATH, SUITE_DOOR_HEADER, type SuiteEnvelope, type SuiteMessage } from "./message.ts";

export type SuiteCallResult<Answer> =
  | { ok: true; data: Answer }
  /** No answer: too slow, or nothing there. Whether it was done is not known. */
  | { ok: false; why: "timeout" | "network" }
  /** The app has no door, or its door does not know the message: an older build. Nothing was done. */
  | { ok: false; why: "no_door" }
  /** The door, or the message's own handler, said no. `body` is the answer's JSON, for a refusal that says more than a code. */
  | { ok: false; why: "refused"; status: number; error: string | null; body: unknown }
  | { ok: false; why: "unreadable" };

export interface SuiteCallOptions {
  from: AppId;
  to: AppId;
  /** The other app's origin and the secret the two share. */
  peer: Peer;
  timeoutMs: number;
  signal?: AbortSignal;
  now?: () => Date;
  /** The one test seam. */
  fetchImpl?: typeof fetch;
}

/**
 * The call itself: the door's response, whatever it said, or null when there is no door for this message. Throws what
 * `fetch` throws, a deadline or an address nothing answers at.
 */
export async function suiteFetch<Ask, Answer>(message: SuiteMessage<Ask, Answer>, data: Ask, options: Omit<SuiteCallOptions, "timeoutMs"> & { signal: AbortSignal }): Promise<Response | null> {
  const envelope: SuiteEnvelope = { v: 1, from: options.from, to: options.to, id: randomUUID(), message: message.name, data };
  // Serialised once: the signature covers the bytes on the wire.
  const body = JSON.stringify(envelope);
  const response = await (options.fetchImpl ?? fetch)(`${options.peer.origin.replace(/\/+$/, "")}${SUITE_CALL_PATH}`, {
    method: "POST",
    body,
    headers: { accept: "application/json", ...signPairRequest(SUITE_CALL_PATH, body, options.peer.secret, options.now), [SUITE_APP_HEADER]: options.from },
    cache: "no-store",
    // Read, never followed: an older build's session gate sends this path to its sign-in page.
    redirect: "manual",
    signal: options.signal,
  });
  // A failure on the way, or in the handler, carries no mark either, and the message may have been acted on: it is an
  // answer, never a reason to ask again elsewhere.
  if (!response.headers.has(SUITE_DOOR_HEADER) && response.status < 500) {
    await response.body?.cancel().catch(() => {});
    return null;
  }
  return response.status === 404 && errorOf(await response.clone().json().catch(() => null)) === "unknown_message" ? null : response;
}

const errorOf = (body: unknown): string | null => {
  const said = (body as { error?: unknown } | null)?.error;
  return typeof said === "string" ? said : null;
};

/** The call, and its answer read: a value, never a throw. */
export async function suiteCall<Ask, Answer>(message: SuiteMessage<Ask, Answer>, data: Ask, options: SuiteCallOptions): Promise<SuiteCallResult<Answer>> {
  const deadline = AbortSignal.timeout(options.timeoutMs);
  const signal = options.signal ? AbortSignal.any([deadline, options.signal]) : deadline;
  let response: Response | null;
  try {
    response = await suiteFetch(message, data, { ...options, signal });
  } catch {
    // Never the error itself: it can carry the address it failed on.
    return { ok: false, why: signal.aborted ? "timeout" : "network" };
  }
  if (!response) return { ok: false, why: "no_door" };
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) return { ok: false, why: "refused", status: response.status, error: errorOf(body), body };
  if (body === undefined) return { ok: false, why: "unreadable" };
  if (!message.answer) return { ok: true, data: body as Answer };
  const read = message.answer.safeParse(body);
  return read.success ? { ok: true, data: read.data } : { ok: false, why: "unreadable" };
}

/**
 * `suiteCall`, read as a status or a value, which is what most callers take. A message the other app does not know yet
 * is a 404.
 */
export async function askPeer<Ask, Answer>(message: SuiteMessage<Ask, Answer>, data: Ask, options: SuiteCallOptions): Promise<PeerResult<Answer>> {
  const said = await suiteCall(message, data, options);
  if (said.ok) return { ok: true, status: 200, data: said.data };
  switch (said.why) {
    case "no_door":
      return { ok: false, why: "status", status: 404 };
    case "refused":
      // Both are 503, "not now", to a caller that gives up on a 4xx: the other app holds no secret yet (404 is a build
      // too old), or began after this call was signed. Nothing was done.
      return { ok: false, why: "status", status: said.error === "not_configured" || said.error === "replayed" ? 503 : said.status, body: said.body };
    case "unreadable":
      return { ok: false, why: "unreadable", status: 200 };
    default:
      return { ok: false, why: said.why };
  }
}
