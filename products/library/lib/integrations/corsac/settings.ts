/**
 * Settings, Corsac (design §14), an admin's: whose key Library holds (`GET /api/v1/me`,
 * warned about when it is a person's rather than the organisation service identity's), the templates the
 * organisation shares there, and the webhook address and events to register in Corsac. Corsac is asked
 * when the page is drawn, within the gate's budget; one that does not answer is said so, never waited on.
 */
import { corsacEvents, env } from "@/lib/config/env";
import { connection, CorsacError, whoAmI, type CorsacIdentity } from "./client";
import { sharedTemplates, type TemplateSummary } from "./templates";
import { WEBHOOK_EVENTS } from "./words";

export interface CorsacConnectionView {
  /** Corsac's origin while the key is set, or null: not connected. */
  origin: string | null;
  identity: CorsacIdentity | null;
  templates: TemplateSummary[] | null;
  /** Why Corsac could not be read, in words for the admin. */
  problem: string | null;
  webhookUrl: string;
  events: readonly string[];
  /** `CORSAC_WEBHOOK_SECRET` is set: the address takes Corsac's events. */
  eventsOn: boolean;
}

function words(err: unknown): string {
  if (err instanceof CorsacError && err.status === 401) return "Corsac no longer accepts the account Vulpes signs in with: it was removed there, or its owner was switched off. Whoever looks after your server gives Vulpes a new key for the company's own account in Corsac.";
  if (err instanceof CorsacError && err.status === 403) return "The account Vulpes signs in to Corsac with may only read, so it cannot send documents. Whoever looks after your server gives Vulpes a key that can.";
  return "Corsac did not answer. Check that Corsac is running. If it is, whoever looks after your server checks the address Vulpes has for it.";
}

export async function corsacConnection(): Promise<CorsacConnectionView> {
  const conn = connection();
  const base = { webhookUrl: `${env().BASE_URL.replace(/\/+$/, "")}/api/webhooks/corsac`, events: WEBHOOK_EVENTS, eventsOn: corsacEvents() !== null };
  if (!conn) return { origin: null, identity: null, templates: null, problem: null, ...base };
  const [me, templates] = await Promise.allSettled([whoAmI(conn), sharedTemplates(conn)]);
  const failed = me.status === "rejected" ? me.reason : templates.status === "rejected" ? templates.reason : null;
  return {
    origin: conn.origin,
    identity: me.status === "fulfilled" ? me.value : null,
    templates: templates.status === "fulfilled" ? templates.value : null,
    problem: failed ? words(failed) : null,
    ...base,
  };
}
