/**
 * Admin asks a product to update itself; only the product holds its updater's secret. Signed with the feed secret,
 * a timestamp, and the method and path, so a read cannot be replayed as an update. A POST names no version: the
 * product installs the newest build its own check offers, or refuses. Without the feed secret there is no route.
 * A product that keeps the updater's secret out of its app on purpose answers the read and refuses the update.
 */

import { DEFAULT_MAX_SKEW_SECONDS, TIMESTAMP_HEADER } from "../contracts/feed-client.ts";
import { SIGNATURE_HEADER, signBody, verifySignature } from "../contracts/hmac.ts";
import { sidecarCheck } from "./registry-check.ts";
import { answerApply, readUpdatesStatus, releaseNotesUrl, type UpdatesInputs, type UpdatesStatus } from "./status.ts";
import { readBuildStamp } from "./build-stamp.ts";
import { requestRestart, requestUpdate, TAG_PATTERN, updaterConfigured, updaterStatus, type UpdaterEndpoint } from "./updater-client.ts";

/** Where a product answers Admin about its own updates. */
export const SUITE_UPDATE_PATH = "/api/admin/update";

/** The query is part of what is signed, so an update cannot be replayed as a restart or the reverse. */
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
  /** Asks the box updater for a build. */
  request: (tag: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  /** Asks the box updater to restart the running build (`requestRestart`). A product without it cannot be restarted from Admin. */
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

  if (request.method === "GET") return Response.json(await readUpdatesStatus(options.inputs), { headers: noStore });
  if (request.method === "POST") return action === "restart" ? restartRunning(options) : installNewest(options);
  return Response.json({ error: "method_not_allowed" }, { status: 405, headers: noStore });
}

export type SuiteUpdateDeps = Omit<SuiteUpdateOptions, "secret" | "now">;
const NO_STORE = { "cache-control": "no-store" };

/** Restart the build that is running, through the box updater. */
export async function restartRunning(options: SuiteUpdateDeps): Promise<Response> {
  if (!options.restart) return Response.json({ error: "This product cannot be restarted from Admin yet. Restart it on the server, with foxden restart." }, { status: 404, headers: NO_STORE });
  if (!options.inputs.configured) {
    return Response.json({ error: "This product keeps its updater away from its app, so it is restarted on the server, with foxden restart." }, { status: 409, headers: NO_STORE });
  }
  // A restart never names another build.
  const running = options.inputs.stamp.version;
  if (!running || !TAG_PATTERN.test(running)) {
    return Response.json({ error: "This build carries no version, so its updater cannot be told what to restart. Restart it on the server, with foxden restart." }, { status: 409, headers: NO_STORE });
  }
  const asked = await options.restart(running);
  return asked.ok ? Response.json({ ok: true }, { status: 202, headers: NO_STORE }) : Response.json({ error: asked.error }, { status: 502, headers: NO_STORE });
}

/** Install the newest published build, or say there is none. */
export async function installNewest(options: SuiteUpdateDeps): Promise<Response> {
  const check = await options.inputs.check();
  if (check.state !== "available") {
    return Response.json({ error: "No newer version is published, so there is nothing to install." }, { status: 409, headers: NO_STORE });
  }
  const answer = await answerApply({
    body: { tag: check.latest },
    configured: options.inputs.configured,
    check: options.inputs.check,
    request: options.request,
  });
  return Response.json(answer.body, { status: answer.status, headers: NO_STORE });
}

/**
 * The route of a product the box updater rolls (every one but Arctic). Its file also exports the `dynamic` and
 * `runtime` Next reads. A null feed secret means no route.
 */
export function sidecarSuiteUpdate(request: Request, product: { secret: string | null | undefined; updater: UpdaterEndpoint }): Promise<Response> {
  return answerSuiteUpdate(request, { ...sidecarUpdates(product.updater), secret: product.secret });
}

export function sidecarUpdates(updater: UpdaterEndpoint): SuiteUpdateDeps {
  return {
    inputs: {
      stamp: readBuildStamp(process.env),
      check: () => sidecarCheck(updater),
      configured: updaterConfigured(updater),
      journal: () => updaterStatus(updater),
      notesUrl: releaseNotesUrl(process.env),
    },
    request: (tag) => requestUpdate(updater, tag),
    // Admin's Restart button: the running build, recreated through the same updater (`requestRestart`).
    restart: (tag) => requestRestart(updater, tag),
  };
}

export type SuiteUpdateStatus = UpdatesStatus;
