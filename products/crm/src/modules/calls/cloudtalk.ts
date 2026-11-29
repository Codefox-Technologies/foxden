import { env } from "@/config/env";

/**
 * CloudTalk "Make Call" API — the true click-to-call. A POST to CloudTalk rings
 * the given agent's active CloudTalk phone (web or desktop) first; when they pick
 * up (≤20s) CloudTalk auto-dials the client and bridges the two. So the rep just
 * clicks a number in the CRM, their phone rings, and they're connected — no
 * dialpad, and the finished call auto-logs back through our existing CloudTalk
 * webhook. Legacy REST base (my.cloudtalk.io/api), HTTP Basic auth with the same
 * Access Key ID / Secret the recording-fetch already uses.
 *
 * Docs: https://developers.cloudtalk.io/ (POST /calls/create.json).
 */

const CREATE_URL = "https://my.cloudtalk.io/api/calls/create.json";
const TIMEOUT_MS = 15_000;

/** Outcome of a Make-Call attempt, from CloudTalk's HTTP status. */
type CallStatus =
  | "ok"
  | "agent_offline" // 403 — the rep has no CloudTalk app online to ring
  | "agent_busy" // 409 — the rep is already on a call
  | "invalid_number" // 406 — CloudTalk rejected the callee number
  | "rate_limited" // 429 — company API rate limit hit
  | "error"; // anything else / network / timeout

/** Map CloudTalk's HTTP status to our outcome. Pure — the one bit of real logic. */
export function mapCallStatus(httpStatus: number): CallStatus {
  if (httpStatus === 200 || httpStatus === 201) return "ok";
  if (httpStatus === 403) return "agent_offline";
  if (httpStatus === 409) return "agent_busy";
  if (httpStatus === 406) return "invalid_number";
  if (httpStatus === 429) return "rate_limited";
  return "error";
}

/** The Basic-auth header from the CloudTalk REST keys, or null when unset. */
export function cloudtalkBasicAuth(): string | null {
  const id = env().CLOUDTALK_API_KEY_ID;
  const secret = env().CLOUDTALK_API_SECRET;
  if (!id || !secret) return null;
  return `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`;
}

interface MakeCallInput {
  /** CloudTalk agent id of the rep whose phone should ring first. */
  agentId: string;
  /** Client number to dial, E.164. */
  calleeNumber: string;
  /** Basic-auth header from cloudtalkBasicAuth() — passed in so this is testable. */
  auth: string;
}

interface MakeCallResult {
  status: CallStatus;
  detail?: string;
}

/** Place an outbound call via CloudTalk (rings the agent, then dials the client). */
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
 * The CloudTalk agent id whose login email is `email`, from the agents list
 * (GET /agents/index.json: `responseData.data[].Agent.{id,email}`), or null
 * when there is none or the list cannot be read. Lets a rep call without
 * first typing their Agent ID into Settings: the first call finds it.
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

/** Pure: pick the agent whose email matches, ignoring case and spaces. */
export function agentIdForEmail(body: unknown, email: string): string | null {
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
