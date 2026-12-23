import "server-only";
import { productAuditRail } from "@codefox/shared/mcp/audit-rail.ts";
import type { ApiKeyRow } from "@/lib/api/keys";
import { env } from "@/lib/config/env";
import { db, type DbOrTx } from "@/lib/db/client";
import * as schema from "@/lib/db/schema/mcp-audit";
import { newId } from "@/lib/ids";

/**
 * `keyRef` is `api_keys.id` and `identityRef` is `api_keys.created_by`, the user the key resolves to. Admin
 * joins on neither, but both must stay consistent for a disable to work.
 */
const wired = productAuditRail<DbOrTx, ApiKeyRow>({
  app: "corsac",
  db: () => db,
  schema,
  // Read per call: the rail is inert until an operator sets both halves of the Admin link.
  env,
  newOutboxId: () => newId("mco"),
  requestIdPrefix: "cor",
  refs: (key) => ({ keyRef: key.id, identityRef: key.createdBy }),
});

/** Exported whole so the integration suite can drive the halves the route does not call. */
export const mcpAuditRail = wired.rail();

export const corsacMcpHooks = wired.hooks();

export const { enqueueMcpCallOut } = mcpAuditRail;
