import { statesMatch } from "@codefox/shared/auth/oidc.ts";
import type { EntraConfig } from "@codefox/shared/auth/entra.ts";
import { parseEntraAdminConsentCallback } from "@codefox/shared/directory/graph.ts";
import { DirectoryReadError, type DirectoryProvider } from "@codefox/shared/directory/types.ts";
import { DirectoryRefused, tenantAdmitted } from "./service";

/**
 * The connect callbacks' decisions, without Next. The order is the security of the flow: the owner first,
 * whatever the cookie says, then `state`, then the provider's answer. Every refusal is a redirect back to the
 * page with a code.
 */

export const DIRECTORY_COOKIE = "codefox_directory";

export interface DirectoryConnectState {
  state: string;
  provider: DirectoryProvider;
  orgId: string;
}

export function packDirectoryState(value: DirectoryConnectState): string {
  return JSON.stringify(value);
}

/** Null on anything but three non-empty strings: a `{state:null}` must never compare. */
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
  /** Null unless they are a `management` owner. */
  owner: { identityId: string } | null;
}

export const directoryPage = (code: string) => `/people?directory=${encodeURIComponent(code)}`;

/** Returns the refusal path, or null to go on. */
function refuse(input: CallbackInput, provider: DirectoryProvider): string | null {
  if (!input.owner) return "/?denied=owner_required";
  const { stored } = input;
  if (!stored || stored.provider !== provider || !statesMatch(stored.state, input.params.get("state"))) {
    return directoryPage("state_mismatch");
  }
  return null;
}

async function finish(provider: DirectoryProvider, connect: () => Promise<void>): Promise<string> {
  try {
    await connect();
  } catch (error) {
    if (error instanceof DirectoryRefused) return directoryPage(error.code);
    // The status and code go to the log, never into a URL.
    if (error instanceof DirectoryReadError) {
      console.warn(`[directory] ${provider} connect failed: ${error.message}`);
      return directoryPage("read_failed");
    }
    throw error;
  }
  return directoryPage("connected");
}

export async function completeEntraConnect(
  input: CallbackInput & { config: Pick<EntraConfig, "allowedTenants"> | null },
  connect: (orgId: string, tenantId: string, actorIdentityId: string) => Promise<void>,
): Promise<string> {
  const refusal = refuse(input, "entra");
  if (refusal) return refusal;
  const { orgId } = input.stored!;
  if (!input.config) return directoryPage("not_configured");

  const consent = parseEntraAdminConsentCallback(input.params);
  if (!consent.ok) return directoryPage(consent.error);
  // Microsoft vouches that an admin of *some* tenant consented. With a sign-in allowlist, which tenants are read
  // is ours to say; without one, the Owner's consent decides.
  if (!tenantAdmitted(input.config.allowedTenants, consent.tenantId)) {
    return directoryPage("tenant_not_allowed");
  }
  return finish("entra", () => connect(orgId, consent.tenantId, input.owner!.identityId));
}

export async function completeGoogleConnect(
  input: CallbackInput & { configured: boolean },
  connect: (orgId: string, code: string, actorIdentityId: string) => Promise<void>,
): Promise<string> {
  const refusal = refuse(input, "google");
  if (refusal) return refusal;
  const { orgId } = input.stored!;
  if (!input.configured) return directoryPage("not_configured");
  if (input.params.get("error")) return directoryPage("access_denied");
  const code = input.params.get("code");
  if (!code) return directoryPage("invalid_callback");
  return finish("google", () => connect(orgId, code, input.owner!.identityId));
}
