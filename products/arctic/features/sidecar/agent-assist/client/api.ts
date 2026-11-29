import type { AgentAssistPostRequest, AgentAssistSnapshot } from "./model";

/**
 * Same error contract as the Sidecar client (message from the body's `error`,
 * else statusText), plus the status code and the body's machine `code` when
 * present — the panel switches to read-only on a 403 and explains a 409
 * (arming a meeting that has already ended) in plain words.
 */
export class AgentAssistApiError extends Error {
  readonly status: number;
  readonly code: string | null;

  constructor(message: string, status: number, code: string | null = null) {
    super(message);
    this.name = "AgentAssistApiError";
    this.status = status;
    this.code = code;
  }
}

async function json<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const { error, code } = body as { error?: unknown; code?: unknown };
    throw new AgentAssistApiError(
      (typeof error === "string" && error) || res.statusText,
      res.status,
      typeof code === "string" ? code : null,
    );
  }
  return body as T;
}

/** Agent Assist's private client contract; Arctic's core meeting API has no knowledge of it. */
export const agentAssistApi = {
  async get(id: string, init?: RequestInit): Promise<AgentAssistSnapshot> {
    return json<AgentAssistSnapshot>(
      await fetch(`/api/meetings/${id}/agent-assist`, { cache: "no-store", ...init }),
    );
  },

  async post(
    id: string,
    request: AgentAssistPostRequest,
    init?: RequestInit,
  ): Promise<AgentAssistSnapshot> {
    // The route requires a same-origin JSON POST. Headers are merged last so a
    // caller's `init` can add to them but never drop the Content-Type.
    const headers = new Headers(init?.headers);
    headers.set("Content-Type", "application/json");
    return json<AgentAssistSnapshot>(
      await fetch(`/api/meetings/${id}/agent-assist`, {
        ...init,
        method: "POST",
        credentials: "same-origin",
        headers,
        body: JSON.stringify(request),
      }),
    );
  },
};
