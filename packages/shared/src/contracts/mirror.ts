/**
 * `mirror.read`: a product's row in Admin's console. A `feedCursor` that stops moving is a reader that
 * stopped, and with it every revocation.
 */

import { configStateFromEnv, type ConfigState, type LinkEnd } from "./config-state.ts";
import { readBuildStamp, shortSha } from "../updates/build-stamp.ts";
import type { AppId } from "./events.ts";
import { monthBlock, type MonthBlock, type MonthFigures, type MonthSpans } from "./month.ts";

export interface MirrorReport {
  /** `null` when the product cannot count (Arctic's in-memory fallback): "unknown", never "lost everyone". */
  users: number | null;
  /** The product's enforced role per its own user id; display only on the console's side. */
  roles: Record<string, string> | null;
  /** Who manages people here (`PEOPLE_MANAGED_BY`), verbatim; omitted by a product without the key. */
  peopleManagedBy?: string;
  /**
   * `"admin"` when who may use the product is read from Admin's directory while its levels stay its own
   * (`MEMBERSHIP_ADMIN_URL`); omitted otherwise.
   */
  membershipManagedBy?: "admin";
  /** What is configured, secret-free (`config-state.ts`); omitted by a product that has not adopted it. */
  config?: ConfigState;
  /** Which build is running (`updates/build-stamp.ts`), as facts the console words; omitted by an unstamped build. */
  build?: MirrorBuild;
  /**
   * Whether Library, where its files are, answers; omitted while they are on its own disk. A cached answer, never a
   * probe on Admin's read.
   */
  library?: LibraryReach;
  /** This month in a few figures (`./month.ts`); omitted by a product with none, or that could not count in time. */
  month?: MonthBlock;
}

export type LibraryReach = "reachable" | "unreachable";

/** Read defensively: it crossed the network from another process. */
export function parseLibraryReach(value: unknown): LibraryReach | null {
  return value === "reachable" || value === "unreachable" ? value : null;
}

/** The running build: the release a person reads, CI's build number and the short git SHA. */
export interface MirrorBuild {
  release: string | null;
  number: number | null;
  sha: string | null;
}

/** From the stamp CI baked into the image; undefined when there is none. */
export function mirrorBuild(env: Record<string, string | undefined>): MirrorBuild | undefined {
  const stamp = readBuildStamp(env);
  if (!stamp.release && stamp.build === null && !stamp.version) return undefined;
  return { release: stamp.release, number: stamp.build, sha: stamp.version ? shortSha(stamp.version) : null };
}

/** Read defensively: it crossed the network from another process. */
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

/** The process that answered. Facts only; Admin words them. */
export interface MirrorProcess {
  /** Resident memory of the answering process, in bytes. */
  memoryBytes: number;
  /** Seconds since the answering process started. */
  upSeconds: number;
}

/** Undefined where the runtime cannot say: then left out, never zero. */
export function mirrorProcess(): MirrorProcess | undefined {
  try {
    const memoryBytes = process.memoryUsage().rss;
    const upSeconds = Math.round(process.uptime());
    return memoryBytes > 0 && upSeconds >= 0 ? { memoryBytes, upSeconds } : undefined;
  } catch {
    return undefined;
  }
}

/** Read defensively: it crossed the network from another process. */
export function parseMirrorProcess(value: unknown): MirrorProcess | null {
  if (typeof value !== "object" || value === null) return null;
  const { memoryBytes, upSeconds } = value as Record<string, unknown>;
  const whole = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0;
  return whole(memoryBytes) && memoryBytes > 0 && whole(upSeconds) ? { memoryBytes: Math.round(memoryBytes), upSeconds: Math.round(upSeconds) } : null;
}

export interface MirrorOptions {
  app: AppId;
  /** Null when the product answers with no feed reader of its own (Culpeo with only the secret set). */
  cursor: () => string | null | Promise<string | null>;
  enforcement: () => string | null;
  report: () => Promise<MirrorReport>;
  now?: () => number;
  /** The answering process's own figures; the real ones unless a test says otherwise. */
  process?: () => MirrorProcess | undefined;
}

/** What a mirror says, once Admin is known to ask. */
export async function mirrorAnswer(options: Omit<MirrorOptions, "now">): Promise<Record<string, unknown>> {
  const report = await options.report();
  const self = (options.process ?? mirrorProcess)();
  return {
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
    ...(report.month === undefined ? {} : { month: report.month }),
    ...(self === undefined ? {} : { process: self }),
  };
}

/** One row of the roster a mirror reports: the product's own user id and the role it enforces for them. */
export interface MirrorUser {
  id: string;
  role: string;
}

/** What only the product knows about its mirror. `secret`, `cursor` and `enforcement` are `MirrorOptions` verbatim. */
export interface MirrorRouteOptions<User extends MirrorUser = MirrorUser> extends Omit<MirrorOptions, "report"> {
  /** Read once per probe; `null` when the product cannot count: "unknown", never "lost everyone". */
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
  /** This month's figures (`./month.ts`), between the instants given. Slow or failing, the answer goes without them. */
  month?: (spans: MonthSpans) => Promise<MonthFigures>;
  /** Local setup flags. */
  extraFacts?: () => Promise<Record<string, string>>;
  /** Facts only the product's own data can tell (`STEP_FACTS`), added to the config block's link ends. */
  extraLinks?: () => Promise<readonly LinkEnd[]>;
}

/** The config block with the product's own facts after its env-derived ends; a fact that fails to read is left out. */
async function withExtraLinks(config: ConfigState, extra: MirrorRouteOptions["extraLinks"]): Promise<ConfigState> {
  if (!extra) return config;
  const more = await extra().catch(() => []);
  return more.length > 0 ? { ...config, links: [...(config.links ?? []), ...more] } : config;
}

/** A product's roster and its own words, as the report a mirror gives. */
export function mirrorOf<User extends MirrorUser>(options: MirrorRouteOptions<User>): Omit<MirrorOptions, "now"> {
  return {
    app: options.app,
    cursor: options.cursor,
    enforcement: options.enforcement,
    report: async () => {
      const [rows, facts, month] = await Promise.all([
        options.users(),
        options.extraFacts?.().catch(() => undefined),
        options.month && monthBlock(options.month, new Date(options.now?.() ?? Date.now())),
      ]);
      const env = facts ? { ...options.env, ...facts } : options.env;
      return {
        users: rows === null ? null : rows.length,
        roles: rows === null ? null : Object.fromEntries(rows.map((user) => [user.id, options.roleFor ? options.roleFor(user) : user.role])),
        ...(options.peopleManagedBy === undefined ? {} : { peopleManagedBy: options.peopleManagedBy }),
        ...(options.membershipManagedBy === undefined ? {} : { membershipManagedBy: options.membershipManagedBy }),
        config: await withExtraLinks(configStateFromEnv(options.app, env, options.feedSecret), options.extraLinks),
        build: mirrorBuild(options.env),
        library: (await options.library?.()) ?? undefined,
        month,
      };
    },
  };
}
