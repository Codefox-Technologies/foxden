import { env } from "@/config/env";

/**
 * CloudTalk rings the agent's own phone first and, when they pick up (within 20s), dials the client and
 * bridges the two. The finished call comes back through the CloudTalk webhook. HTTP Basic auth with the
 * Access Key ID and Secret. Docs: https://developers.cloudtalk.io/ (POST /calls/create.json).
 */

const CREATE_URL = "https://my.cloudtalk.io/api/calls/create.json";
const TIMEOUT_MS = 15_000;

type CallStatus =
  | "ok"
  | "agent_offline" // 403 — the rep has no CloudTalk app online to ring
  | "agent_busy" // 409 — the rep is already on a call
  | "invalid_number" // 406 — CloudTalk rejected the callee number
  | "rate_limited" // 429 — company API rate limit hit
  | "error"; // anything else / network / timeout

function mapCallStatus(httpStatus: number): CallStatus {
  if (httpStatus === 200 || httpStatus === 201) return "ok";
  if (httpStatus === 403) return "agent_offline";
  if (httpStatus === 409) return "agent_busy";
  if (httpStatus === 406) return "invalid_number";
  if (httpStatus === 429) return "rate_limited";
  return "error";
}

/** Null when the CloudTalk REST keys are unset. */
export function cloudtalkBasicAuth(): string | null {
  const id = env().CLOUDTALK_API_KEY_ID;
  const secret = env().CLOUDTALK_API_SECRET;
  if (!id || !secret) return null;
  return `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`;
}

interface MakeCallInput {
  agentId: string;
  /** Client number to dial, E.164. */
  calleeNumber: string;
  auth: string;
}

interface MakeCallResult {
  status: CallStatus;
  detail?: string;
}

export async function makeCall({ agentId, calleeNumber, auth }: MakeCallInput): Promise<MakeCallResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(CREATE_URL, {
      method: "POST",
      headers: {
        Authorization: auth,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ agent_id: Number(agentId), callee_number: calleeNumber }),
      signal: controller.signal,
    });
    return { status: mapCallStatus(res.status) };
  } catch (e) {
    return { status: "error", detail: e instanceof Error ? e.message : "fetch failed" };
  } finally {
    clearTimeout(timer);
  }
}

const AGENTS_URL = "https://my.cloudtalk.io/api/agents/index.json?limit=1000";

/**
 * From GET /agents/index.json (`responseData.data[].Agent.{id,email}`); null when there is none or the
 * list cannot be read. Lets a rep call without typing their Agent ID into Settings first.
 */
export async function findAgentIdByEmail(email: string, auth: string): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(AGENTS_URL, {
      headers: { Authorization: auth, Accept: "application/json" },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return agentIdForEmail(await res.json(), email);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Ignores case and spaces. */
function agentIdForEmail(body: unknown, email: string): string | null {
  const want = email.trim().toLowerCase();
  const rows = (body as { responseData?: { data?: unknown[] } })?.responseData?.data;
  if (!want || !Array.isArray(rows)) return null;
  for (const row of rows) {
    const agent = ((row as { Agent?: unknown })?.Agent ?? row) as { id?: unknown; email?: unknown };
    if (typeof agent?.email === "string" && agent.email.trim().toLowerCase() === want && agent.id != null) {
      const id = String(agent.id);
      if (/^\d+$/.test(id)) return id;
    }
  }
  return null;
}
