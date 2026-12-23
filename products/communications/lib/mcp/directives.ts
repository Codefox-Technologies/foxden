import { randomUUID } from "node:crypto";
import { productAuditRail } from "@codefox/shared/mcp/audit-rail.ts";
import type { KeyActor } from "@/lib/auth/types";
import { config } from "@/lib/config";
import { getDatabase, type Database } from "@/lib/db/client";
import * as schema from "@/lib/db/mcp-audit-schema";

/**
 * Culpeo's producer half of the suite's MCP audit rail (storage: migration 0031, `lib/db/mcp-audit-schema.ts`).
 * Everything below the wiring is `@codefox/shared/mcp/audit-rail.ts`: the outbox, the cursor, the directive fold
 * and the refusal read before a tool runs. Inert until both halves of the Admin link are set, the same pair the
 * access feed reads (`CODEFOX_AUTH_ORIGIN`, or `CODEFOX_APEX`, plus `CODEFOX_AUTH_FEED_SECRET`).
 *
 * `keyRef` is `codefox_gateway`, the suite token's reference (so a console `key.disable` on it parks the gateway on
 * this box alone); `identityRef` is the Culpeo user the call runs as.
 */
/**
 * What `/api/suite/tools` passes to the dispatcher. The rail is made on first use, so that importing this module
 * opens no pool (`next build` has no database).
 */
export const culpeoMcpHooks = productAuditRail<Database, KeyActor>({
  app: "communications",
  db: getDatabase,
  schema,
  env: config,
  newOutboxId: () => `mco_${randomUUID()}`,
  requestIdPrefix: "cul",
  refs: (actor) => ({ keyRef: actor.keyId, identityRef: actor.id }),
}).hooks;
