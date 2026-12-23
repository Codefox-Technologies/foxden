import { APP_IDS, type AppId } from "@codefox/shared/contracts/events.ts";
import { and, desc, eq, gt, isNull, or, sql } from "drizzle-orm";
import { generateToken, hashToken } from "@/common/crypto";
import { newId } from "@/common/ids";
import type { Db, DbOrTx } from "@/db/client";
import { env } from "@/config/env";
import { appGrants, identities, mcpApiKeys, orgs } from "@/db/schema";
import { writeAudit } from "@/modules/audit/service";
import { noteAgentCredential } from "@/modules/notifications/writers";

/**
 * Personal keys for the `foxden` gateway (`/api/suite/mcp`), the suite's one MCP server.
 *
 * The raw key (`cfs_<random>`) is returned once and never stored, only its keyed hash, exactly
 * like a console session token but under the `mcp` purpose so the two can never be presented for
 * each other. **Authentication resolves powers live, every request** ({@link authenticateSuiteKey}):
 * the key says who you are; live grants, identity status and org status say what you may do.
 *
 * Old `cfa_` rows (`resource = 'admin'`, the retired console `/api/mcp`) stay listable and
 * revocable, and nothing authenticates them.
 */

/** `cfs_` + 8 characters. A prefix is not a credential. */
const PREFIX_LEN = 12;
const MAX_LABEL = 64;

/**
 * Which endpoint a key opens. `suite` is the `foxden` gateway at `/api/suite/mcp` (`cfs_`).
 * `admin` (`cfa_`) is the retired console `/api/mcp`: rows remain, nothing accepts them.
 */
type McpKeyResource = "admin" | "suite";

export const MCP_KEY_PREFIX: Record<McpKeyResource, string> = { admin: "cfa_", suite: "cfs_" };

/** What an Owner set on one agent's key when they made it (migration 0072). A person's key, and a machine client's token, has none. */
export interface KeyLimits {
  /** Null is every app the agent holds. A limit grants nothing: what the agent does not hold stays shut. */
  onlyApps: AppId[] | null;
  readOnly: boolean;
  /** What reaches somebody outside the company goes at once, instead of waiting for a person. */
  sendsAlone: boolean;
}
const NO_LIMITS: KeyLimits = { onlyApps: null, readOnly: false, sendsAlone: false };
const LIMIT_COLUMNS = { onlyApps: mcpApiKeys.onlyApps, readOnly: mcpApiKeys.readOnly, sendsAlone: mcpApiKeys.sendsAlone };

interface McpKeyRow extends KeyLimits {
  id: string;
  label: string;
  prefix: string;
  resource: McpKeyResource;
  lastUsedAt: Date | null;
  /** Null: works until revoked (every key minted before migration 0038). */
  expiresAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
}

/** The console caller the gateway serves Admin's own tools as, in-process (`suite-mcp/deps.ts`). */
export interface McpCaller {
  keyId: string;
  identityId: string;
  email: string;
  orgId: string;
  /** `management` role vocabulary: `owner` writes, `member` reads. */
  role: string;
}

export class McpKeyRefused extends Error {
  readonly reason: | "label_required"
      | "label_too_long"
      | "not_an_admin"
      | "no_app_access"
      | "not_an_agent"
      | "unknown_app"
      | "bad_expiry";
  constructor(
    reason:
      | "label_required"
      | "label_too_long"
      | "not_an_admin"
      | "no_app_access"
      | "not_an_agent"
      | "unknown_app"
      | "bad_expiry",
    message: string,
  ) {
    super(message);
    this.reason = reason;
    this.name = "McpKeyRefused";
  }
}

const DAY_MS = 86_400_000;

/** True when a key's expiry has passed. Null never expires. */
export function keyExpired(expiresAt: Date | null | undefined, now: Date = new Date()): boolean {
  return !!expiresAt && expiresAt.getTime() <= now.getTime();
}

/**
 * The expiry a key minted for an agent gets when the minter says nothing:
 * `AGENT_KEY_TTL_DAYS` from now (a setting, default 90), or null when the
 * setting is 0. An explicit `expiresAt` (a date, or null for none) always wins.
 */
function defaultAgentKeyExpiry(now: Date = new Date()): Date | null {
  const days = env().AGENT_KEY_TTL_DAYS;
  return days > 0 ? new Date(now.getTime() + days * DAY_MS) : null;
}

