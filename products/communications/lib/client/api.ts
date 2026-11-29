import { apiFetch } from "@codefox/shared/http/client";
import { errorMessage as humanise } from "@/packages/brand/react/toast-store";

export { ApiError } from "@codefox/shared/http/client";

/** The suite's `apiFetch`, under `/api` and unwrapping this product's `{ data }` envelope. */
export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  return (await apiFetch<{ data: T }>(`/api${path}`, { ...options, cache: "no-store" })).data;
}
/** The library's: a server's own sentence passes through, a dropped connection reads as one
 *  (never `TypeError: Failed to fetch`), and a bare status or reason phrase gets plain words. */
export function errorMessage(error: unknown) {
  return humanise(error);
}
export function write<T>(
  path: string,
  body: unknown,
  method = "POST",
  headers: Record<string, string> = {},
) {
  return api<T>(path, { method, body: JSON.stringify(body), headers });
}
export function returnToAgent<T>(
  id: string,
  expectedVersion: number,
  headers: Record<string, string> = {},
) {
  return write<T>(
    `/conversations/${id}/return-to-agent`,
    { expectedVersion },
    "POST",
    headers,
  );
}
