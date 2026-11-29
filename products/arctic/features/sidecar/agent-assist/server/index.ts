import "server-only";
import { NextResponse } from "next/server";
import { adminUsageUrl } from "@/lib/ai-error-messages";
import { isSameOrigin } from "@codefox/shared/auth/same-origin.ts";
import { getSessionCtx, type SessionCtx } from "@/lib/auth";
import { appBaseOr } from "@/lib/deployment";
import { getMeetingAccessById } from "@/lib/db";
import { publish } from "@/lib/live";
import { isAgentAssistJevEnabled } from "../config";
import { isCallType, loadCallTypePrior, type CallType, type CallTypeSource } from "./call-type";
import { requestAssistHelp } from "./help";
import { loadPack } from "./pack";
import { assistRunCap } from "./pump";
import {
  actOnAssistCard,
  armAssist,
  getAssistState,
  listAssistCards,
  setAssistCallType,
  type AssistCard,
  type AssistState,
} from "./store";

export type AgentAssistRouteContext = { params: Promise<{ id: string }> };

/**
 * Closed wire protocol. There is deliberately no free-text field anywhere in
 * it: the store trusts the action string's TypeScript type, so this parser is
 * the single narrowing layer between the network and that trust.
 */
export type AgentAssistPostRequest =
  | { type: "arm" }
  | { type: "disarm" }
  | { type: "card"; cardId: string; action: "useful" | "dismissed" }
  // agent-assist-jev. Neither carries text: the call type is a closed enum,
  // and help takes no argument at all (the server reads the transcript).
  | { type: "help" }
  | { type: "set_call_type"; callType: CallType };

const MAX_BODY_BYTES = 4096;
const MAX_CARD_ID_LENGTH = 160;
const CARD_ACTIONS = new Set(["useful", "dismissed"]);

/** Card as the client sees it: the stored row plus the read-time pack join. */
type AssistCardView = AssistCard & { packBody: string | null };

/**
 * State as the client sees it: the store's state plus the per-call run cap,
 * whether agent-assist-jev is on, and — when it is — the call type in force
 * with its source ('prior' when nothing is stored: computed, never written).
 * `adminUsageUrl` is Codefox Admin → Usage, linked beside Admin's refusals.
 */
type AssistStateView = Omit<AssistState, "callTypeSource"> & {
  runCap: number;
  jev: boolean;
  callTypeSource: CallTypeSource | null;
  adminUsageUrl: string | null;
};

/**
 * The expansion body is joined from the curated pack at read time by fact id —
 * never stored — so what the client expands is the pack entry verbatim, and a
 * pack edit retroactively corrects every card that cites it. A card whose
 * headline is empty (scrubbed by a transcript redaction, or sealed under a key
 * that is gone) shows the pack entry's title instead.
 */
function projectCards(cards: AssistCard[]): AssistCardView[] {
  const pack = new Map(loadPack().map((entry) => [entry.id, entry]));
  return cards.map((card) => {
    const entry = pack.get(card.factId);
    return {
      ...card,
      headline: card.headline || entry?.title || "",
      packBody: entry?.body ?? null,
    };
  });
}

async function stateView(state: AssistState): Promise<AssistStateView> {
  const jev = isAgentAssistJevEnabled();
  const view: AssistStateView = { ...state, runCap: assistRunCap(), jev, adminUsageUrl: adminUsageUrl(process.env) };
  if (!jev || state.callType) return view;
  // Read-only: the prior is derived from meeting data (memoized per meeting
  // for CALL_TYPE_PRIOR_TTL_MS, shared with the pump), so an invitee added
  // later still moves it until Jev or the rep settles it.
  const prior = await loadCallTypePrior(state.meetingId, state.orgId).catch(() => null);
  return prior ? { ...view, callType: prior, callTypeSource: "prior" } : view;
}

/** The help lane's own per-meeting bounds (./help): a 429, not a failure. */
const HELP_LIMIT_MESSAGES: Record<string, string> = {
  assist_help_busy: "Still working on the last help request",
  assist_help_too_soon: "Help was just requested; try again in a moment",
  assist_help_capped: "Help limit reached for this call",
};