function checkExpiry(expiresAt: Date | null | undefined): Date | null {
  if (expiresAt === undefined || expiresAt === null) return null;
  if (Number.isNaN(expiresAt.getTime()) || expiresAt.getTime() <= Date.now()) {
    throw new McpKeyRefused("bad_expiry", "a key's expiry must be a date in the future.");
  }
  return expiresAt;
}

/**
 * Mint a `cfs_` key for the `foxden` gateway. Returns the RAW key once.
 *
 * The gate is wider than {@link createMcpKey}'s on purpose: anybody active, in
 * an active org, with at least one live app grant may connect — the gateway
 * then reaches only the products they hold, as themselves, and each product
 * decides what they may do there. Nobody without a single grant gets a key,
 * for the same reason as above: a credential that opens nothing is a dead
 * object somebody later "fixes".
 */
export async function createSuiteKey(
  db: Db,
  input: { identityId: string; label: string; actorIdentityId: string; expiresAt?: Date | null },
): Promise<{ token: string; row: McpKeyRow }> {
  const label = checkLabel(input.label);
  if (!(await maySuiteConnect(db, input.identityId))) {
    throw new McpKeyRefused(
      "no_app_access",
      "only an active identity holding at least one live app grant can connect the suite gateway.",
    );
  }
  return insertKey(db, { ...input, label, resource: "suite", expiresAt: checkExpiry(input.expiresAt) });
}

/**
 * Mint a `cfs_` key for an **agent**, on an owner's say-so. Returns the RAW key
 * once, for the owner to hand to the agent's runtime.
 *
 * The one exception to "nobody mints a key for somebody else", and it is
 * narrow on purpose: the identity must be `kind = 'agent'`. An agent never
 * signs in, so it can never consent to a key itself, and a key minted for it
 * is unambiguously the agent's — the actor is recorded on the audit row. For a
 * person this refuses, exactly as before: their key is one only they have seen.
 * The rest of the gate is {@link createSuiteKey}'s.
 */
export async function createAgentSuiteKey(
  db: Db,
  input: {
    identityId: string;
    label: string;
    actorIdentityId: string;
    /** A date; null for a key that never expires; omitted for `AGENT_KEY_TTL_DAYS` from now. */
    expiresAt?: Date | null;
    limits?: KeyLimits;
  },
): Promise<{ token: string; row: McpKeyRow }> {
  const label = checkLabel(input.label);
  const [target] = await db
    .select({ kind: identities.kind })
    .from(identities)
    .where(eq(identities.id, input.identityId))
    .limit(1);
  if (target?.kind !== "agent") {
    throw new McpKeyRefused(
      "not_an_agent",
      "a key can be minted for somebody else only when they are an agent; a person mints their own.",
    );
  }
  if (!(await maySuiteConnect(db, input.identityId))) {
    throw new McpKeyRefused(
      "no_app_access",
      "grant the agent at least one app first: a suite key for an identity with no live grant opens nothing.",
    );
  }
  const limits = input.limits ?? NO_LIMITS;
  if (limits.onlyApps && (limits.onlyApps.length === 0 || limits.onlyApps.some((app) => !APP_IDS.includes(app)))) {
    throw new McpKeyRefused("unknown_app", "a key can be limited only to apps this suite has.");
  }
  const expiresAt = input.expiresAt === undefined ? defaultAgentKeyExpiry() : checkExpiry(input.expiresAt);
  const made = await insertKey(db, { ...input, label, resource: "suite", expiresAt, limits });
  // The console's bell, after the key is committed: the label, never the key.
  await noteAgentCredential(db, { agentId: input.identityId, actorId: input.actorIdentityId, what: "key" });
  return made;
}

/**
 * The access token of the `client_credentials` grant: a short-lived `cfs_` key
 * for an **agent**, minted at the token endpoint when its machine client
 * authenticates. It is an ordinary suite key (same table, same revoke, same
 * live grant resolution on every call) that expires in `AGENT_TOKEN_TTL_SECONDS`.
 *
 * The agent check lives here, beside the mint, and not only at the route: a
 * person's identity is refused (`not_an_agent`) whatever client asked, and an
 * agent that is suspended, in a suspended org or without a live grant gets
 * nothing (`no_app_access`). The actor is the agent itself: it asked, with its
 * own secret.
 */
