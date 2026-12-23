import { SUITE_READ_PATH } from "./suite-graph.ts";

/** The peer as `pairedPeer(app, secretKey, env)` answers it: its origin, which the operator set, and the pair's secret. */
export interface Peer {
  origin: string;
  secret: string;
}

/** What asking another app came to: a value, never a throw. */
export type PeerResult<T> =
  | { ok: true; status: number; data: T }
  | { ok: false; why: "timeout" | "network" }
  | { ok: false; why: "status"; status: number; body?: unknown }
  | { ok: false; why: "unreadable"; status: number };

/**
 * One read of an app's `/api/suite/read` as a person: the reader-bound token Admin minted for them is the credential,
 * so a redirect is an error (it would carry the token to an address nobody chose).
 */
export async function readAsPerson(ask: { origin: string; token: string; request: unknown; timeoutMs: number; fetchImpl?: typeof fetch }): Promise<PeerResult<unknown>> {
  const signal = AbortSignal.timeout(ask.timeoutMs);
  let response: Response;
  try {
    response = await (ask.fetchImpl ?? fetch)(`${ask.origin.replace(/\/+$/, "")}${SUITE_READ_PATH}`, {
      method: "POST",
      headers: { authorization: `Bearer ${ask.token}`, "content-type": "application/json" },
      body: JSON.stringify(ask.request),
      redirect: "error",
      cache: "no-store",
      signal,
    });
  } catch {
    // Never the error itself: it can carry the URL it failed on.
    return { ok: false, why: signal.aborted ? "timeout" : "network" };
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    return { ok: false, why: "status", status: response.status };
  }
  try {
    return { ok: true, status: response.status, data: await response.json() };
  } catch {
    return { ok: false, why: "unreadable", status: response.status };
  }
}
