import type { BrandMomentView } from "../types";

async function json<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error || res.statusText);
  return body as T;
}

export interface ComposeRequest {
  action: "compose";
  /** The mark, base64 (or a data: URL). The server reads the BYTES, not the type. */
  logo: string;
  label: string;
  domain?: string;
  accent: string;
}

export type BrandMomentRequest = ComposeRequest | { action: "present" } | { action: "discard" };

/**
 * The brand moment's private client contract. Arctic's core meeting API has no
 * knowledge of it, and neither does Sidecar's — this feature owns its own
 * endpoint so that removing it removes one directory and one route.
 */
export const brandMomentApi = {
  async get(id: string, init?: RequestInit): Promise<BrandMomentView> {
    const { brandMoment } = await json<{ brandMoment: BrandMomentView }>(
      await fetch(`/api/meetings/${id}/brand-moment`, { cache: "no-store", ...init }),
    );
    return brandMoment;
  },

  async send(
    id: string,
    request: BrandMomentRequest,
    init?: RequestInit,
  ): Promise<{ brandMoment: BrandMomentView; note?: string }> {
    return json<{ brandMoment: BrandMomentView; note?: string }>(
      await fetch(`/api/meetings/${id}/brand-moment`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
        ...init,
      }),
    );
  },

  /** The authenticated preview stream. A handle, resolved server-side. */
  previewUrl(id: string, assetId: string): string {
    return `/api/meetings/${id}/brand-moment/preview?asset=${encodeURIComponent(assetId)}`;
  },
};
