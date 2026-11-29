/**
 * `GET /api/admin/mirror`: a product's row in Codefox Admin's Suite panel, answered once for every product.
 *
 * The console asks, on its own dashboard; nothing here is on a product request's path. `feedCursor` is what earns
 * it: a cursor that stops moving is a reader that stopped, and with it every revocation. Signed with the feed's
 * secret in the feed's scheme, over this path and query, so there is one credential per product, not two.
 *
 * Web-standard `Request`/`Response` only, so it runs under Next and plain Node alike.
 */

import { DEFAULT_MAX_SKEW_SECONDS, TIMESTAMP_HEADER } from "./feed-client.ts";
import { SIGNATURE_HEADER, verifySignature } from "./hmac.ts";
import { configStateFromEnv, type ConfigState, type LinkEnd } from "./config-state.ts";
import { readBuildStamp, shortSha } from "../updates/build-stamp.ts";
import type { AppId } from "./events.ts";

export interface MirrorReport {
  /** `null` when the product cannot count (Arctic's in-memory fallback): "unknown", never "lost everyone". */
  users: number | null;
  /** The product's enforced role per its own user id; display only on the console's side. */
  roles: Record<string, string> | null;
  /** Who manages people here (`PEOPLE_MANAGED_BY`), verbatim; omitted by a product without the key. */
  peopleManagedBy?: string;
  /**
   * `"admin"` when who may use the product is read from Admin's directory while its levels stay the product's own
   * (Arctic paired with Admin, `MEMBERSHIP_ADMIN_URL`); omitted otherwise. Lets the console say so instead of
   * reading a local `peopleManagedBy` as "people are managed here".
   */
  membershipManagedBy?: "admin";
  /** What is configured, secret-free (`config-state.ts`); omitted by a product that has not adopted it. */
  config?: ConfigState;
  /** Which build is running (`updates/build-stamp.ts`), as facts the console words; omitted by an unstamped build. */
  build?: MirrorBuild;
  /**
   * Whether the product reaches Library, where it keeps its files: omitted while its files are on its own disk, or by
   * a product that does not say. A cached answer, never a probe on Admin's read.
   */
  library?: LibraryReach;
}

export type LibraryReach = "reachable" | "unreachable";

/** Read a mirror's `library` defensively: it crossed the network from another process. */
export function parseLibraryReach(value: unknown): LibraryReach | null {
  return value === "reachable" || value === "unreachable" ? value : null;
}

/** The running build: the release a person reads, CI's build number and the short git SHA. */
export interface MirrorBuild {
  release: string | null;
  number: number | null;
  sha: string | null;
}

/** The build block of a mirror answer, from the stamp CI baked into the image; undefined when there is none. */
export function mirrorBuild(env: Record<string, string | undefined>): MirrorBuild | undefined {
  const stamp = readBuildStamp(env);
  if (!stamp.release && stamp.build === null && !stamp.version) return undefined;
  return { release: stamp.release, number: stamp.build, sha: stamp.version ? shortSha(stamp.version) : null };
}

/** Read a mirror's build block defensively: it crossed the network from another process. */
export function parseMirrorBuild(value: unknown): MirrorBuild | null {
  if (typeof value !== "object" || value === null) return null;
  const { release, number, sha } = value as Record<string, unknown>;
  const build: MirrorBuild = {
    release: typeof release === "string" && /^\d+(\.\d+){0,4}$/.test(release) ? release : null,
    number: typeof number === "number" && Number.isInteger(number) && number > 0 ? number : null,
    sha: typeof sha === "string" && /^[0-9a-f]{7,40}$/.test(sha) ? sha.slice(0, 10) : null,
  };
  return build.release || build.number !== null || build.sha ? build : null;
}

/** The process that answered: how much memory it holds and how long it has been up. Facts only; Admin words them. */
export interface MirrorProcess {
  /** Resident memory of the answering process, in bytes. */
  memoryBytes: number;
  /** Seconds since the answering process started. */
  upSeconds: number;
}

/** This process, as a mirror reports it; undefined where the runtime cannot say (it is then left out, never zero). */
export function mirrorProcess(): MirrorProcess | undefined {
  try {
    const memoryBytes = process.memoryUsage().rss;
    const upSeconds = Math.round(process.uptime());
    return memoryBytes > 0 && upSeconds >= 0 ? { memoryBytes, upSeconds } : undefined;
  } catch {
    return undefined;
  }
}

/** Read a mirror's process block defensively: it crossed the network from another process. */
export function parseMirrorProcess(value: unknown): MirrorProcess | null {
  if (typeof value !== "object" || value === null) return null;
  const { memoryBytes, upSeconds } = value as Record<string, unknown>;
  const whole = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0;
  return whole(memoryBytes) && memoryBytes > 0 && whole(upSeconds) ? { memoryBytes: Math.round(memoryBytes), upSeconds: Math.round(upSeconds) } : null;
}

export interface MirrorOptions {
  app: AppId;
  /** The feed secret, or null when the feed is not wired: then there is nothing to verify against and no endpoint. */
  secret: string | null | undefined;
  /** Null when the product answers with no feed reader of its own (Culpeo with only the secret set). */
  cursor: () => string | null | Promise<string | null>;
  enforcement: () => string | null;
  report: () => Promise<MirrorReport>;
  now?: () => number;
  /** The answering process's own figures; the real ones unless a test says otherwise. */
  process?: () => MirrorProcess | undefined;
}

