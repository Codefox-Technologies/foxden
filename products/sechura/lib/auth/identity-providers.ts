import { sql } from "drizzle-orm";
import { createSecretbox } from "@codefox/shared/crypto/secretbox.ts";
import { allowedEmailDomains } from "@codefox/shared/env";
import type { Actor } from "@/lib/access/actor";
import { requireUiApproval } from "@/lib/access/capabilities";
import { env } from "@/lib/config/env";
import { DomainError } from "@/lib/core/errors";
import type { Id } from "@/lib/core/types";
import { one, rows, type Tx } from "@/lib/db/tx";
import { newId } from "@/lib/ids";
import { recordSecurityEvent } from "@/lib/audit/security";
import { discoverOidc, entraEndpoints, entraIssuer, type OidcProvider, type ProviderKind } from "./oidc-provider";

/**
 * Google stays in env. Configuring a provider needs an admin in the ui with a recent sign-in, never a
 * machine channel. The client secret is boxed at rest.
 */
const box = createSecretbox({ secret: () => env().APP_SECRET, salt: "work.identity-provider.v1" });

const KEY = /^[a-z][a-z0-9_]{0,62}$/;
const TENANT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DOMAIN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

export interface ConfigureProviderInput {
  kind: ProviderKind;
  key: string;
  label: string;
  /** oidc only: the issuer URL (discovery runs once, here). */
  issuer?: string;
  /** entra only: the directory (tenant) id. */
  tenantId?: string;
  clientId: string;
  /** Required on create; blank on an update keeps the stored one. */
  clientSecret?: string;
  /** Domains this provider vouches for. Empty = only people already linked to it. */
  allowedDomains: string[];
  enabled?: boolean;
}

export type StoredProvider = OidcProvider & { id: Id; label: string; enabled: boolean };

export async function configureIdentityProvider(
  tx: Tx,
  actor: Actor,
  input: ConfigureProviderInput,
  deps: { discover?: typeof discoverOidc } = {},
): Promise<{ id: Id }> {
  requireUiApproval(actor);
  const bad = (field: string, message: string): never => {
    throw new DomainError("validation", message, { field });
  };
  if (!KEY.test(input.key)) bad("key", "The key must be lower-case letters, digits and underscores, starting with a letter.");
  const label = input.label.trim();
  if (!label || label.length > 60) bad("label", "Give the provider a short label (up to 60 characters).");
  const clientId = input.clientId.trim();
  if (!clientId) bad("clientId", "The client id is required.");
  const domains = allowedEmailDomains(input.allowedDomains.join(","));
  for (const d of domains) if (!DOMAIN.test(d)) bad("allowedDomains", `"${d}" isn't a domain.`);

  let issuer = "";
  let endpoints = { authorizationEndpoint: "", tokenEndpoint: "" };
  let tenantId: string | null = null;
  if (input.kind === "entra") {
    tenantId = (input.tenantId ?? "").trim().toLowerCase();
    // A GUID only: `common` / `organizations` would admit every other directory.
    if (!TENANT.test(tenantId)) bad("tenantId", "Enter the directory (tenant) id, a GUID.");
    issuer = entraIssuer(tenantId);
    endpoints = entraEndpoints(tenantId);
  } else if (input.kind === "oidc") {
    issuer = (input.issuer ?? "").trim();
    if (!/^https:\/\/[^\s/]+/.test(issuer)) bad("issuer", "The issuer must be an https URL.");
    endpoints = await (deps.discover ?? discoverOidc)(issuer);
  } else {
    bad("kind", "Unknown provider kind.");
  }

  const workspaceId = actor.principal.workspaceId;
  const existing = await one<{ box: string }>(tx, sql`
    SELECT client_secret_box AS box FROM identity_provider WHERE workspace_id = ${workspaceId} AND key = ${input.key} FOR UPDATE`);
  const secret = input.clientSecret ?? "";
  if (!secret && !existing) bad("clientSecret", "The client secret is required.");
  const secretBox = secret ? box.encryptSecret(secret) : existing!.box;

  const row = await one<{ id: Id }>(tx, sql`
    INSERT INTO identity_provider (id, workspace_id, kind, key, label, issuer, authorization_endpoint, token_endpoint,
                                   client_id, client_secret_box, tenant_id, allowed_domains, enabled, created_by)
    VALUES (${newId()}, ${workspaceId}, ${input.kind}, ${input.key}, ${label}, ${issuer},
            ${endpoints.authorizationEndpoint}, ${endpoints.tokenEndpoint}, ${clientId}, ${secretBox}, ${tenantId},
            string_to_array(${domains.join(",")}, ','), ${input.enabled ?? true}, ${actor.principal.id})
    ON CONFLICT (workspace_id, key) DO UPDATE SET
      kind = EXCLUDED.kind, label = EXCLUDED.label, issuer = EXCLUDED.issuer,
      authorization_endpoint = EXCLUDED.authorization_endpoint, token_endpoint = EXCLUDED.token_endpoint,
      client_id = EXCLUDED.client_id, client_secret_box = EXCLUDED.client_secret_box, tenant_id = EXCLUDED.tenant_id,
      allowed_domains = EXCLUDED.allowed_domains, enabled = EXCLUDED.enabled, updated_at = now()
    RETURNING id`);
  await recordSecurityEvent(tx, { kind: "identity_provider.saved", actor, subjectRef: input.key, detail: {
    kind: input.kind, enabled: input.enabled ?? true, domains: domains.join(", ") } });
  return { id: row!.id };
}