type HelpView = { card: AssistCardView | null; reason: "no_pack_answer" | null };

async function response(state: AssistState, cards: AssistCard[], extra: { help?: HelpView } = {}) {
  return NextResponse.json(
    { state: await stateView(state), cards: projectCards(cards), ...extra },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}

function meetingEnded(message: string) {
  return NextResponse.json({ error: message, code: "assist_meeting_ended" }, { status: 409 });
}

/**
 * CSRF: Arctic authenticates this route by session cookie, so a mutation must
 * come from Arctic's own pages. Fetch Metadata, when the browser sends it
 * (every current browser does), must say same-origin; a present Origin must be
 * this app's public origin (`appBaseOr`), by the suite's one rule
 * (`@codefox/shared/auth/same-origin`). A request with neither is not a browser
 * acting for a signed-in victim, and the JSON Content-Type requirement below
 * already forces a CORS preflight on any cross-site script.
 */
function isSameOriginRequest(req: Request): boolean {
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return false;
  return isSameOrigin({ origin: req.headers.get("origin") }, appBaseOr(req.url), "allow");
}

function isJsonRequest(req: Request): boolean {
  const type = req.headers.get("content-type") ?? "";
  return type.split(";")[0].trim().toLowerCase() === "application/json";
}

function publishAssistChange(orgId: string, meetingId: string): void {
  // Reuses Sidecar's refetch signal so the panel updates with no client
  // event-protocol changes.
  publish(orgId, { topic: "extension", extension: "sidecar", id: meetingId });
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Closed runtime parser: exact key sets only, unknown keys are a rejection. */
export function parseAgentAssistPostRequest(input: unknown): AgentAssistPostRequest | null {
  const raw = record(input);
  if (!raw || typeof raw.type !== "string") return null;
  const keys = Object.keys(raw);
  if (raw.type === "arm" || raw.type === "disarm" || raw.type === "help") {
    if (keys.length !== 1) return null;
    return { type: raw.type };
  }
  if (raw.type === "set_call_type") {
    if (keys.length !== 2 || !isCallType(raw.callType)) return null;
    return { type: "set_call_type", callType: raw.callType };
  }
  if (raw.type !== "card" || keys.length !== 3) return null;
  const { cardId, action } = raw;
  if (
    typeof cardId !== "string" ||
    !cardId.trim() ||
    cardId.length > MAX_CARD_ID_LENGTH ||
    /[\u0000-\u001f\u007f]/.test(cardId)
  ) {
    return null;
  }
  if (typeof action !== "string" || !CARD_ACTIONS.has(action)) return null;
  return { type: "card", cardId, action: action as "useful" | "dismissed" };
}

/**
 * Who is asking is always said: `null` for a browser request (the session
 * cookie decides), or the session a server-side caller already resolved. No
 * default, so a new caller cannot skip the browser checks by leaving it out.
 */
export type AgentAssistCaller = SessionCtx | null;

/** Authorized viewers may read the assist state for this meeting. */
export async function getAgentAssistRoute(_req: Request, { params }: AgentAssistRouteContext, caller: AgentAssistCaller) {
  const ctx = caller ?? (await getSessionCtx());
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  // Resolve through Arctic's complete visibility predicate before touching
  // feature-owned state. Cross-org and private meeting ids remain opaque.
  const access = await getMeetingAccessById(id, ctx.orgId, ctx.userId, ctx.email, ctx.role);
  if (!access) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const state = await getAssistState(id, ctx.orgId);
  // Fail closed when there is nowhere to persist: the capability stays absent
  // rather than pretending, and the response leaks nothing about why.
  if (!state) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return response(state, await listAssistCards(id, ctx.orgId));
}

/**
 * Owner/admin mutation entrypoint. Invited readers may inspect the cards but
 * cannot arm the fast lane on another operator's meeting or act on its cards.
 */
export async function postAgentAssistRoute(req: Request, { params }: AgentAssistRouteContext, caller: AgentAssistCaller) {
  // A server-side caller (an MCP tool, `caller` given) has no browser to forge from.
  if (!caller && !isSameOriginRequest(req)) {
    return NextResponse.json(
      { error: "Cross-site request refused", code: "assist_cross_site" },
      { status: 403 },
    );
  }
  if (!isJsonRequest(req)) {
    return NextResponse.json(
      { error: "Agent Assist requests must be JSON", code: "assist_not_json" },
      { status: 415 },
    );
  }
  const ctx = caller ?? (await getSessionCtx());
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const access = await getMeetingAccessById(id, ctx.orgId, ctx.userId, ctx.email, ctx.role);
  if (!access) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (access.createdBy !== ctx.userId && ctx.role !== "admin") {
    return NextResponse.json(
      { error: "Only the meeting owner or a manager can operate Agent Assist" },
      { status: 403 },
    );
  }

  const length = Number(req.headers.get("content-length") ?? 0);
  if (Number.isFinite(length) && length > MAX_BODY_BYTES) {
    return NextResponse.json({ error: "Agent Assist request is too large" }, { status: 413 });
  }
  let raw: unknown;
  try {
    const body = await req.text();
    if (body.length > MAX_BODY_BYTES) {
      return NextResponse.json({ error: "Agent Assist request is too large" }, { status: 413 });
    }
    raw = JSON.parse(body);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const command = parseAgentAssistPostRequest(raw);
  if (!command) {
    return NextResponse.json({ error: "Invalid Agent Assist request" }, { status: 400 });
  }

  if (command.type === "arm" || command.type === "disarm") {
    const result = await armAssist(id, ctx.orgId, command.type === "arm");
    if (result && !result.ok && result.code === "meeting_ended") {
      return meetingEnded("This call has ended; Agent Assist can no longer be armed");
    }
    if (!result?.ok) return NextResponse.json({ error: "Not found" }, { status: 404 });
    publishAssistChange(ctx.orgId, id);
    return response(result.state, await listAssistCards(id, ctx.orgId));
  }

  if (command.type === "help" || command.type === "set_call_type") {
    // Same opacity as the feature being off entirely.
    if (!isAgentAssistJevEnabled()) return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  if (command.type === "set_call_type") {
    const result = await setAssistCallType(id, ctx.orgId, command.callType, "user");
    if (result && !result.ok && result.code === "meeting_ended") {
      return meetingEnded("This call has ended");
    }
    if (!result?.ok) return NextResponse.json({ error: "Not found" }, { status: 404 });
    publishAssistChange(ctx.orgId, id);
    return response(result.state, await listAssistCards(id, ctx.orgId));
  }

  if (command.type === "help") {
    // The help lane publishes its own card; a miss changes nothing anyone sees.
    const result = await requestAssistHelp(id, ctx.orgId);
    if (!result.ok) {
      if (result.code === "meeting_ended") return meetingEnded("This call has ended");
      if (result.code === "not_found") return NextResponse.json({ error: "Not found" }, { status: 404 });
      const limited = Object.hasOwn(HELP_LIMIT_MESSAGES, result.code) ? HELP_LIMIT_MESSAGES[result.code] : null;
      if (limited) return NextResponse.json({ error: limited, code: result.code }, { status: 429 });
      return NextResponse.json(
        { error: "Couldn’t get help right now", code: result.code },
        { status: 502 },
      );
    }
    const state = await getAssistState(id, ctx.orgId);
    if (!state) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return response(state, await listAssistCards(id, ctx.orgId), {
      help: { card: result.card ? projectCards([result.card])[0] : null, reason: result.reason },
    });
  }

  const card = await actOnAssistCard(id, ctx.orgId, command.cardId, command.action, ctx.userId);
  if (!card) return NextResponse.json({ error: "Card not found" }, { status: 404 });
  publishAssistChange(ctx.orgId, id);
  const state = await getAssistState(id, ctx.orgId);
  if (!state) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return response(state, await listAssistCards(id, ctx.orgId));
}
