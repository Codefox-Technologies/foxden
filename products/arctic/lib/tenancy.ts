import "server-only";
import type { TransactionSql } from "postgres";
import { ProvisionRefused } from "@codefox/shared/tenancy";
import { defaultDomain, domainOf, envList as list } from "./email-domains";
import { getDb, type Sql } from "./db";
import { claimInviteForEmail, claimLiveInviteAnyOrg } from "./members";
import { signInConfigured } from "./deployment";
import { personalWorkspaceDomain } from "./playground";

/**
 * Multi-tenancy primitives. One organization per verified email domain — or,
 * for a domain listed in `EXPLICIT_ORG_DOMAINS`, the org it is mapped to, so a
 * firm whose people sign in from several domains is still one tenant. Users
 * belong to exactly one org. These helpers are pure or DB-backed but never
 * depend on the Auth.js config (so `auth.ts` can import them without a cycle).
 *
 * Works with or without a database: when DATABASE_URL is unset, org/user rows
 * aren't persisted — the values are derived from the email/domain on the fly,
 * which is enough since the JWT carries them after sign-in.
 */

export interface AppUser {
  id: string;
  email: string;
  name?: string | null;
  image?: string | null;
  orgId: string;
  role: "admin" | "member";
}

// The address rules (the allowlist, and who an invitation may name) live in
// `email-domains.ts`, which imports no store, so `members.ts` can apply them too.
export { allowedDomains, defaultDomain, domainOf, isDomainAllowed } from "./email-domains";

export function isAdminEmail(email: string): boolean {
  return list(process.env.ADMIN_EMAILS).includes(email.toLowerCase());
}

/** Deterministic, stable org id from a domain: codefox.ai → org_codefox_ai. */
export function orgIdForDomain(domain: string): string {
  return "org_" + domain.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
}

/**
 * `EXPLICIT_ORG_DOMAINS` — `acme.com=org_acme,beta.io=org_acme` — parsed to a
 * domain → org id map. The same syntax and semantics as the shared tenancy
 * policy (`@codefox/shared/tenancy`, `parseExplicitOrgs`): this is the one
 * env var, read by both sign-in implementations, that lets several domains
 * share one org. Entries without an `=`, or with an empty side, are ignored.
 */
export function explicitOrgs(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const entry of list(process.env.EXPLICIT_ORG_DOMAINS)) {
    const eq = entry.indexOf("=");
    if (eq <= 0) continue;
    const domain = entry.slice(0, eq).trim();
    const orgId = entry.slice(eq + 1).trim();
    if (domain && orgId) out[domain] = orgId;
  }
  return out;
}

/**
 * The org a domain belongs to: its explicit mapping when it has one, otherwise
 * the derived id. Every place this module turns a domain into an org goes
 * through here — `ensureOrg`, the no-DB user derivation, `defaultOrgId` — so a
 * mapped domain cannot land in a derived org from one path and the mapped org
 * from another.
 */
export function orgIdForEmailDomain(domain: string): string {
  const d = domain.toLowerCase();
  return explicitOrgs()[d] ?? orgIdForDomain(d);
}

/** The org id that pre-auth meetings are backfilled to and the fallback uses. */
export function defaultOrgId(): string {
  return orgIdForEmailDomain(defaultDomain());
}

/**
 * True once SSO is wired up — Google or OIDC, either one — with a session
 * secret to sign with; otherwise the app stays in single-tenant mode.
 *
 * Keyed on `ssoConfigured()` rather than `AUTH_GOOGLE_ID` alone, because the
 * two must agree: `auth.config.ts` demands a session the moment EITHER provider
 * is set, and `getSessionCtx` synthesizes the system admin whenever this is
 * false. An OIDC-only install used to fall between them — every signed-in
 * person was the system admin of the default org.
 */
export function authConfigured(): boolean {
  // `signInConfigured`: SSO, or the built-in password door — either one means
  // people sign in as themselves, so nobody is the synthesized system admin.
  return signInConfigured() && Boolean(process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET);
}

function titleCaseDomain(domain: string): string {
  const base = domain.split(".")[0] || domain;
  return base.charAt(0).toUpperCase() + base.slice(1);
}

/** Longest organization name we'll accept — it reads inline in sentences. */
export const ORG_NAME_MAX = 60;

/**
 * The org's stored name and domain, or null without a DB / row.
 *
 * Read this rather than deriving from the viewer's email: with
 * `EXPLICIT_ORG_DOMAINS` a person can sign in from a domain that is not the
 * org's (a consultant's codefox.ai mapped into a client's org), and the email
 * then names the wrong company.
 */
