import { apiFetch } from "@codefox/shared/http/client";
import type { CeremonyFieldLike } from "./ceremony-logic";

/** Timestamps arrive as Date through RSC and as ISO strings from the JSON endpoints. */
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
