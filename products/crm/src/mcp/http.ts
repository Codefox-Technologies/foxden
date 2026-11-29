import { eq } from "drizzle-orm";
import { codefoxAuthConfig, env, features } from "@/config/env";
import { enabledIntegrations } from "@/modules/settings/integrations";
import { getSettings } from "@/modules/settings/registry";
import { db, sql } from "@/db/client";
import { users } from "@/db/schema";
import { decideAccess } from "@/modules/access/feed";
import { createMcpHttpServer } from "./http-server";
import { createSuiteAwareAuthenticate } from "./suite-auth";
import { buildAuditContext } from "./audit";
import { buildWriteLayer, crm } from "./runtime";

/**
 * Fennec MCP server — Streamable HTTP entry point (`npm run mcp:http`).
 *
 * The one transport now that stdio is retired. it is the
 * `codefox` gateway's backend and nothing else: people connect to the gateway
 * (Admin `/api/suite/mcp`), which forwards each `fennec_<tool>` call here with
 * a 60-second suite token (`suite-auth.ts`). The token names its user, who
 * becomes the actor for any writes on the request, so every mutation is
 * attributed and audited to the real caller. Needs DATABASE_URL, APP_SECRET and
 * CODEFOX_AUTH_ISSUER; with the issuer unset every request is refused. MCP_ALLOWED_HOSTS turns on DNS-rebinding
 * protection; production infers it from APP_ORIGIN when unset. Listens on
 * 3100. Logs to stderr.
 *
 * Every tool dispatch also feeds the fleet-wide MCP audit rail via `auditFor`:
 * one directive-state read before dispatch (refuse if admin has disabled the
 * key / identity / tool or the per-day ceiling has tripped), then one outbox
 * row after (succeeded / failed / refused). The producer worker flushes those
 * rows to admin. All storage is local — see `modules/mcp-directives/service.ts`.
 */

/** The compose file maps 127.0.0.1:3011 on the host to this. */
const MCP_HTTP_PORT = 3100;

/** Admin's origin is the suite token's issuer, and the gateway lives there. */
const suiteGatewayUrl = (issuer: string | undefined): string | undefined =>
  issuer ? new URL("/api/suite/mcp", issuer).href : undefined;

const splitCsv = (raw: string | undefined): string[] =>
  (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

async function main(): Promise<void> {
  const e = env();
  // The business clock may be the instance's own row: read before the first call, then kept current.
  // ponytail: a minute behind an admin's change at most; per-request reads if that ever matters.
  await getSettings(db);
  setInterval(() => void getSettings(db).catch(() => {}), 60_000).unref();
  const allowedHosts = splitCsv(e.MCP_ALLOWED_HOSTS);
  const server = createMcpHttpServer({
    crm,
    // Only the suite gateway's per-call token, resolved by `app_user_id`
    // (suite-auth.ts).
    authenticate: createSuiteAwareAuthenticate({
      issuer: () => codefoxAuthConfig()?.issuer ?? null,
      findUser: async (id) =>
        (
          await db
            .select({ id: users.id, role: users.role, disabledAt: users.disabledAt })
            .from(users)
            .where(eq(users.id, id))
            .limit(1)
        )[0] ?? null,
      allowAccess: async (userId) => (await decideAccess(userId)).allow,
    }),
    gatewayUrl: suiteGatewayUrl(codefoxAuthConfig()?.issuer),
    writeFor: (caller) => buildWriteLayer(caller),
    // The audit context is always built — the outbox is local (no admin URL
    // needed) and the producer worker decides whether to flush. That way a
    // brief admin outage does not translate into a gap in the local audit log.
    auditFor: (caller) => buildAuditContext(caller),
    // A module switched off in this instance's env does not appear in
    // `tools/list` at all — an agent's tool list should describe the instance
    // in front of it, not the product's full catalogue.
    enabledModules: features.enabledModules(),
    // Same rule for credentials: an instance with no Lusha key does not list
    // six enrichment tools that can only fail.
    enabledIntegrations: enabledIntegrations(),
    allowedHosts: allowedHosts.length ? allowedHosts : undefined,
  });

  const port = MCP_HTTP_PORT;
  server.listen(port, () => {
    console.error(
      `[mcp-http] fennec MCP server ready (http, suite gateway tokens) on :${port}: ` +
        (allowedHosts.length
          ? `DNS-rebind protection ON (${allowedHosts.join(", ")})`
          : "DNS-rebind protection OFF (not production, and MCP_ALLOWED_HOSTS unset)"),
    );
  });

  const shutdown = async (signal: string): Promise<void> => {
    console.error(`[mcp-http] ${signal} received, closing...`);
    server.close();
    await sql.end({ timeout: 5 });
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err) => {
  console.error("[mcp-http] fatal:", err);
  process.exit(1);
});
