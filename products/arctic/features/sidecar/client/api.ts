import type { SidecarPostRequest, SidecarSession } from "../types";

async function json<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error || res.statusText);
  return body as T;
}

/** Sidecar's private client contract; Arctic's core meeting API has no knowledge of it. */
export const sidecarApi = {
  async get(id: string, init?: RequestInit): Promise<SidecarSession | null> {
    const { session } = await json<{ session: SidecarSession | null }>(
      await fetch(`/api/meetings/${id}/sidecar`, { cache: "no-store", ...init }),
    );
    return session;
  },

  async update(
    id: string,
    request: SidecarPostRequest,
    init?: RequestInit,
  ): Promise<SidecarSession> {
    const { session } = await json<{ session: SidecarSession }>(
      await fetch(`/api/meetings/${id}/sidecar`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
        ...init,
      }),
    );
    return session;
  },
};