export async function createAgentTokenKey(
  db: Db,
  input: { identityId: string; clientName: string },
): Promise<{ token: string; expiresAt: Date; ttlSeconds: number }> {
  const [target] = await db
    .select({ kind: identities.kind })
    .from(identities)
    .where(eq(identities.id, input.identityId))
    .limit(1);
  if (target?.kind !== "agent") {
    throw new McpKeyRefused("not_an_agent", "the client_credentials grant is for agent identities only.");
  }
  if (!(await maySuiteConnect(db, input.identityId))) {
    throw new McpKeyRefused(
      "no_app_access",
      "only an active agent in an active organisation holding at least one live app grant can be issued a token.",
    );
  }
  const ttlSeconds = env().AGENT_TOKEN_TTL_SECONDS;
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
  const label = checkLabel(`OAuth · ${input.clientName.trim() || "agent client"}`.slice(0, MAX_LABEL));
  const { token } = await insertKey(db, {
    identityId: input.identityId,
    label,
    actorIdentityId: input.identityId,
    resource: "suite",
    expiresAt,
  });
  return { token, expiresAt, ttlSeconds };
}

/**
 * May this identity hold a suite key right now: active identity, active org,
 * and at least one live grant for any app. The consent screen asks this
 * before drawing Allow, and {@link createSuiteKey} asks it again.
 */
export async function maySuiteConnect(db: DbOrTx, identityId: string): Promise<boolean> {
  const rows = await db
    .select({ status: identities.status, orgStatus: orgs.status })
    .from(identities)
    .innerJoin(orgs, eq(identities.orgId, orgs.id))
    .where(eq(identities.id, identityId))
    .limit(1);
  const row = rows[0];
  if (!row || row.status !== "active" || row.orgStatus !== "active") return false;
  const grants = await db
    .select({ app: appGrants.app })
    .from(appGrants)
    .where(and(eq(appGrants.identityId, identityId), isNull(appGrants.revokedAt)))
    .limit(1);
  return grants.length > 0;
}

function checkLabel(raw: string): string {
  const label = raw.trim();
  if (!label) throw new McpKeyRefused("label_required", "a key needs a label.");
  if (label.length > MAX_LABEL) {
    throw new McpKeyRefused("label_too_long", `a label is at most ${MAX_LABEL} characters.`);
  }
  return label;
}

async function insertKey(
  db: Db,
  input: {
    identityId: string;
    label: string;
    actorIdentityId: string;
    resource: McpKeyResource;
    expiresAt?: Date | null;
    limits?: KeyLimits;
  },
): Promise<{ token: string; row: McpKeyRow }> {
  const { label, resource, limits = NO_LIMITS } = input;
  const expiresAt = input.expiresAt ?? null;
  const token = `${MCP_KEY_PREFIX[resource]}${generateToken()}`;
  const id = newId("mck");
  const now = new Date();

  await db.transaction(async (tx) => {
    await tx.insert(mcpApiKeys).values({
      id,
      identityId: input.identityId,
      tokenHash: hashToken(token, "mcp"),
      label,
      prefix: token.slice(0, PREFIX_LEN),
      resource,
      expiresAt,
      ...limits,
      createdAt: now,
    });
    await writeAudit(tx, {
      actorIdentityId: input.actorIdentityId,
      action: "mcp_key.created",
      entityType: "mcp_key",
      entityId: id,
      // The label and the prefix, never the key. This row is readable by every
      // console admin for years.
      after: {
        identityId: input.identityId,
        label,
        prefix: token.slice(0, PREFIX_LEN),
        resource,
        expiresAt: expiresAt?.toISOString() ?? null,
        ...limits,
      },
    });
  });

  return {
    token,
    row: {
      id,
      label,
      prefix: token.slice(0, PREFIX_LEN),
      resource,
      lastUsedAt: null,
      expiresAt,
      revokedAt: null,
      createdAt: now,
      ...limits,
    },
  };
}