export async function getOrgRecord(orgId: string): Promise<{ name: string | null; domain: string } | null> {
  const db = getDb();
  if (!db) return null;
  const [row] = await db<{ name: string | null; domain: string }[]>`
    select name, domain from organizations where id = ${orgId}`;
  return row ?? null;
}

export async function setOrgName(orgId: string, name: string): Promise<void> {
  const db = getDb();
  if (!db) return;
  await db`update organizations set name = ${name} where id = ${orgId}`;
}

/**
 * Ensure the org row exists (no-op without a DB).
 *
 * For an explicitly mapped domain the row is the mapped org's, created on
 * first contact; the `domain` / `name` columns record whichever of its domains
 * got there first, and later domains on the same org are absorbed by the
 * `on conflict (id)` clause. `organizations.domain` stays unique, so two
 * different orgs can still never claim one domain.
 */
export async function ensureOrg(domain: string): Promise<string> {
  const db = getDb();
  if (!db) return orgIdForEmailDomain(domain);
  return ensureOrgIn(db, domain);
}

/**
 * A sign-in whose derived org id already belongs to a different domain. The
 * derived id folds every non-alphanumeric run to `_`, so `foo-bar.com` and
 * `foo.bar.com` both derive `org_foo_bar_com`; the ids cannot change (they are
 * in production), so the second domain is refused instead of being filed into
 * the first one's tenant.
 */
export class OrgDomainMismatch extends ProvisionRefused {
  constructor(orgId: string, domain: string) {
    super(`organization ${orgId} is bound to a different domain than ${domain}`);
    this.name = "OrgDomainMismatch";
  }
}

/**
 * True when `domain` may be admitted into `orgId`. Only a derived id can
 * collide: an org the operator named (`EXPLICIT_ORG_DOMAINS`, an Admin or
 * playground org id) is theirs to assign, so it is not judged here. For a
 * derived id the org must be bound to this very domain: its stored domain, or
 * failing that a member already signing in from it (an org whose row records
 * another of its domains first).
 */
export async function domainBoundToOrg(db: Sql | TransactionSql, orgId: string, domain: string): Promise<boolean> {
  const d = domain.toLowerCase();
  if (explicitOrgs()[d] || orgId !== orgIdForDomain(d)) return true;
  const [org] = await db<{ domain: string }[]>`select domain from organizations where id = ${orgId}`;
  if (!org || org.domain.toLowerCase() === d) return true;
  const [member] = await db<{ one: number }[]>`
    select 1 as one from users where org_id = ${orgId} and split_part(lower(email), '@', 2) = ${d} limit 1`;
  return Boolean(member);
}

/** `ensureOrg` on a given connection or transaction. */
async function ensureOrgIn(db: Sql | TransactionSql, domain: string): Promise<string> {
  const id = orgIdForEmailDomain(domain);
  await db`
    insert into organizations (id, domain, name) values (${id}, ${domain}, ${titleCaseDomain(domain)})
    on conflict (id) do nothing`;
  if (!(await domainBoundToOrg(db, id, domain))) throw new OrgDomainMismatch(id, domain);
  return id;
}

interface UserRow {
  id: string;
  email: string;
  name: string | null;
  image: string | null;
  org_id: string;
  role: string;
}

/** Look up a user by email, returning a derived user if there's no DB. */
export async function getUserByEmail(email: string): Promise<AppUser | null> {
  const e = email.toLowerCase();
  const db = getDb();
  if (!db) {
    const orgId = orgIdForEmailDomain(domainOf(e));
    return {
      id: "usr_" + orgId,
      email: e,
      orgId,
      role: isAdminEmail(e) ? "admin" : "member",
    };
  }
  const [u] = await db<UserRow[]>`
    select id, email, name, image, org_id, role from users where email = ${e} limit 1`;
  if (!u) return null;
  return { id: u.id, email: u.email, name: u.name, image: u.image, orgId: u.org_id, role: u.role as AppUser["role"] };
}

function rowToUser(u: UserRow): AppUser {
  return { id: u.id, email: u.email, name: u.name, image: u.image, orgId: u.org_id, role: u.role as AppUser["role"] };
}

/**
 * An org/role decided by a caller outside this module — currently the shared
 * `TenancyStore` port (lib/tenancy-store.ts, under RECALL_AUTH_IMPL=shared).
 * When present it is authoritative: written verbatim, including on conflict,
 * rather than re-derived from the email's domain. See amendments G8.
 */
interface UpsertAuthority {
  /** A concurrent first sign-in must never move an existing account. */
  preserveExistingMembership?: boolean;
  /** The identity's id, when it was already resolved elsewhere (e.g. by SSO
   *  subject). Absent means "let this table mint one", same as the plain path. */
  userId?: string;
  orgId: string;
  /** Defaults to the email's own domain — right for every sign-in today,
   *  since Arctic has no cross-domain invite yet. */
  orgDomain?: string;
  orgName?: string;
  role: AppUser["role"];
}

