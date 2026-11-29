import "server-only";
import { NextResponse } from "next/server";
import { getSessionCtx, type SessionCtx } from "@/lib/auth";
import { getMeetingAccessById, getMeetingRefByBotId } from "@/lib/db";
import { publish } from "@/lib/live";
import {
  enqueueSidecarArtifact,
  recoverPendingSidecars,
  requestSidecarObservation,
  requestSidecarObservationByBotId,
} from "./queue";
import { parseSidecarPostRequest } from "./core";
import { getSidecarRecord, getSidecarSession, mutateSidecarSession } from "./store";
import { isAgentAssistEnabled } from "../agent-assist/config";
import type { SidecarInsight, SidecarInsightStatus, SidecarSession } from "../types";
import type { ServerExtension } from "../../server";

export type SidecarRouteContext = { params: Promise<{ id: string }> };

function response(session: SidecarSession | null, status = 200) {
  return NextResponse.json(
    { session },
    { status, headers: { "Cache-Control": "private, no-store" } },
  );
}

function publishSidecarChange(orgId: string, meetingId: string): void {
  publish(orgId, { topic: "extension", extension: "sidecar", id: meetingId });
}

/**
 * A log-safe code for an Agent Assist failure: `error.code` or the message
 * only when code-shaped (lowercase snake_case, optionally the gateway's
 * `admin_429:daily_call_limit_exceeded` code:reason form), else the error class. Free
 * text never reaches the log — a provider or parse error message can embed
 * transcript-derived text.
 */
function assistErrorCode(error: unknown): string {
  const shaped = (value: unknown) =>
    typeof value === "string" && value.length <= 64 && /^[a-z0-9_]+(?::[a-z0-9_]+)?$/.test(value) ? value : null;
  if (!(error instanceof Error)) return "unknown";
  return (
    shaped((error as { code?: unknown }).code) ??
    shaped(error.message) ??
    (/^[A-Za-z]+$/.test(error.name) ? error.name : "Error")
  );
}

/** The meeting a bot belongs to, for a log line; never throws. */
async function meetingIdForLog(botId: string): Promise<string> {
  try {
    return (await getMeetingRefByBotId(botId))?.id ?? "unknown";
  } catch {
    return "unknown";
  }
}

function updateInsightStatus(
  session: SidecarSession,
  insightId: string,
  status: SidecarInsightStatus,
): { session: SidecarSession; found: boolean } {
  let found = false;
  const update = (items: SidecarInsight[]) =>
    items.map((insight) => {
      if (insight.id !== insightId) return insight;
      found = true;
      return { ...insight, status, updatedAt: new Date().toISOString() };
    });
  const next: SidecarSession = {
    ...session,
    now: update(session.now),
    objections: update(session.objections),
    scope: {
      ...session.scope,
      decisions: update(session.scope.decisions),
      assumptions: update(session.scope.assumptions),
      gaps: update(session.scope.gaps),
      contradictions: update(session.scope.contradictions),
    },
  };
  return { session: next, found };
}

function hasInsight(session: SidecarSession, insightId: string): boolean {
  return [
    session.now,
    session.objections,
    session.scope.decisions,
    session.scope.assumptions,
    session.scope.gaps,
    session.scope.contradictions,
  ].some((bucket) => bucket.some((insight) => insight.id === insightId));
}

/** Authorized viewers may read the shared internal console for this meeting. */
export async function getSidecarRoute(_req: Request, { params }: SidecarRouteContext, caller?: SessionCtx) {
  const ctx = caller ?? (await getSessionCtx());
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  // Resolve through Arctic's complete visibility predicate before touching
  // feature-owned state. Cross-org and private meeting ids remain opaque.
  const access = await getMeetingAccessById(id, ctx.orgId, ctx.userId, ctx.email, ctx.role);
  if (!access) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return response(await getSidecarSession(id, ctx.orgId));
}

/**
 * Owner/admin mutation entrypoint for the shared internal console. Invited
 * readers may inspect it but cannot pause another operator or spend AI budget.
 */
