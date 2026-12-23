import { sql } from "drizzle-orm";
import { logAccess } from "@/lib/admin/access-log";
import { DEFAULT_CALLING } from "@/lib/admin/calling";
import { gatewayOn } from "@/lib/ai/gateway";
import { env, type Env } from "@/lib/config/env";
import { workspaceProfileNow } from "@/lib/config/org";
import type { Tx } from "@/lib/db/client";
import { aiPolicies } from "@/lib/db/schema/ai";
import { fennecLinks } from "@/lib/db/schema/fennec";
import { outboundSettings } from "@/lib/db/schema/outbound";
import { defaultOrgId, fennecPeer } from "@/lib/fennec/settings";

/**
 * What a NEW install starts with, so that it works with the rest of the suite by itself (product owner:
 * "I want the default to be automatic across the suite so that everything feels seamlessly connected").
 *
 * - **Only at first setup.** Called from `provisionFirstTenant` (./first-tenant.ts) when the first manager and the
 *   tenant are made in one transaction: the password `/setup` and the owner's first sign-in. Never from the engine's
 *   boot heal, which makes a tenant for an install that already has people. Each choice is written as the tenant's own
 *   row, exactly as a manager's save on Settings leaves it. Nothing here is a reader's default: no row is still off
 *   (`lib/fennec/settings.ts` `activeLink`, `lib/ai/policy.ts` `readAiPolicy`), so an install that exists keeps every
 *   setting it has, and no migration writes any of this.
 * - **The first client's calls go to Fennec**, where this server is linked to Fennec (`fennecPeer`: the pair secret and
 *   Fennec's address) and has a sign-in domain to name Fennec's organisation by. Calls that end from now on are sent:
 *   who called, the outcome and note from wrap-up, a recording that plays from Cape, then the transcript and summary.
 *   Everyone who uses Fennec reads them there, where in Cape only managers, team leads and the agents on the call can.
 *   Not linked, no row is written and nothing is sent.
 * - **Calls are transcribed and summarised**, where Foxden Admin is connected (`gatewayOn`: the feed's address and
 *   secret). Each recorded call's audio goes to Foxden Admin and on to the model its Owner chose there; the transcript
 *   and summary come back here, with ID and card numbers removed. Every continuous gate still stands
 *   (`lib/ai/eligibility.ts`): while recordings are not backed up off this server nothing is sent and each call says
 *   why, and while Admin holds no key a call's job fails in words that lead to Admin. Not connected, no row is written.
 * - **The home country is the company's**, where Foxden Admin holds one: calls may go there, and a number typed without
 *   its country code is read there. Not connected, or not set, no row is written (`DEFAULT_CALLING`).
 * - **Logged as first setup** in the access log, under the manager whose setup made the install (the log has no row
 *   without a person or a product).
 */
export async function seedAutomaticDefaults(tx: Tx, scope: { tenantId: string; clientId: string; firstAdminId: string }, e: Env = env()): Promise<void> {
  const orgId = defaultOrgId(e);
  if (fennecPeer(e) && orgId) {
    const made = await tx.insert(fennecLinks).values({ clientId: scope.clientId, tenantId: scope.tenantId, enabled: true, orgId,
      enabledAt: sql`clock_timestamp()`, updatedBy: scope.firstAdminId, updatedAt: sql`clock_timestamp()` }).onConflictDoNothing().returning({ clientId: fennecLinks.clientId });
    if (made.length) await logAccess(tx, { userId: scope.firstAdminId, action: "admin.fennec.update", subject: `client:${scope.clientId}`,
      detail: { enabled: true, orgId, firstSetup: true } });
  }
  const country = (await workspaceProfileNow())?.country;
  if (country) {
    const { countries: _, homeCountry: __, ...rest } = DEFAULT_CALLING;
    const made = await tx.insert(outboundSettings).values({ tenantId: scope.tenantId, ...rest, countries: [country], homeCountry: country, updatedBy: scope.firstAdminId })
      .onConflictDoNothing().returning({ tenantId: outboundSettings.tenantId });
    if (made.length) await logAccess(tx, { userId: scope.firstAdminId, action: "admin.calling.update", subject: `tenant:${scope.tenantId}`,
      detail: { countries: [country], homeCountry: country, firstSetup: true } });
  }
  if (gatewayOn(e)) {
    const made = await tx.insert(aiPolicies).values({ tenantId: scope.tenantId, transcribe: true, summarise: true, redact: true })
      .onConflictDoNothing().returning({ tenantId: aiPolicies.tenantId });
    if (made.length) await logAccess(tx, { userId: scope.firstAdminId, action: "admin.ai_policy.update", subject: `ai-policy:${scope.tenantId}`,
      detail: { before: null, after: { transcribe: true, redact: true, summarise: true, vocabularyTerms: 0 }, firstSetup: true } });
  }
}
