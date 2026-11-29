import { statesMatch } from "@codefox/shared/auth/oidc.ts";
import type { EntraConfig } from "@codefox/shared/auth/entra.ts";
import { parseEntraAdminConsentCallback } from "@codefox/shared/directory/graph.ts";
import { DirectoryReadError, type DirectoryProvider } from "@codefox/shared/directory/types.ts";
import { DirectoryRefused, tenantAdmitted } from "./service";

/**
 * The two connect callbacks' decisions, without Next: who may finish a
 * connect, whether this callback belongs to the flow this browser started, and
 * (Entra) whether the tenant that consented is one this deployment admits.
 * The routes under `app/api/directory/` read the cookie and the session and
 * hand them here; every refusal is a redirect back to the page with a code.
 *
 * The order is the security of the flow: the owner first (a server-side
 * check, whatever the cookie says), then `state`, then the provider's answer.
 */

/** One httpOnly cookie across the redirect: the state, and what it was for. */
export const DIRECTORY_COOKIE = "codefox_directory";

export interface DirectoryConnectState {
  state: string;
  provider: DirectoryProvider;
  orgId: string;
}

export function packDirectoryState(value: DirectoryConnectState): string {
  return JSON.stringify(value);
}

/** Null on anything but three non-empty strings — a `{state:null}` must never compare. */
export function unpackDirectoryState(raw: string | undefined): DirectoryConnectState | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const { state, provider, orgId } = parsed as Record<string, unknown>;
    if (typeof state !== "string" || !state) return null;
    if (provider !== "google" && provider !== "entra") return null;
    if (typeof orgId !== "string" || !/^org_[a-z0-9_]+$/.test(orgId)) return null;
    return { state, provider, orgId };
  } catch {
    return null;
  }
}

interface CallbackInput {
  params: URLSearchParams;
  stored: DirectoryConnectState | null;
  /** The signed-in console admin, when they are a `management` owner; null otherwise. */
  owner: { identityId: string } | null;
}

const page = (orgId: string | null, query: string) =>
  `/directory?${orgId ? `org=${encodeURIComponent(orgId)}&` : ""}${query}`;

/** The checks both callbacks share. Returns the refusal path, or null to go on. */
function refuse(input: CallbackInput, provider: DirectoryProvider): string | null {
  if (!input.owner) return "/?denied=owner_required";
  const { stored } = input;
  if (!stored || stored.provider !== provider || !statesMatch(stored.state, input.params.get("state"))) {
    return page(stored?.orgId ?? null, "error=state_mismatch");
  }
  return null;
}

async function finish(orgId: string, provider: DirectoryProvider, connect: () => Promise<void>): Promise<string> {
  try {
    await connect();
  } catch (error) {
    if (error instanceof DirectoryRefused) return page(orgId, `error=${error.code}`);
    // The provider refused the code exchange or the first read: its status
    // and code go to the log, never into a URL.
    if (error instanceof DirectoryReadError) {
      console.warn(`[directory] ${provider} connect failed: ${error.message}`);
      return page(orgId, "error=read_failed");
    }
    throw error;
  }
  return page(orgId, `connected=${provider}`);
}

export async function completeEntraConnect(
  input: CallbackInput & { config: Pick<EntraConfig, "allowedTenants"> | null },
  connect: (orgId: string, tenantId: string, actorIdentityId: string) => Promise<void>,
): Promise<string> {
  const refusal = refuse(input, "entra");
  if (refusal) return refusal;
  const { orgId } = input.stored!;
  if (!input.config) return page(orgId, "error=not_configured");

  const consent = parseEntraAdminConsentCallback(input.params);
  if (!consent.ok) return page(orgId, `error=${consent.error}`);
  // Microsoft vouches that an admin of *some* tenant consented. With a sign-in
  // allowlist, which tenants this deployment reads is ours to say; without one,
  // the Owner's consent decides, as it does for a Google Workspace.
  if (!tenantAdmitted(input.config.allowedTenants, consent.tenantId)) {
    return page(orgId, "error=tenant_not_allowed");
  }
  return finish(orgId, "entra", () => connect(orgId, consent.tenantId, input.owner!.identityId));
}

export async function completeGoogleConnect(
  input: CallbackInput & { configured: boolean },
  connect: (orgId: string, code: string, actorIdentityId: string) => Promise<void>,
): Promise<string> {
  const refusal = refuse(input, "google");
  if (refusal) return refusal;
  const { orgId } = input.stored!;
  if (!input.configured) return page(orgId, "error=not_configured");
  if (input.params.get("error")) return page(orgId, "error=access_denied");
  const code = input.params.get("code");
  if (!code) return page(orgId, "error=invalid_callback");
  return finish(orgId, "google", () => connect(orgId, code, input.owner!.identityId));
}
