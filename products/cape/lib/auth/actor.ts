import { AsyncLocalStorage } from "node:async_hooks";
import type { User } from "@/lib/auth/bootstrap";

/**
 * CC-25: who an MCP tool call acts as. `POST /api/mcp` verifies the `foxden` gateway's token, reads its person fresh, and runs each tool's
 * own API route inside `actAs(owner)`; `currentUser()` answers with that owner instead of reading a cookie. So a tool goes
 * through exactly the guard, role check, tenant and record scope its screen's route applies — there is no second
 * permission path to drift. Nothing else sets it: outside `actAs` the store is empty and the cookie decides, as before.
 *
 * Pinned to globalThis so every bundle chunk that imports this module shares the one store.
 */
const g = globalThis as unknown as { __capeActor?: AsyncLocalStorage<User> };
const store = (g.__capeActor ??= new AsyncLocalStorage<User>());

export function actAs<T>(user: User, run: () => T): T {
  return store.run(user, run);
}

export function actingUser(): User | null {
  return store.getStore() ?? null;
}
