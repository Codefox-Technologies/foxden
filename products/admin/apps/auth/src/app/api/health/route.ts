import { sql as dsql } from "drizzle-orm";
import { dbHealth } from "@codefox/shared/http/health.ts";
import { readBuildStamp } from "@codefox/shared/updates/build-stamp.ts";
import { db } from "@/db/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Readiness, not liveness: the process being up is worth nothing if it cannot
 * reach the identity database.
 *
 * `SELECT 1` and a boolean, deliberately. No row counts, no identifiers —
 * this endpoint is reachable without authentication (nginx and the compose
 * healthcheck both hit it), and an unauthenticated endpoint on the identity
 * service tells the world nothing but whether it is serving.
 *
 * R3 exception to the minimalism: `version` is the git sha stamped into the
 * image at build (GIT_SHA build-arg, see apps/auth/Dockerfile +
 * admin-deploy.yml) so the foxden CLI can answer "which commit is live" — a
 * bare short sha discloses nothing sensitive an image tag doesn't. `null` on
 * an unstamped local/dev build.
 *
 * The decision, the body shape and what parses it are
 * `@codefox/shared/http/health.ts`, which Fennec and Culpeo answer with too.
 */
export function GET(): Promise<Response> {
  const stamp = readBuildStamp(process.env);
  return dbHealth(() => db.execute(dsql`SELECT 1`), stamp.version, { stamp });
}
