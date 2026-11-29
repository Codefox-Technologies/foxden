import { db } from "@/db/client";
import { createMcpOAuth } from "./service";

/**
 * The one process-wide instance. One, not one per route, because the shared
 * core keeps its "fetched this CIMD document in the last hour" memory on the
 * instance — the consent page, the Allow action and the token endpoint would
 * otherwise each fetch claude.ai's document for the same connection.
 */
export const mcpOAuth = createMcpOAuth(db);
