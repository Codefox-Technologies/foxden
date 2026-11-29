/**
 * The readiness endpoint every Next product answers with (Admin, Fennec, Culpeo, Library, Cape, Pampas,
 * Corsac, Cloud, Arctic; every health route is built on it):
 * reach the database, answer `{ok:true,version}` at 200, or `{ok:false,version}`
 * at 503.
 *
 * The JSON key set and the two status codes are a contract, not a style:
 * - `packages/updater/update.sh` reads the served commit out of the raw body
 *   with a `curl -fsS` piped through a sed that matches "version":"<sha>" —
 *   so `version` must be a top-level string in COMPACT JSON (no space after
 *   the colon), and a non-2xx answer must stay non-2xx (the updater's health
 *   gate rolls a deploy back when the new commit does not appear).
 * - `tools/foxden/src/adapters/health.ts` requires a 2xx, then reads the
 *   manifest's `versionField` (`version` for every product) and `body.ok`.
 *
 * A plain `Response` on purpose: nothing in this package imports
 * `next/server`. Next route handlers may return one directly.
 */

import { stampFields, type BuildStamp } from "../updates/build-stamp.ts";

/** Probe the database — anything that throws on an unreachable one, typically
 * a `SELECT 1` through the product's own client. The value is ignored. */
export type DbProbe = () => Promise<unknown>;

/** Fields a product reports beside `ok` and `version`. `ok` and `version` in it are ignored: those two are the contract. */
export type HealthFields = Record<string, unknown>;

export interface DbHealthOptions {
  /**
   * The product's own fields, read once the probe has answered (Cape's engine epochs, Pampas' upload quota, Corsac's
   * seal checks). A throw fails the check exactly as the probe's would: 503, and the error never reaches the body.
   */
  extra?: () => HealthFields | Promise<HealthFields>;
  /**
   * Readiness beyond the database (Corsac's seal certificate): given the extra fields, false answers 503 with those
   * fields still in the body, so a healthcheck can say which check failed. Unset, a probe that answers is ready.
   */
  ready?: (fields: HealthFields) => boolean;
  /**
   * Fields reported beside `{ok:false,version}` when the probe or `extra` throws, so a body that names its checks
   * (Corsac's `db:false`) keeps naming them. Never the error: these are the product's constants, not the cause.
   */
  unavailable?: () => HealthFields;
  /**
   * The build's stamp (`updates/build-stamp.ts`): its `build`, `release` and `builtAt` ride beside `version` in
   * every product's body, so Settings > Updates, the banner and `foxden status` read one shape. `extra` may still
   * override them.
   */
  stamp?: BuildStamp;
  /** Extra response headers (Cloud's `Cache-Control: private, no-store`). */
  headers?: HeadersInit;
}

function body(ok: boolean, version: string | null, fields: HealthFields): Record<string, unknown> {
  // `ok` and `version` first and only once: update.sh pulls `version` out with a greedy pattern.
  const { ok: _ok, version: _version, ...rest } = fields;
  return { ok, version, ...rest };
}

/** `version` is the commit the image was built from (GIT_SHA build-arg); null
 * on an unstamped local/dev build. */
export async function dbHealth(probe: DbProbe, version: string | null, options: DbHealthOptions = {}): Promise<Response> {
  const { extra, ready, unavailable, headers, stamp } = options;
  // A deployment that does not want the commit on its public readiness answer (the playground) sets
  // HEALTH_HIDE_VERSION=1. The status code is unchanged, so the compose healthcheck, the deploy's own probe and the
  // updater's health gate still work; only the public `version` becomes null. Off by default, so every other
  // deployment, and the updater and `foxden` that read the commit over the box's own network, are unaffected.
  const shown = process.env.HEALTH_HIDE_VERSION === "1" ? null : version;
  let fields: HealthFields;
  try {
    await probe();
    fields = { ...(stamp ? stampFields(stamp) : {}), ...(extra ? await extra() : {}) };
  } catch {
    return Response.json(body(false, shown, unavailable ? unavailable() : {}), { status: 503, headers });
  }
  const ok = ready ? ready(fields) : true;
  return Response.json(body(ok, shown, fields), { status: ok ? 200 : 503, headers });
}