/** One identity's keys, active and revoked, newest first. Never returns hashes. */
export async function listMcpKeys(db: DbOrTx, identityId: string): Promise<McpKeyRow[]> {
  return db
    .select({
      id: mcpApiKeys.id,
      label: mcpApiKeys.label,
      prefix: mcpApiKeys.prefix,
      resource: mcpApiKeys.resource,
      lastUsedAt: mcpApiKeys.lastUsedAt,
      expiresAt: mcpApiKeys.expiresAt,
      revokedAt: mcpApiKeys.revokedAt,
      createdAt: mcpApiKeys.createdAt,
      ...LIMIT_COLUMNS,
    })
    .from(mcpApiKeys)
    .where(eq(mcpApiKeys.identityId, identityId))
    .orderBy(desc(mcpApiKeys.createdAt));
}

interface McpKeyWithOwner extends McpKeyRow {
  identityId: string;
  email: string;
  name: string | null;
  kind: "person" | "agent";
}

/**
 * Every live key in the estate, for the console's MCP page. A key past its
 * expiry is not live and is not listed (it opens nothing).
 *
 * Unlike the products' own MCP surfaces — where revoke is scoped to the owner
 * and an administrator has no path at all — this console is the administrative
 * view by design: it is the service that decides who is an administrator, so
 * it is the one place that can answer "who can drive this console from Claude".
 */
export async function listAllMcpKeys(db: DbOrTx): Promise<McpKeyWithOwner[]> {
  return db
    .select({
      id: mcpApiKeys.id,
      label: mcpApiKeys.label,
      prefix: mcpApiKeys.prefix,
      resource: mcpApiKeys.resource,
      lastUsedAt: mcpApiKeys.lastUsedAt,
      expiresAt: mcpApiKeys.expiresAt,
      revokedAt: mcpApiKeys.revokedAt,
      createdAt: mcpApiKeys.createdAt,
      ...LIMIT_COLUMNS,
      identityId: identities.id,
      email: identities.email,
      name: identities.name,
      kind: identities.kind,
    })
    .from(mcpApiKeys)
    .innerJoin(identities, eq(mcpApiKeys.identityId, identities.id))
    .where(and(isNull(mcpApiKeys.revokedAt), or(isNull(mcpApiKeys.expiresAt), gt(mcpApiKeys.expiresAt, sql`now()`))))
    .orderBy(desc(mcpApiKeys.createdAt));
}

/**
 * Revoke a key. Returns whether a live key was actually revoked, so the caller
 * can gate its audit row — a request for a missing or already-revoked id must
 * not forge an entry.
 *
 * `ownerIdentityId` scopes it to one person's own keys (the self-serve path).
 * Omit it for the administrative path, which may revoke anyone's — that
 * asymmetry is the point of this console.
 */
export async function revokeMcpKey(
  db: Db,
  input: { id: string; actorIdentityId: string; ownerIdentityId?: string },
): Promise<boolean> {
  const scope = input.ownerIdentityId
    ? and(
        eq(mcpApiKeys.id, input.id),
        eq(mcpApiKeys.identityId, input.ownerIdentityId),
        isNull(mcpApiKeys.revokedAt),
      )
    : and(eq(mcpApiKeys.id, input.id), isNull(mcpApiKeys.revokedAt));

  const revoked = await db
    .update(mcpApiKeys)
    .set({ revokedAt: new Date(), revokedBy: input.actorIdentityId })
    .where(scope)
    .returning({ id: mcpApiKeys.id, identityId: mcpApiKeys.identityId, label: mcpApiKeys.label });

  const row = revoked[0];
  if (!row) return false;

  await writeAudit(db, {
    actorIdentityId: input.actorIdentityId,
    action: "mcp_key.revoked",
    entityType: "mcp_key",
    entityId: row.id,
    before: { identityId: row.identityId, label: row.label },
  });
  return true;
}

/** A `cfs_` key resolved to the person the suite gateway acts as. */
export interface SuiteCaller extends KeyLimits {
  keyId: string;
  identityId: string;
  email: string;
  name: string | null;
  orgId: string;
  kind: "person" | "agent";
}

/**
 * Resolve a presented `cfs_` key, or `null`. Fail-closed: unknown, revoked, wrong resource, suspended
 * identity, suspended org. What the caller may reach is NOT decided here — the
 * gateway reads live grants and links per request, and each product decides
 * the rest from the per-call token it is handed.
 */