/** Verify the console's signature and answer, or refuse with the one error vocabulary every product used. */
export async function answerMirror(request: Request, options: MirrorOptions): Promise<Response> {
  // An unauthenticated endpoint reporting who is here is not a default: no secret, no endpoint.
  if (!options.secret) return Response.json({ error: "not_configured" }, { status: 404 });

  const timestamp = request.headers.get(TIMESTAMP_HEADER);
  if (!timestamp || !/^\d+$/.test(timestamp)) return Response.json({ error: "bad_timestamp" }, { status: 401 });
  const nowSeconds = Math.floor((options.now?.() ?? Date.now()) / 1000);
  if (Math.abs(nowSeconds - Number(timestamp)) > DEFAULT_MAX_SKEW_SECONDS) {
    return Response.json({ error: "stale_request" }, { status: 401 });
  }
  const url = new URL(request.url);
  if (!verifySignature(`${timestamp}.${url.pathname}${url.search}`, options.secret, request.headers.get(SIGNATURE_HEADER))) {
    return Response.json({ error: "bad_signature" }, { status: 401 });
  }

  const report = await options.report();
  const self = (options.process ?? mirrorProcess)();
  return Response.json(
    {
      app: options.app,
      users: report.users,
      feedCursor: await options.cursor(),
      enforcement: options.enforcement(),
      roles: report.roles,
      ...(report.peopleManagedBy === undefined ? {} : { peopleManagedBy: report.peopleManagedBy }),
      ...(report.membershipManagedBy === undefined ? {} : { membershipManagedBy: report.membershipManagedBy }),
      ...(report.config === undefined ? {} : { config: report.config }),
      ...(report.build === undefined ? {} : { build: report.build }),
      ...(report.library === undefined ? {} : { library: report.library }),
      ...(self === undefined ? {} : { process: self }),
    },
    { headers: { "cache-control": "no-store" } },
  );
}

/** One row of the roster a mirror reports: the product's own user id and the role it enforces for them. */
export interface MirrorUser {
  id: string;
  role: string;
}

/**
 * What a product's `/api/admin/mirror` route is made of, minus the parts only it knows. `mirrorRouteResponse` owns
 * the skeleton every route used to copy (`answerMirror` and the report built around its roster); the product owns
 * its roster query, the role the console shows for a row where that is not its own word, and who manages its people.
 * `secret`, `cursor` and `enforcement` are `MirrorOptions` verbatim, so a product's own gates and wrappers survive.
 */
export interface MirrorRouteOptions<User extends MirrorUser = MirrorUser> extends Omit<MirrorOptions, "report"> {
  /**
   * The roster, read once per probe; `null` when the product cannot count (Arctic's in-memory fallback): "unknown",
   * never "lost everyone".
   */
  users: () => Promise<readonly User[] | null>;
  /** The role the console shows for a row, where it is not the product's own word (Fennec: a member who sees the team is a `manager`). Omit for the row's own `role`. */
  roleFor?: (user: User) => string;
  /** Who manages people here (`PEOPLE_MANAGED_BY`), verbatim; omitted from the answer when the product has no word. */
  peopleManagedBy?: string;
  /** `"admin"` when membership is read from Admin's directory and only levels stay here (`MirrorReport`). */
  membershipManagedBy?: "admin";
  /** The raw environment, as `configStateFromEnv` takes it. */
  env: Record<string, string | undefined>;
  /** The feed secret the config block judges readiness by: the env's `CODEFOX_AUTH_FEED_SECRET`, or Arctic's `adminFeed()?.secret`. */
  feedSecret: string | null | undefined;
  /** Whether Library, the product's file store, answers (`MirrorReport.library`); null or omitted says nothing. */
  library?: () => Promise<LibraryReach | null>;
  /** Facts only the product's own data can tell (`STEP_FACTS`), added to the config block's link ends. */
  extraLinks?: () => Promise<readonly LinkEnd[]>;
}

/** The config block with the product's own facts after its env-derived ends; a fact that fails to read is left out. */
async function withExtraLinks(config: ConfigState, extra: MirrorRouteOptions["extraLinks"]): Promise<ConfigState> {
  if (!extra) return config;
  const more = await extra().catch(() => []);
  return more.length > 0 ? { ...config, links: [...(config.links ?? []), ...more] } : config;
}

/**
 * The body of a product's `/api/admin/mirror` route: everything the seven Next routes copied, in one call, so the
 * route file keeps only its roster and its own words. `answerMirror` still answers; this builds the report around it.
 */
export function mirrorRouteResponse<User extends MirrorUser>(
  request: Request,
  options: MirrorRouteOptions<User>,
): Promise<Response> {
  return answerMirror(request, {
    app: options.app,
    secret: options.secret,
    cursor: options.cursor,
    enforcement: options.enforcement,
    now: options.now,
    report: async () => {
      const rows = await options.users();
      return {
        users: rows === null ? null : rows.length,
        roles: rows === null ? null : Object.fromEntries(rows.map((user) => [user.id, options.roleFor ? options.roleFor(user) : user.role])),
        ...(options.peopleManagedBy === undefined ? {} : { peopleManagedBy: options.peopleManagedBy }),
        ...(options.membershipManagedBy === undefined ? {} : { membershipManagedBy: options.membershipManagedBy }),
        config: await withExtraLinks(configStateFromEnv(options.app, options.env, options.feedSecret), options.extraLinks),
        build: mirrorBuild(options.env),
        library: (await options.library?.()) ?? undefined,
      };
    },
  });
}
