/**
 * Reads an Entra ID directory as the app itself, after a tenant admin consented: send them to {@link
 * entraAdminConsentUrl}, read the redirect with {@link parseEntraAdminConsentCallback} and compare its `state`
 * (`statesMatch`), then {@link readEntraDirectory}.
 * The permissions are the app registration's: `/.default` means "whatever it declares". The constants below are
 * what to declare and what the setup screen tells an admin they approve.
 */

import { domainOf, normalizeEmail } from "../tenancy/domains.ts";
import { getJson, postTokenForm } from "./read.ts";
import type { DirectoryGroup, DirectorySnapshot, DirectoryUser } from "./types.ts";

const AUTHORITY = "https://login.microsoftonline.com";
const GRAPH = "https://graph.microsoft.com";
const GRAPH_DEFAULT_SCOPE = `${GRAPH}/.default`;

/** A tenant id goes into a URL path below: anything but a GUID is refused rather than escaped. */
const TENANT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isEntraTenantId(value: string): boolean {
  return TENANT_ID.test(value);
}

function requireTenantId(tenantId: string): string {
  if (!isEntraTenantId(tenantId)) throw new Error("Entra tenant id must be a GUID");
  return tenantId.toLowerCase();
}

export interface EntraAdminConsentRequest {
  clientId: string;
  /** Must match a redirect URI on the app registration, byte for byte. */
  redirectUri: string;
  state: string;
  /** A known tenant id, or omitted to let any work/school tenant's admin consent. */
  tenantId?: string;
}

export function entraAdminConsentUrl(req: EntraAdminConsentRequest): string {
  const segment = req.tenantId ? requireTenantId(req.tenantId) : "organizations";
  const params = new URLSearchParams({
    client_id: req.clientId,
    redirect_uri: req.redirectUri,
    state: req.state,
    scope: GRAPH_DEFAULT_SCOPE,
  });
  return `${AUTHORITY}/${segment}/v2.0/adminconsent?${params}`;
}

export type EntraAdminConsentResult =
  | { ok: true; tenantId: string; state: string }
  | { ok: false; error: string; state: string | null };

/**
 * The caller must still compare `state`. `error` is Microsoft's code or `invalid_callback`, never
 * `error_description`, which is free text.
 */
export function parseEntraAdminConsentCallback(params: URLSearchParams): EntraAdminConsentResult {
  const state = params.get("state");
  const error = params.get("error");
  if (error) return { ok: false, error: /^[a-z_]{1,64}$/.test(error) ? error : "invalid_callback", state };
  const tenant = params.get("tenant") ?? "";
  if (params.get("admin_consent")?.toLowerCase() !== "true" || !isEntraTenantId(tenant) || !state) {
    return { ok: false, error: "invalid_callback", state };
  }
  return { ok: true, tenantId: tenant.toLowerCase(), state };
}

export interface EntraAppCredentials {
  tenantId: string;
  clientId: string;
  clientSecret: string;
  fetchImpl?: typeof fetch;
}

/** An app-only Graph token for one tenant (client-credentials grant). */
export function entraAppToken(creds: EntraAppCredentials): Promise<string> {
  const tenant = requireTenantId(creds.tenantId);
  return postTokenForm(
    creds.fetchImpl ?? fetch,
    `${AUTHORITY}/${tenant}/oauth2/v2.0/token`,
    {
      grant_type: "client_credentials",
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      scope: GRAPH_DEFAULT_SCOPE,
    },
    "entra token",
  );
}

interface GraphPage {
  value?: unknown[];
  "@odata.nextLink"?: unknown;
}

/** Follows `@odata.nextLink`. A next link that leaves Graph is refused: the bearer token goes wherever it points. */
async function graphAll(
  fetchImpl: typeof fetch,
  token: string,
  path: string,
  what: string,
): Promise<Record<string, unknown>[]> {
  const items: Record<string, unknown>[] = [];
  let url: string | null = `${GRAPH}${path}`;
  while (url) {
    const page = (await getJson(fetchImpl, url, token, what)) as GraphPage | null;
    for (const item of page?.value ?? []) {
      if (item && typeof item === "object") items.push(item as Record<string, unknown>);
    }
    const next = page?.["@odata.nextLink"];
    if (typeof next === "string" && !next.startsWith(`${GRAPH}/`)) {
      throw new Error(`${what}: next link leaves ${GRAPH}`);
    }
    url = typeof next === "string" ? next : null;
  }
  return items;
}

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/**
 * Guests are left out: a B2B guest belongs to another directory, and this one cannot vouch for their address. A
 * user with no `mail` is identified by `userPrincipalName`.
 */
export async function readEntraDirectory(creds: EntraAppCredentials): Promise<DirectorySnapshot> {
  const fetchImpl = creds.fetchImpl ?? fetch;
  const tenantId = requireTenantId(creds.tenantId);
  const token = await entraAppToken(creds);

  const rawUsers = await graphAll(
    fetchImpl,
    token,
    "/v1.0/users?$select=id,displayName,mail,userPrincipalName,accountEnabled,userType&$top=999",
    "graph users",
  );
  const users: DirectoryUser[] = [];
  for (const u of rawUsers) {
    const email = normalizeEmail(str(u.mail) || str(u.userPrincipalName));
    if (u.userType !== "Member" || !str(u.id) || !domainOf(email)) continue;
    users.push({ subject: str(u.id), email, name: str(u.displayName), active: u.accountEnabled === true });
  }
  const known = new Set(users.map((u) => u.subject));

  const rawGroups = await graphAll(fetchImpl, token, "/v1.0/groups?$select=id,displayName&$top=999", "graph groups");
  const groups: DirectoryGroup[] = [];
  for (const g of rawGroups) {
    const id = str(g.id);
    if (!id) continue;
    const members = await graphAll(
      fetchImpl,
      token,
      `/v1.0/groups/${encodeURIComponent(id)}/transitiveMembers/microsoft.graph.user?$select=id&$top=999`,
      "graph group members",
    );
    const memberSubjects = [...new Set(members.map((m) => str(m.id)).filter((s) => known.has(s)))];
    groups.push({ id, name: str(g.displayName), memberSubjects });
  }

  const orgs = await graphAll(fetchImpl, token, "/v1.0/organization?$select=verifiedDomains", "graph organization");
  const verifiedDomains = [
    ...new Set(
      orgs.flatMap((o) =>
        Array.isArray(o.verifiedDomains)
          ? o.verifiedDomains.map((d) => str((d as { name?: unknown } | null)?.name).toLowerCase()).filter(Boolean)
          : [],
      ),
    ),
  ];

  return { provider: "entra", tenantId, verifiedDomains, users, groups };
}
