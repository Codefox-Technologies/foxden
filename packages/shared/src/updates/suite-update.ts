/**
 * Codefox Admin runs a product's update (the roles and settings paper, step 4: Updates live in Admin).
 *
 * The update itself is still the product's: its own sidecar, reached with the secret only that product holds. What
 * moves is who asks. Admin's Updates page reads each product's update status and asks for the newest published
 * build over one signed route, `/api/admin/update`, so an Owner updates every product from one page and a
 * connected product needs no Updates page of its own.
 *
 * The route is signed like the mirror (`contracts/mirror.ts`): the product's feed secret, a timestamp, and the
 * method and path in the signed string, so a read cannot be replayed as an update. A POST names no version: the
 * product installs the newest build its own check offers, or refuses. Without the feed secret there is no route.
 * A product that keeps the sidecar's secret out of its app on purpose (Corsac, Pampas) answers the read and
 * refuses the update with the sentence its own page shows.
 */

import { DEFAULT_MAX_SKEW_SECONDS, TIMESTAMP_HEADER } from "../contracts/feed-client.ts";
import { SIGNATURE_HEADER, signBody, verifySignature } from "../contracts/hmac.ts";
import { answerApply, readUpdatesStatus, type UpdatesInputs, type UpdatesStatus } from "./status.ts";
import { TAG_PATTERN } from "./updater-client.ts";

/** Where a product answers Admin about its own updates. */
export const SUITE_UPDATE_PATH = "/api/admin/update";

/**
 * A restart is the same route asked with `?action=restart` (fewer things done on the server's command
 * line). The query is part of what is signed, so a request to update cannot be replayed as a restart or the
 * reverse.
 */
export const SUITE_RESTART_QUERY = "?action=restart";

const signedString = (timestamp: string, method: string, path: string) => `${timestamp}.${method.toUpperCase()}.${path}`;

/** Admin's side: the headers for one call to a product's route; `query` is the route's query string, when it has one. */
export function suiteUpdateHeaders(method: "GET" | "POST", secret: string, now: number = Date.now(), query: string = ""): Record<string, string> {
  const timestamp = Math.floor(now / 1000).toString();
  return {
    accept: "application/json",
    [TIMESTAMP_HEADER]: timestamp,
    [SIGNATURE_HEADER]: signBody(signedString(timestamp, method, `${SUITE_UPDATE_PATH}${query}`), secret),
  };
}

export interface SuiteUpdateOptions {
  /** The feed secret, or null when Admin is not connected: then there is no route. */
  secret: string | null | undefined;
  /** What the product's own Updates page reads. */
  inputs: UpdatesInputs;
  /** Asks the product's sidecar for a build. */
  request: (tag: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  /** Asks the product's sidecar to restart the running build (`requestRestart`). A product without it cannot be restarted from Admin. */
  restart?: (tag: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  now?: () => number;
}

/** The product's route, for GET (its update status) and POST (install the newest published build). */
export async function answerSuiteUpdate(request: Request, options: SuiteUpdateOptions): Promise<Response> {
  const noStore = { "cache-control": "no-store" };
  if (!options.secret) return Response.json({ error: "not_configured" }, { status: 404, headers: noStore });

  const timestamp = request.headers.get(TIMESTAMP_HEADER);
  if (!timestamp || !/^\d+$/.test(timestamp)) return Response.json({ error: "bad_timestamp" }, { status: 401, headers: noStore });
  const nowSeconds = Math.floor((options.now?.() ?? Date.now()) / 1000);
  if (Math.abs(nowSeconds - Number(timestamp)) > DEFAULT_MAX_SKEW_SECONDS) {
    return Response.json({ error: "stale_request" }, { status: 401, headers: noStore });
  }
  const url = new URL(request.url);
  if (!verifySignature(signedString(timestamp, request.method, `${url.pathname}${url.search}`), options.secret, request.headers.get(SIGNATURE_HEADER))) {
    return Response.json({ error: "bad_signature" }, { status: 401, headers: noStore });
  }
  const action = url.searchParams.get("action");
  if (action !== null && !(request.method === "POST" && url.search === SUITE_RESTART_QUERY)) {
    return Response.json({ error: "unknown_action" }, { status: 400, headers: noStore });
  }

  if (request.method === "GET") {
    return Response.json(await readUpdatesStatus(options.inputs), { headers: noStore });
  }
  if (request.method === "POST" && action === "restart") {
    if (!options.restart) return Response.json({ error: "This product cannot be restarted from Admin yet. Restart it on the server, with foxden restart." }, { status: 404, headers: noStore });
    if (!options.inputs.configured) {
      return Response.json({ error: "This product keeps its updater away from its app, so it is restarted on the server, with foxden restart." }, { status: 409, headers: noStore });
    }
    // The build that is running, from its own stamp: a restart never names another one.
    const running = options.inputs.stamp.version;
    if (!running || !TAG_PATTERN.test(running)) {
      return Response.json({ error: "This build carries no version, so its updater cannot be told what to restart. Restart it on the server, with foxden restart." }, { status: 409, headers: noStore });
    }
    const asked = await options.restart(running);
    return asked.ok ? Response.json({ ok: true }, { status: 202, headers: noStore }) : Response.json({ error: asked.error }, { status: 502, headers: noStore });
  }
  if (request.method === "POST") {
    const check = await options.inputs.check();
    if (check.state !== "available") {
      return Response.json({ error: "No newer version is published, so there is nothing to install." }, { status: 409, headers: noStore });
    }
    const answer = await answerApply({
      body: { tag: check.latest },
      configured: options.inputs.configured,
      check: options.inputs.check,
      request: options.request,
    });
    return Response.json(answer.body, { status: answer.status, headers: noStore });
  }
  return Response.json({ error: "method_not_allowed" }, { status: 405, headers: noStore });
}

/** What Admin learns from a product's GET. `null` when the product did not answer or has no such route yet. */
export type SuiteUpdateStatus = UpdatesStatus;
