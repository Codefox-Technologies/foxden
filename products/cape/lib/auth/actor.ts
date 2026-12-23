import { AsyncLocalStorage } from "node:async_hooks";
import type { User } from "@/lib/auth/bootstrap";

/**
 * Who an MCP tool call acts as: each tool's own API route runs inside `actAs(owner)`, and `currentUser()` answers with that owner
 * instead of reading a cookie, so there is no second permission path to drift. Nothing else sets it. Pinned to globalThis so every
 * bundle chunk shares the one store.
 */
const g = globalThis as unknown as { __capeActor?: AsyncLocalStorage<User> };
const store = (g.__capeActor ??= new AsyncLocalStorage<User>());

export function actAs<T>(user: User, run: () => T): T {
  return store.run(user, run);
}

export function actingUser(): User | null {
  return store.getStore() ?? null;
}
