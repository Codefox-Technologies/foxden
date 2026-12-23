import "server-only";
import { newPersonId } from "./ids";
import type { TransactionSql } from "postgres";
import { orgIdForDomain, ProvisionRefused } from "@codefox/shared/tenancy";
import { defaultDomain, domainOf, envList as list } from "./email-domains";
import { getDb, type Sql } from "./db";
import { claimInviteForEmail, claimLiveInviteAnyOrg } from "./members";
import { signInConfigured } from "./deployment";
import { personalWorkspaceDomain } from "./playground";

/**
 * One organization per verified email domain, or the one `EXPLICIT_ORG_DOMAINS` maps it to. Never imports the
 * Auth.js config, which would be a cycle. Without DATABASE_URL users and orgs are derived from the address.
 */

export interface AppUser {
  id: string;
  email: string;
  name?: string | null;
  image?: string | null;
  orgId: string;
  role: "admin" | "member";
}

// In a file with no store, so `members.ts` can use the rules too.
export { defaultDomain, domainOf, isDomainAllowed } from "./email-domains";

export function isAdminEmail(email: string): boolean {
  return list(process.env.ADMIN_EMAILS).includes(email.toLowerCase());
}

/** codefox.ai gives org_codefox_ai: the suite's rule, so every product agrees. */
export { orgIdForDomain };

/**
 * `acme.com=org_acme,beta.io=org_acme`. The syntax of the shared `parseExplicitOrgs`, which reads the same
 * variable. Entries without `=`, or with an empty side, are ignored.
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

/** Every place that turns a domain into an org must go through here, or a mapped domain could land in two orgs. */
export function orgIdForEmailDomain(domain: string): string {
  const d = domain.toLowerCase();
  return explicitOrgs()[d] ?? orgIdForDomain(d);
}

/** For data from before sign-in. */
export function defaultOrgId(): string {
  return orgIdForEmailDomain(defaultDomain());
}

/** Must agree with `auth.config.ts`: `getSessionCtx` makes everyone the system admin whenever this is false. */
export function authConfigured(): boolean {
  // SSO or the password door: people sign in as themselves.
  return signInConfigured() && Boolean(process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET);
}

function titleCaseDomain(domain: string): string {
  const base = domain.split(".")[0] || domain;
  return base.charAt(0).toUpperCase() + base.slice(1);
}

export const ORG_NAME_MAX = 60;

/**
 * Null without a database or row. Read this, not the viewer's email: with `EXPLICIT_ORG_DOMAINS` a person's
 * own domain can name the wrong company.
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
 * Does nothing without a database. `domain` and `name` record whichever of an org's domains came first.
 * `organizations.domain` is unique, so two orgs can never claim one domain.
 */
export async function ensureOrg(domain: string): Promise<string> {
  const db = getDb();
  if (!db) return orgIdForEmailDomain(domain);
  return ensureOrgIn(db, domain);
}

/**
 * `foo-bar.com` and `foo.bar.com` both derive `org_foo_bar_com`, and ids in use cannot change, so the second
 * domain is refused rather than put in the first one's tenant.
 */
export class OrgDomainMismatch extends ProvisionRefused {
  constructor(orgId: string, domain: string) {
    super(`organization ${orgId} is bound to a different domain than ${domain}`);
    this.name = "OrgDomainMismatch";
  }
}

/**
 * Only a derived id can collide: an org the operator named is theirs to assign. A derived one must be bound to
 * this domain, by its stored domain or by a member already signing in from it.
 */
async function domainBoundToOrg(db: Sql | TransactionSql, orgId: string, domain: string): Promise<boolean> {
  const d = domain.toLowerCase();
  if (explicitOrgs()[d] || orgId !== orgIdForDomain(d)) return true;
  const [org] = await db<{ domain: string }[]>`select domain from organizations where id = ${orgId}`;
  if (!org || org.domain.toLowerCase() === d) return true;
  const [member] = await db<{ one: number }[]>`
    select 1 as one from users where org_id = ${orgId} and split_part(lower(email), '@', 2) = ${d} limit 1`;
  return Boolean(member);
}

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

/** Derived when there is no database. */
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
 * An org and role decided by the shared store. Written exactly as given, on conflict too, never derived from
 * the domain.
 */
interface UpsertAuthority {
  /** A concurrent first sign-in must never move an existing account. */
  preserveExistingMembership?: boolean;
  /** Absent: this table makes one. */
  userId?: string;
  orgId: string;
  /** Defaults to the email's own domain. */
  orgDomain?: string;
  orgName?: string;
  role: AppUser["role"];
}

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
    // An explicit invitation beats ADMIN_EMAILS, which beats the default, member. The invitation is claimed in one
    // statement, so two first sign-ins cannot both take it.
    const invitedRole = await claimInviteForEmail(orgId, email);
    const role: AppUser["role"] = invitedRole ?? (isAdminEmail(email) ? "admin" : "member");
    if (!db) {
      return { id: "usr_" + orgId, email, name: profile.name, image: profile.image, orgId, role };
    }
    const id = newPersonId("usr");
    const nowIso = new Date().toISOString();
    const [u] = await db<UserRow[]>`
      insert into users (id, email, name, image, org_id, role, last_login)
      values (${id}, ${email}, ${profile.name ?? null}, ${profile.image ?? null}, ${orgId}, ${role}, ${nowIso})
      on conflict (email) do update
        set name = excluded.name, image = excluded.image, last_login = excluded.last_login
      returning id, email, name, image, org_id, role`;
    return rowToUser(u);
  }

  // The org and role are already decided: written exactly, over a returning user's too.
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
    // Creating the org is safe only when no other org owns this domain. Otherwise refuse, rather than file the
    // user under whoever does.
    const [byDomain] = await db<{ id: string }[]>`
      select id from organizations where domain = ${orgDomain}`;
    if (byDomain) {
      throw new Error(
        `organization ${authority.orgId} does not exist and cannot be created: domain ${orgDomain} already belongs to organization ${byDomain.id}`
      );
    }
    await db`insert into organizations (id, domain, name) values (${authority.orgId}, ${orgDomain}, ${orgName})`;
  }

  const id = authority.userId ?? newPersonId("usr");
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
 * The person's own workspace, with them as its admin. Its domain is synthetic, never the email's, because two
 * gmail.com people must neither collide nor share an org. A returning person keeps their account and
 * workspace; `orgId` only names a new one. Refuses without a database, where orgs come from the email's
 * domain.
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
 * Null when this box does not know the address, and nothing is written. In one transaction, in this order: an
 * existing account passes as it is (deactivation is the caller's next check); a live invitation from any org
 * is claimed and the account made there with its role; `ADMIN_EMAILS` makes an admin in the address's own
 * domain org. The lock per address keeps an invitation revoked meanwhile from falling through to the last
 * step.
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
    // Arctic's own lock space, apart from member mutations (7301990 in lib/members.ts).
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
        // Admin files an invitation under the invitee's own domain's org, which may not exist yet. Any other missing
        // org is a broken row: refuse rather than guess.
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

    const id = newPersonId("usr");
    const [u] = await tx<UserRow[]>`
      insert into users (id, email, name, image, org_id, role, last_login)
      values (${id}, ${email}, ${profile.name ?? null}, ${profile.image ?? null}, ${orgId}, ${role}, ${nowIso})
      returning id, email, name, image, org_id, role`;
    return rowToUser(u);
  });
}
