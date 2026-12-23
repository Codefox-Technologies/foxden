import { db } from "@/db/client";
import { createMcpOAuth } from "./service";

/**
 * One per process, not one per route: the shared core remembers on the instance which CIMD documents it
 * fetched in the last hour.
 */
export const mcpOAuth = createMcpOAuth(db);