/** Upsert org + user on sign-in. Returns the persisted (or derived) user. */
export async function upsertOrgAndUser(
  profile: {
    email: string;
    name?: string | null;
    image?: string | null;
  },
  authority?: UpsertAuthority
): Promise<AppUser> {
  const email = profile.email.toLowerCase();
  const domain = domainOf(email);
  const db = getDb();

  if (!authority) {
    const orgId = await ensureOrg(domain);
    // Precedence: an explicit invitation beats the ADMIN_EMAILS environment
    // list, which beats the default. The invitation is the deliberate act by a
    // person who is already an admin, made in the product; ADMIN_EMAILS is
    // bootstrap configuration that predates there being any way to say this in
    // the UI. When neither speaks, a new account is a member.
    //
    // `claimInviteForEmail` marks the invitation used in the same transaction
    // as the read, so two concurrent first sign-ins cannot both claim one.
    const invitedRole = await claimInviteForEmail(orgId, email);
    const role: AppUser["role"] = invitedRole ?? (isAdminEmail(email) ? "admin" : "member");
    if (!db) {
      return { id: "usr_" + orgId, email, name: profile.name, image: profile.image, orgId, role };
    }
    const id = "usr_" + crypto.randomUUID().replace(/-/g, "").slice(0, 16);
    const nowIso = new Date().toISOString();
    const [u] = await db<UserRow[]>`
      insert into users (id, email, name, image, org_id, role, last_login)
      values (${id}, ${email}, ${profile.name ?? null}, ${profile.image ?? null}, ${orgId}, ${role}, ${nowIso})
      on conflict (email) do update
        set name = excluded.name, image = excluded.image, last_login = excluded.last_login
      returning id, email, name, image, org_id, role`;
    return rowToUser(u);
  }

  // Authority path: the org id and role were already decided (by policy, not
  // by this table), so write them exactly rather than deriving from the
  // domain — including overwriting a returning user's org/role on conflict.
  if (!db) {
    return {
      id: authority.userId ?? "usr_" + authority.orgId,
      email,
      name: profile.name,
      image: profile.image,
      orgId: authority.orgId,
      role: authority.role,
    };
  }

  const orgDomain = authority.orgDomain ?? domain;
  const orgName = authority.orgName ?? titleCaseDomain(orgDomain);
  const [existingOrg] = await db<{ id: string }[]>`
    select id from organizations where id = ${authority.orgId}`;
  if (existingOrg && !(await domainBoundToOrg(db, authority.orgId, domain))) {
    throw new OrgDomainMismatch(authority.orgId, domain);
  }
  if (!existingOrg) {
    // The org doesn't exist under this id yet — creating it is only safe when
    // no OTHER org already owns this domain (organizations.domain is unique).
    // An org id that neither exists nor can be created is a misconfiguration
    // to refuse loudly, not a signal to silently file the user under whoever
    // does own the domain.
    const [byDomain] = await db<{ id: string }[]>`
      select id from organizations where domain = ${orgDomain}`;
    if (byDomain) {
      throw new Error(
        `organization ${authority.orgId} does not exist and cannot be created: domain ${orgDomain} already belongs to organization ${byDomain.id}`
      );
    }
    await db`insert into organizations (id, domain, name) values (${authority.orgId}, ${orgDomain}, ${orgName})`;
  }

  const id = authority.userId ?? "usr_" + crypto.randomUUID().replace(/-/g, "").slice(0, 16);
  const nowIso = new Date().toISOString();
  const [u] = await db<UserRow[]>`
    insert into users (id, email, name, image, org_id, role, last_login)
    values (${id}, ${email}, ${profile.name ?? null}, ${profile.image ?? null}, ${authority.orgId}, ${authority.role}, ${nowIso})
    on conflict (email) do update
      set name = excluded.name, image = excluded.image, last_login = excluded.last_login,
          org_id = case when ${authority.preserveExistingMembership ?? false} then users.org_id else excluded.org_id end,
          role = case when ${authority.preserveExistingMembership ?? false} then users.role else excluded.role end
    returning id, email, name, image, org_id, role`;
  return rowToUser(u);
}

/**
 * A playground sign-in (lib/playground.ts): the person's own workspace, keyed
 * by the `orgId` Codefox Cloud's playground issuer minted for them, with them
 * as its admin.
 *
 * The workspace's `organizations.domain` is synthetic
 * (`personalWorkspaceDomain`), never the email's: the column is unique, and
 * two gmail.com people must neither collide on it nor share an org. A
 * returning person keeps the account and workspace they already have, found
 * by address as every sign-in here is; the assertion's id only names the
 * workspace a new account is created in. The insert keeps an existing row's
 * org and role (`preserveExistingMembership`), so two concurrent first
 * sign-ins cannot move anybody either.
 *
 * Postgres only: the in-memory store derives an org from the email's domain,
 * which is exactly the sharing this exists to prevent, so the playground
 * refuses to boot without DATABASE_URL and this refuses to run without it.
 */