export async function authenticateSuiteKey(db: DbOrTx, token: string): Promise<SuiteCaller | null> {
  if (!token.startsWith(MCP_KEY_PREFIX.suite)) return null;

  const rows = await db
    .select({
      keyId: mcpApiKeys.id,
      revokedAt: mcpApiKeys.revokedAt,
      expiresAt: mcpApiKeys.expiresAt,
      identityId: identities.id,
      email: identities.email,
      name: identities.name,
      kind: identities.kind,
      status: identities.status,
      orgId: identities.orgId,
      orgStatus: orgs.status,
      ...LIMIT_COLUMNS,
    })
    .from(mcpApiKeys)
    .innerJoin(identities, eq(mcpApiKeys.identityId, identities.id))
    .innerJoin(orgs, eq(identities.orgId, orgs.id))
    .where(
      and(eq(mcpApiKeys.tokenHash, hashToken(token, "mcp")), eq(mcpApiKeys.resource, "suite")),
    )
    .limit(1);

  const row = rows[0];
  if (!row || row.revokedAt || keyExpired(row.expiresAt)) return null;
  if (row.status !== "active" || row.orgStatus !== "active") return null;

  await db
    .update(mcpApiKeys)
    .set({ lastUsedAt: sql`now()` })
    .where(eq(mcpApiKeys.id, row.keyId))
    .catch(() => {});

  return {
    keyId: row.keyId,
    identityId: row.identityId,
    email: row.email,
    name: row.name,
    orgId: row.orgId,
    kind: row.kind,
    ...limitsOf(row),
  };
}

/** The key's own limits, and the mark only where it can be: never on a person's key, whatever its row says. */
const limitsOf = (row: KeyLimits & { kind: "person" | "agent" }): KeyLimits => ({
  onlyApps: row.onlyApps,
  readOnly: row.readOnly,
  sendsAlone: row.kind === "agent" && row.sendsAlone,
});

/** Why a scheduled run may not act as its creator, from {@link suiteCallerByKeyId}. */
type SuiteKeyRefusal = "key_revoked" | "identity_suspended" | "org_suspended";

/**
 * The caller a scheduled gateway run acts as, read live by key id: the same
 * fail-closed checks as {@link authenticateSuiteKey} (a `suite` key, not
 * revoked, identity and org active), minus the raw key, which is never stored.
 * The key must also still belong to `identityId`; a mismatch is refused as
 * revoked, since no key ever changes hands. Does not touch `last_used_at`: a
 * scheduled run is not the person using that client.
 *
 * **Expiry is deliberately not checked.** A job runs as the person with the
 * access they hold when it runs (the tool's own promise), and the key is only
 * the record of which connection scheduled it. A key's expiry bounds what that
 * credential may do on the wire (an agent's five-minute token would otherwise
 * end its own job within minutes); revoking the key is the deliberate act that
 * stops its jobs, and it still does.
 */
export async function suiteCallerByKeyId(
  db: DbOrTx,
  keyId: string,
  identityId: string,
): Promise<{ ok: true; caller: SuiteCaller } | { ok: false; code: SuiteKeyRefusal }> {
  const rows = await db
    .select({
      keyId: mcpApiKeys.id,
      revokedAt: mcpApiKeys.revokedAt,
      expiresAt: mcpApiKeys.expiresAt,
      identityId: identities.id,
      email: identities.email,
      name: identities.name,
      kind: identities.kind,
      status: identities.status,
      orgId: identities.orgId,
      orgStatus: orgs.status,
      ...LIMIT_COLUMNS,
    })
    .from(mcpApiKeys)
    .innerJoin(identities, eq(mcpApiKeys.identityId, identities.id))
    .innerJoin(orgs, eq(identities.orgId, orgs.id))
    .where(and(eq(mcpApiKeys.id, keyId), eq(mcpApiKeys.resource, "suite")))
    .limit(1);
  const row = rows[0];
  if (!row || row.revokedAt || row.identityId !== identityId) return { ok: false, code: "key_revoked" };
  if (row.status !== "active") return { ok: false, code: "identity_suspended" };
  if (row.orgStatus !== "active") return { ok: false, code: "org_suspended" };
  return {
    ok: true,
    caller: { keyId: row.keyId, identityId: row.identityId, email: row.email, name: row.name, orgId: row.orgId, kind: row.kind, ...limitsOf(row) },
  };
}
