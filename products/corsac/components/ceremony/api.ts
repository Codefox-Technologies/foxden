import { apiFetch } from "@codefox/shared/http/client";
import type { CeremonyFieldLike } from "./ceremony-logic";

/**
 * Client-side view of a FieldRow. Timestamps arrive as Date via RSC
 * serialization and as ISO strings from the JSON action endpoints, so the
 * type admits both.
 */
export interface CeremonyField extends CeremonyFieldLike {
  documentId: string;
  w: number;
  h: number;
  label: string | null;
  value: string | null;
  /** Dropdown and radio only. */
  options: string[] | null;
  signatureImageKey: string | null;
}

/** The suite's `apiFetch`, aimed at the /api/sign/[token] action endpoints. */
export function signApi<T>(
  token: string,
  path: string,
  init?: { method?: "GET" | "POST" | "DELETE"; body?: unknown },
): Promise<T> {
  return apiFetch<T>(`/api/sign/${encodeURIComponent(token)}${path}`, {
    method: init?.method ?? "POST",
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
}