export async function postSidecarRoute(req: Request, { params }: SidecarRouteContext, caller?: SessionCtx) {
  const ctx = caller ?? (await getSessionCtx());
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const access = await getMeetingAccessById(id, ctx.orgId, ctx.userId, ctx.email, ctx.role);
  if (!access) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (access.createdBy !== ctx.userId && ctx.role !== "admin") {
    return NextResponse.json(
      { error: "Only the meeting owner or a manager can operate Sidecar" },
      { status: 403 },
    );
  }

  const length = Number(req.headers.get("content-length") ?? 0);
  if (Number.isFinite(length) && length > 16_384) {
    return NextResponse.json({ error: "Sidecar request is too large" }, { status: 413 });
  }
  let raw: unknown;
  try {
    const body = await req.text();
    if (body.length > 16_384) {
      return NextResponse.json({ error: "Sidecar request is too large" }, { status: 413 });
    }
    raw = JSON.parse(body);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const command = parseSidecarPostRequest(raw);
  if (!command) return NextResponse.json({ error: "Invalid Sidecar request" }, { status: 400 });

  if (command.type === "start") {
    const session = await mutateSidecarSession(
      id,
      ctx.orgId,
      (current) => ({ ...current, status: "queued", error: undefined }),
      { enabled: true, lastErrorCode: null },
    );
    if (!session) return NextResponse.json({ error: "Not found" }, { status: 404 });
    publishSidecarChange(ctx.orgId, id);
    await requestSidecarObservation(id, ctx.orgId, { force: true, immediate: true });
    return response(session);
  }

  // Opening or probing the route never opts a meeting into model processing.
  const existing = await getSidecarRecord(id, ctx.orgId);
  if (!existing?.enabled) {
    return NextResponse.json({ error: "Start Sidecar before using actions" }, { status: 409 });
  }

  if (command.type === "pause") {
    const session = await mutateSidecarSession(id, ctx.orgId, (current) => ({
      ...current,
      status: "paused",
      error: undefined,
    }));
    if (!session) return NextResponse.json({ error: "Not found" }, { status: 404 });
    publishSidecarChange(ctx.orgId, id);
    return response(session);
  }

  if (command.type === "resume" || command.type === "refresh") {
    const session = await mutateSidecarSession(id, ctx.orgId, (current) => ({
      ...current,
      status: "queued",
      error: undefined,
    }));
    if (!session) return NextResponse.json({ error: "Not found" }, { status: 404 });
    publishSidecarChange(ctx.orgId, id);
    await requestSidecarObservation(id, ctx.orgId, { force: true, immediate: true });
    return response(session);
  }

  if (command.type === "command") {
    const session = await enqueueSidecarArtifact(id, ctx.orgId, "command", {
      operatorText: command.command,
    });
    if (!session) {
      return NextResponse.json({ error: "Sidecar action unavailable" }, { status: 409 });
    }
    return response(session);
  }

  if (command.type !== "action") {
    return NextResponse.json({ error: "Invalid Sidecar lifecycle request" }, { status: 400 });
  }

  const immediateStatus: Partial<Record<typeof command.action, SidecarInsightStatus>> = {
    capture: "captured",
    mark_asked: "asked",
    mark_resolved: "resolved",
    dismiss: "dismissed",
  };
  if (command.insightId && !hasInsight(existing.session, command.insightId)) {
    return NextResponse.json({ error: "Insight not found" }, { status: 404 });
  }
  const status = immediateStatus[command.action];
  if (status && command.insightId) {
    const session = await mutateSidecarSession(id, ctx.orgId, (current) => {
      const updated = updateInsightStatus(current, command.insightId!, status);
      return updated.found ? updated.session : null;
    });
    if (!session) return NextResponse.json({ error: "Not found" }, { status: 404 });
    publishSidecarChange(ctx.orgId, id);
    return response(session);
  }

  // Remaining closed actions create drafts only. The server owns the worker
  // mapping; the request cannot select a tool, system prompt, or permission.
  const session = await enqueueSidecarArtifact(id, ctx.orgId, command.action, {
    insightId: command.insightId,
  });
  if (!session) {
    return NextResponse.json({ error: "Sidecar action unavailable" }, { status: 409 });
  }
  return response(session);
}

export const sidecarServerExtension: ServerExtension = {
  id: "sidecar",
  async onTranscriptPersisted({ botId }) {
    await requestSidecarObservationByBotId(botId);
    if (isAgentAssistEnabled()) {
      // Lazy: the fast lane's module cost stays off deployments that never arm it.
      // Contained: an assist failure (import or pass) logs its own code line
      // instead of rejecting the hook, which the dispatcher would misattribute
      // to the sidecar observer as "[extension:sidecar] onTranscriptPersisted".
      await import("../agent-assist/server/pump")
        .then(({ requestAssistPassByBotId }) => requestAssistPassByBotId(botId))
        .catch(async (error: unknown) => {
          console.warn(
            `[agent-assist] onTranscriptPersisted failed: code=${assistErrorCode(error)} meeting=${await meetingIdForLog(botId)}`,
          );
        });
    }
  },
  async onMeetingFinished({ botId }) {
    if (isAgentAssistEnabled()) {
      // Arming ends with the call: persist the disarm (the store also reads an
      // ended meeting as unarmed and refuses late cards, whatever this does).
      // Contained like the transcript hook, and first, so the observer's
      // final flush below is never held up or rejected by it.
      await import("../agent-assist/server/store")
        .then(({ disarmAssistByBotId }) => disarmAssistByBotId(botId))
        .catch(async (error: unknown) => {
          console.warn(
            `[agent-assist] onMeetingFinished disarm failed: code=${assistErrorCode(error)} meeting=${await meetingIdForLog(botId)}`,
          );
        });
    }
    await requestSidecarObservationByBotId(botId, { flush: true, immediate: true });
  },
  async onServerStart() {
    await recoverPendingSidecars();
  },
};
