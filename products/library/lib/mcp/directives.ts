import { productAuditRail } from "@codefox/shared/mcp/audit-rail.ts";
import { env } from "@/lib/config/env";
import { getDb, type Db } from "@/lib/db/client";
import * as schema from "@/lib/db/schema/mcp-audit";
import { newId } from "@/lib/ids";
import type { McpCtx } from "./auth";

/**
 * Library's producer half of the suite's MCP audit rail (storage: migration 0007,
 * `lib/db/schema/mcp-audit.ts`). Everything below the wiring is `@codefox/shared/mcp/audit-rail.ts`:
 * the outbox, the cursor, the directive fold and the refusal read before a tool runs. Inert until both
 * halves of the Admin link are set, the same pair the access feed reads.
 *
 * `keyRef` is the key's row id (or `codefox_gateway` for the suite token, so a console `key.disable`
 * on it parks the gateway on this box alone); `identityRef` is the Library user the call runs as.
 */
/**
 * What /api/suite/tools passes to the dispatcher. The rail is made on first use, so that importing this module opens
 * no pool (`next build` has no database).
 */
export const libraryMcpHooks = productAuditRail<Db, McpCtx>({
  app: "library",
  db: getDb,
  schema,
  env,
  newOutboxId: () => newId("mco"),
  requestIdPrefix: "lib",
  refs: (ctx) => ({ keyRef: ctx.keyRef, identityRef: ctx.user.id }),
}).hooks;