export async function removeIdentityProvider(tx: Tx, actor: Actor, key: string): Promise<void> {
  requireUiApproval(actor);
  const gone = await one(tx, sql`DELETE FROM identity_provider WHERE workspace_id = ${actor.principal.workspaceId} AND key = ${key} RETURNING 1`);
  if (gone) await recordSecurityEvent(tx, { kind: "identity_provider.removed", actor, subjectRef: key });
}

/** Null when there is none. The secret is decrypted. */
export async function loadIdentityProvider(tx: Tx, key: string): Promise<StoredProvider | null> {
  const row = await one<Record<string, unknown>>(tx, sql`
    SELECT ip.* FROM identity_provider ip JOIN workspace w ON w.id = ip.workspace_id
    WHERE ip.key = ${key} ORDER BY w.created_at LIMIT 1`);
  if (!row) return null;
  return {
    id: row.id as Id, kind: row.kind as ProviderKind, key: row.key as string, label: row.label as string,
    issuer: row.issuer as string, authorizationEndpoint: row.authorization_endpoint as string, tokenEndpoint: row.token_endpoint as string,
    clientId: row.client_id as string, clientSecret: box.decryptSecret(row.client_secret_box as string),
    tenantId: (row.tenant_id as string | null) ?? null, allowedDomains: (row.allowed_domains as string[]) ?? [],
    enabled: row.enabled as boolean,
  };
}

export interface ProviderSummary { key: string; label: string; kind: ProviderKind; enabled: boolean; issuer: string; allowedDomains: string[] }

/** Providers without their secrets: enabled ones for the sign-in screen, all for settings. */
export async function listIdentityProviders(tx: Tx, opts: { enabledOnly?: boolean } = {}): Promise<ProviderSummary[]> {
  const r = await rows<{ key: string; label: string; kind: ProviderKind; enabled: boolean; issuer: string; allowed_domains: string[] }>(tx, sql`
    SELECT key, label, kind, enabled, issuer, allowed_domains FROM identity_provider
    WHERE workspace_id = (SELECT id FROM workspace ORDER BY created_at LIMIT 1)
      AND (${!opts.enabledOnly} OR enabled)
    ORDER BY label, key`);
  return r.map(({ allowed_domains, ...p }) => ({ ...p, allowedDomains: allowed_domains ?? [] }));
}
