/**
 * Reading a Google Workspace directory through the Admin SDK Directory API.
 *
 * The access token is the consumer's to obtain, because there are two honest
 * ways and they suit different installs: a Workspace admin's own OAuth refresh
 * token with {@link GOOGLE_DIRECTORY_SCOPES}, or domain-wide delegation, where
 * a service account impersonates an admin ({@link googleServiceAccountToken}).
 * Either way the reader only ever sees `accessToken()`.
 */

import { createSign } from "node:crypto";
import { domainOf, normalizeEmail } from "../tenancy/domains.ts";
import { getJson, postTokenForm } from "./read.ts";
import { GOOGLE_FEATURES } from "../integrations/scopes.ts";
import type { DirectoryGroup, DirectorySnapshot, DirectoryUser } from "./types.ts";

const DIRECTORY_API = "https://admin.googleapis.com/admin/directory/v1";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";

/** What {@link readGoogleDirectory} needs: users, groups, and the verified domains. */
export const GOOGLE_DIRECTORY_SCOPES = GOOGLE_FEATURES.workspaceDirectory.scopes;

/** The fields of a service-account JSON key this module reads. */
export interface GoogleServiceAccountKey {
  client_email: string;
  /** PEM, as Google writes it into the key file. */
  private_key: string;
}

/**
 * Mint an access token for `subject` (the Workspace user to impersonate —
 * normally an admin) with the JWT bearer grant. The service account's client
 * id must be allowed these scopes in the Workspace admin console's
 * domain-wide delegation page, or Google answers `unauthorized_client`.
 *
 * The audience and token endpoint are Google's, fixed here: a key file's own
 * `token_uri` is not read, so an edited key cannot send the signed assertion
 * elsewhere.
 */
export function googleServiceAccountToken(input: {
  key: GoogleServiceAccountKey;
  subject: string;
  scopes: readonly string[];
  fetchImpl?: typeof fetch;
  now?: Date;
}): Promise<string> {
  const iat = Math.floor((input.now ?? new Date()).getTime() / 1000);
  const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const unsigned = `${b64({ alg: "RS256", typ: "JWT" })}.${b64({
    iss: input.key.client_email,
    sub: input.subject,
    scope: input.scopes.join(" "),
    aud: TOKEN_ENDPOINT,
    iat,
    exp: iat + 3600,
  })}`;
  const signature = createSign("RSA-SHA256").update(unsigned).sign(input.key.private_key, "base64url");
  return postTokenForm(
    input.fetchImpl ?? fetch,
    TOKEN_ENDPOINT,
    { grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${unsigned}.${signature}` },
    "google service account token",
  );
}

export interface GoogleDirectoryReader {
  /** Called once per read; the result is used for every request of that read. */
  accessToken: () => Promise<string>;
  fetchImpl?: typeof fetch;
}

type Json = Record<string, unknown>;

/** Every item under `key` across a paginated Directory API list (`pageToken`). */
async function googleAll(
  fetchImpl: typeof fetch,
  token: string,
  path: string,
  params: Record<string, string>,
  key: string,
  what: string,
): Promise<Json[]> {
  const items: Json[] = [];
  let pageToken = "";
  do {
    const query = new URLSearchParams(pageToken ? { ...params, pageToken } : params);
    const page = (await getJson(fetchImpl, `${DIRECTORY_API}${path}?${query}`, token, what)) as Json | null;
    const list = page?.[key];
    if (Array.isArray(list)) {
      for (const item of list) if (item && typeof item === "object") items.push(item as Json);
    }
    pageToken = typeof page?.nextPageToken === "string" ? page.nextPageToken : "";
  } while (pageToken);
  return items;
}

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/**
 * Read the Workspace customer's users, groups and verified domains.
 *
 * Group membership is expanded here: a member of type `GROUP` contributes its
 * own members, however deep, and a cycle (A contains B contains A) ends rather
 * than loops. A `CUSTOMER` member means everyone in the account.
 */
export async function readGoogleDirectory(reader: GoogleDirectoryReader): Promise<DirectorySnapshot> {
  const fetchImpl = reader.fetchImpl ?? fetch;
  const token = await reader.accessToken();
  const customer = { customer: "my_customer" };

  const rawUsers = await googleAll(
    fetchImpl,
    token,
    "/users",
    { ...customer, maxResults: "500", projection: "basic" },
    "users",
    "google users",
  );
  const users: DirectoryUser[] = [];
  for (const u of rawUsers) {
    const email = normalizeEmail(str(u.primaryEmail));
    if (!str(u.id) || !domainOf(email)) continue;
    const name = str((u.name as { fullName?: unknown } | undefined)?.fullName);
    users.push({ subject: str(u.id), email, name, active: u.suspended !== true && u.archived !== true });
  }
  const tenantId = str(rawUsers[0]?.customerId);
  if (!tenantId) throw new Error("google users: no customerId in the directory listing");
  const known = new Set(users.map((u) => u.subject));

  // Direct members of every group reachable from the listed ones, each fetched once.
  const rawGroups = await googleAll(fetchImpl, token, "/groups", { ...customer, maxResults: "200" }, "groups", "google groups");
  const direct = new Map<string, { users: string[]; groups: string[]; everyone: boolean }>();
  const queue = rawGroups.map((g) => str(g.id)).filter(Boolean);
  while (queue.length) {
    const id = queue.shift()!;
    if (direct.has(id)) continue;
    const members = await googleAll(
      fetchImpl,
      token,
      `/groups/${encodeURIComponent(id)}/members`,
      { maxResults: "200" },
      "members",
      "google group members",
    );
    const entry = { users: [] as string[], groups: [] as string[], everyone: false };
    for (const m of members) {
      if (m.type === "USER") entry.users.push(str(m.id));
      else if (m.type === "GROUP") entry.groups.push(str(m.id));
      else if (m.type === "CUSTOMER") entry.everyone = true;
    }
    direct.set(id, entry);
    queue.push(...entry.groups);
  }

  const groups: DirectoryGroup[] = [];
  for (const g of rawGroups) {
    const id = str(g.id);
    if (!id) continue;
    const members = new Set<string>();
    const seen = new Set<string>([id]);
    const stack = [id];
    while (stack.length) {
      const entry = direct.get(stack.pop()!);
      if (!entry) continue;
      if (entry.everyone) for (const s of known) members.add(s);
      for (const s of entry.users) if (known.has(s)) members.add(s);
      for (const child of entry.groups) {
        if (!seen.has(child)) {
          seen.add(child);
          stack.push(child);
        }
      }
    }
    groups.push({ id, name: str(g.name), memberSubjects: [...members] });
  }

  const domains = await getJson(fetchImpl, `${DIRECTORY_API}/customer/my_customer/domains`, token, "google domains");
  const list = (domains as { domains?: unknown } | null)?.domains;
  const verifiedDomains = Array.isArray(list)
    ? [
        ...new Set(
          list
            .filter((d) => (d as Json | null)?.verified === true)
            .map((d) => str((d as Json).domainName).toLowerCase())
            .filter(Boolean),
        ),
      ]
    : [];

  return { provider: "google", tenantId, verifiedDomains, users, groups };
}