export async function upsertPersonalWorkspaceUser(
  profile: { email: string; name?: string | null; image?: string | null },
  workspaceId: string,
): Promise<AppUser> {
  if (!getDb()) throw new Error("playground: personal workspaces need DATABASE_URL");
  const existing = await getUserByEmail(profile.email);
  if (existing) {
    return upsertOrgAndUser(profile, { orgId: existing.orgId, role: existing.role, preserveExistingMembership: true });
  }
  const who = profile.name?.trim() || profile.email.slice(0, profile.email.indexOf("@")) || "My";
  return upsertOrgAndUser(profile, {
    orgId: workspaceId,
    orgDomain: personalWorkspaceDomain(workspaceId),
    orgName: `${who}'s workspace`.slice(0, ORG_NAME_MAX),
    role: "admin",
    preserveExistingMembership: true,
  });
}

/**
 * Sign-in under invite-only admission (`ARCTIC_ADMISSION=members`): the
 * persisted user, or null when this box does not know the address.
 *
 * In order, and all in one transaction:
 *
 *  1. **An existing account** passes as it is: org, role and any invitation
 *     elsewhere untouched. Deactivation is the caller's next check
 *     (`admitIdentity`), so a switched-off person is refused, not re-created.
 *  2. **A live invitation**, filed under any org, is claimed and the account is
 *     created in *that* org with its role. This is the cross-domain case open
 *     admission cannot do: the invitee's own domain says nothing about which
 *     workspace asked for them.
 *  3. **`ADMIN_EMAILS`** creates an admin in the address's own domain org. On a
 *     Cloud instance that is the owner's first sign-in.
 *  4. Anyone else gets null, and nothing is written.
 *
 * Invitation beats `ADMIN_EMAILS`, the same precedence `upsertOrgAndUser`
 * keeps. The transaction and the per-address lock are what make the
 * invitation the decision: checking first and claiming later would let an
 * invitation revoked in between fall through to step 3's org as a member,
 * and two first sign-ins race to create the same row.
 */
export async function admitMember(profile: {
  email: string;
  name?: string | null;
  image?: string | null;
}): Promise<AppUser | null> {
  const email = profile.email.toLowerCase();
  const domain = domainOf(email);
  const db = getDb();
  if (!db) {
    if (!isAdminEmail(email)) return null;
    const orgId = orgIdForEmailDomain(domain);
    return { id: "usr_" + orgId, email, name: profile.name, image: profile.image, orgId, role: "admin" };
  }

  return db.begin(async (tx) => {
    // Arctic's own two-int lock space, a class apart from member mutations
    // (7301990 in lib/members.ts).
    await tx`select pg_advisory_xact_lock(7301991, hashtext(${email}))`;
    const nowIso = new Date().toISOString();

    const [existing] = await tx<UserRow[]>`
      update users set name = ${profile.name ?? null}, image = ${profile.image ?? null}, last_login = ${nowIso}
       where lower(email) = ${email}
      returning id, email, name, image, org_id, role`;
    if (existing) return rowToUser(existing);

    let orgId: string;
    let role: AppUser["role"];
    const invite = await claimLiveInviteAnyOrg(tx, email);
    if (invite) {
      const [org] = await tx<{ id: string }[]>`select id from organizations where id = ${invite.orgId}`;
      if (!org) {
        // Codefox Admin files an invitation under the invitee's own domain's
        // org, which may not exist yet. Anything else naming a missing org is
        // a broken row: refuse rather than guess where the person belongs.
        if (invite.orgId !== orgIdForEmailDomain(domain)) {
          console.warn(`[admission] invitation names missing organization ${invite.orgId}; refusing`);
          return null;
        }
        await ensureOrgIn(tx, domain);
      }
      orgId = invite.orgId;
      role = invite.role;
    } else if (isAdminEmail(email)) {
      orgId = await ensureOrgIn(tx, domain);
      role = "admin";
    } else {
      return null;
    }

    const id = "usr_" + crypto.randomUUID().replace(/-/g, "").slice(0, 16);
    const [u] = await tx<UserRow[]>`
      insert into users (id, email, name, image, org_id, role, last_login)
      values (${id}, ${email}, ${profile.name ?? null}, ${profile.image ?? null}, ${orgId}, ${role}, ${nowIso})
      returning id, email, name, image, org_id, role`;
    return rowToUser(u);
  });
}
