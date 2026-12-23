import "server-only";
import { productAuditRail } from "@codefox/shared/mcp/audit-rail.ts";
import { env } from "@/lib/config/env";
import { db, type DbOrTx } from "@/lib/db/client";
import * as schema from "@/lib/db/schema/mcp-audit";
import { newId } from "@/lib/ids";
import type { McpKeyCtx } from "./server";

/**
 * Pampas's producer half of the fleet-wide MCP audit rail (storage: migration
 * 0011, `lib/db/schema/mcp-audit.ts`).
 *
 * Everything below the wiring lives in `@codefox/shared/mcp/audit-rail.ts` —
 * the outbox, the cursor, the directive fold, the dispatch-path state read and
 * the single-flight maintenance pass.
 *
 * **`keyRef` is `api_keys.id`, `identityRef` is `api_keys.created_by`** — the
 * user the key resolves to, which is the same identity every tool already runs
 * as. Admin does not join on either; it only needs Pampas to be internally
 * consistent when it disables one.
 */
/** What the tool route passes to `handleToolRequest`: the rail, wired to this product. */
export const pampasMcpHooks = productAuditRail<DbOrTx, McpKeyCtx>({
  app: "pampas",
  db: () => db,
  schema,
  // Read per call: the rail is inert until an operator sets both halves of the
  // Admin link, and setting them plus a restart is all it should take.
  env,
  newOutboxId: () => newId("mco"),
  requestIdPrefix: "pam",
  refs: (ctx) => ({ keyRef: ctx.key.id, identityRef: ctx.key.createdBy }),
}).hooks();
