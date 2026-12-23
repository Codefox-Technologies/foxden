/** The web app and the MCP tools run the same code here. */
import { NextResponse } from "next/server";
import { isVisibility } from "@codefox/shared/access";
import {
  canViewMeetingById,
  deleteTranscriptSegments,
  getMeeting,
  getUsersByEmails,
  scrubDeletedContent,
  upsertMeeting,
} from "./db";
import type { SessionCtx } from "./auth";
import { canManageMeeting } from "./access-ui";
import { arabicEnabled } from "./arabic";
import { ARABIC_NO_AUDIO, ARABIC_OFF, canRedoInArabic } from "./arabic-core";
import { askMeeting } from "./anthropic";
import { config } from "./app-config";
import { resolveAssistant } from "./assistant";
import { hydrateAttendeesFromUsers, isOrgEmail } from "./attendees";
import { ORGANIZER_MUST_AGREE_NOTE, isInternalCall, organizerMustAgree } from "./auto-join";
import { activeProvider, controlRecording } from "./bot";
import { correctionLlmConfig } from "./corrections-config";
import { appliedCorrections, listCorrections, undoCorrection } from "./corrections-store";
import { notifyCrmRedacted, notifyCrmUpdated } from "./crm-notify";
import { checkRateLimit, emailConfigured } from "./email";
import { publish } from "./live";
import { scrubRetiredSidecar } from "./retired-sidecar";
import { priorMeetings } from "./meeting-history";
import { normalizeSharedWith, notifyNewShares } from "./meeting-shares";
import { notifyShared } from "./notifications";
import { withAiPrincipal } from "./playground-limits";
import { applySummaryPatch, parseRedaction, removeNotesLine, removeSummaryPart } from "./redact";
import { enqueueArabicPass } from "./retranscribe-queue";
import { domainOf } from "./tenancy";
import { TAB_NO_BOT } from "./tab-capture/words";
import { isActive, visibilityOf, type AskTurn, type InvitedAttendee, type Meeting } from "./types";
const RESPONSE_STATUSES = new Set<InvitedAttendee["responseStatus"]>([
  "accepted",
  "declined",
  "tentative",
  "needsAction",
]);

/**
 * Drops malformed items instead of rejecting the request. The patch's `isOrgMember` is never trusted: the
 * stored flag is kept for an address already on the meeting, and a new one is computed from the caller's own
 * domain. `userId` and `image` come from the users table.
 */
async function normalizeAttendeesFromPatch(
  raw: unknown,
  ownDomain: string,
  existing: InvitedAttendee[] | undefined,
  orgId: string,
): Promise<InvitedAttendee[] | undefined> {
  if (!Array.isArray(raw)) return undefined;
  const stored = new Map(
    (existing ?? []).flatMap((a): [string, boolean][] =>
      typeof a.isOrgMember === "boolean" ? [[a.email.trim().toLowerCase(), a.isOrgMember]] : [],
    ),
  );
  const seen = new Set<string>();
  const cleaned: InvitedAttendee[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const a = item as Record<string, unknown>;
    if (typeof a.email !== "string" || !a.email.includes("@")) continue;
    const email = a.email.trim().toLowerCase();
    // 254 is SMTP's limit.
    if (email.length > 254 || seen.has(email)) continue;
    seen.add(email);
    const status =
      typeof a.responseStatus === "string" &&
      RESPONSE_STATUSES.has(a.responseStatus as InvitedAttendee["responseStatus"])
        ? (a.responseStatus as InvitedAttendee["responseStatus"])
        : "needsAction";
    const displayName =
      typeof a.displayName === "string" && a.displayName.trim()
        ? a.displayName.trim().slice(0, 200)
        : undefined;
    cleaned.push({
      email,
      displayName,
      responseStatus: status,
      // Never the client's value.
      isOrgMember: stored.get(email) ?? isOrgEmail(email, ownDomain),
    });
  }
  const users = await getUsersByEmails(cleaned.map((a) => a.email), orgId);
  return hydrateAttendeesFromUsers(cleaned, users);
}

/**
 * `summary` takes action-item ticks only, and `invitedAttendees` goes through `normalizeAttendeesFromPatch`.
 * `autoJoinOverride` is the owner's and only while the meeting is `upcoming`: later it would silently do
 * nothing. `null` clears it.
 */
export async function patchMeetingRoute(ctx: SessionCtx, req: Request, id: string): Promise<Response> {
  const existing = await getMeeting(id, ctx.orgId, ctx.userId, ctx.email, ctx.role);
  if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const patch = (await req.json()) as Partial<Meeting>;
  // Visibility is the owner's only.
  const isOwner = existing.createdBy === ctx.userId;
  // Refuse the change, not the key: the autosave echoes the current value back.
  if (
    "visibility" in patch &&
    !isOwner &&
    isVisibility(patch.visibility) &&
    visibilityOf(existing) !== patch.visibility
  ) {
    return NextResponse.json({ error: "Only the owner can change visibility" }, { status: 403 });
  }
  // The owner's, compared with the stored value so a viewer's unchanged echo passes. speakerNames stays open:
  // renaming speakers is shared work.
  if (
    !canManageMeeting(existing, ctx.userId) &&
    ((typeof patch.title === "string" && patch.title !== existing.title) ||
      (typeof patch.rawNotes === "string" && patch.rawNotes !== (existing.rawNotes ?? "")))
  ) {
    return NextResponse.json(
      { error: "Only the owner can edit this meeting's notes and title" },
      { status: 403 }
    );
  }

  if ("autoJoinOverride" in patch) {
    const raw = patch.autoJoinOverride;
    if (raw !== "join" && raw !== "skip" && raw !== null) {
      return NextResponse.json(
        { error: 'autoJoinOverride must be "join", "skip", or null' },
        { status: 400 }
      );
    }
    if (!isOwner) {
      return NextResponse.json(
        { error: "Only the owner can override auto-join for this meeting" },
        { status: 403 }
      );
    }
    if (raw === "join" && organizerMustAgree({ internal: isInternalCall(existing), organizerSelf: existing.organizerSelf })) {
      return NextResponse.json({ error: ORGANIZER_MUST_AGREE_NOTE }, { status: 403 });
    }
    if (existing.status !== "upcoming") {
      return NextResponse.json(
        { error: "Auto-join can only be overridden while the meeting is upcoming" },
        { status: 409 }
      );
    }
  }

  // The owner's only, admins included, because it takes the meeting off everyone's list. A meeting with no owner
  // is managed by whoever can see it (`canManageMeeting`).
  const archived = (patch as { archived?: unknown }).archived;
  if (archived !== undefined) {
    if (typeof archived !== "boolean") {
      return NextResponse.json({ error: "archived must be a boolean" }, { status: 400 });
    }
    if (!canManageMeeting(existing, ctx.userId)) {
      return NextResponse.json(
        { error: "Only the owner can archive this meeting" },
        { status: 403 }
      );
    }
  }

  let invitedAttendees: InvitedAttendee[] | undefined;
  if ("invitedAttendees" in patch) {
    const ownDomain = ctx.email ? domainOf(ctx.email) : "";
    invitedAttendees = await normalizeAttendeesFromPatch(
      patch.invitedAttendees,
      ownDomain,
      existing.invitedAttendees,
      ctx.orgId,
    );
    // An invitee may read the meeting (lib/db.ts visibleTo), so the list is the owner's. Refuse a change of the
    // emails, not the key: the autosave echoes the list.
    const emails = (list: InvitedAttendee[] | undefined) =>
      JSON.stringify([...new Set((list ?? []).map((a) => a.email.trim().toLowerCase()))].sort());
    if (
      invitedAttendees !== undefined &&
      !isOwner &&
      emails(invitedAttendees) !== emails(existing.invitedAttendees)
    ) {
      return NextResponse.json(
        { error: "Only the owner can change who is invited" },
        { status: 403 }
      );
    }
  }

  // The owner's, like visibility. Refuse the change, not the key. A share grants viewing only.
  let sharedWith: string[] | undefined;
  let addedShares: string[] = [];
  if ("sharedWith" in patch) {
    const next = normalizeSharedWith(patch.sharedWith);
    const changed =
      JSON.stringify([...(existing.sharedWith ?? [])].sort()) !== JSON.stringify([...next].sort());
    if (!isOwner && changed) {
      return NextResponse.json(
        { error: "Only the owner can change who this is shared with" },
        { status: 403 }
      );
    }
    sharedWith = next;
    // Only new addresses are told: the autosave echoes the list on every save, and an echo must never email
    // anybody.
    const before = new Set((existing.sharedWith ?? []).map((e) => e.toLowerCase()));
    addedShares = next.filter((e) => !before.has(e) && e !== ctx.email.toLowerCase());
  }

  // Merged onto a fresh read: writing the first one back could undo a dispatch that landed in between and send a
  // second bot. Fields the server owns are never in the spread.
  const fresh = (await getMeeting(id, ctx.orgId, ctx.userId, ctx.email, ctx.role)) ?? existing;
  // Only on a real change: the autosave echoes the visibility, and stamping that would relabel an auto-shared
  // meeting as a person's decision.
  const visibilityChanged =
    isVisibility(patch.visibility) && visibilityOf(fresh) !== patch.visibility;
  const updated: Meeting = {
    ...fresh,
    ...(typeof patch.title === "string" ? { title: patch.title } : {}),
    ...(typeof patch.rawNotes === "string" ? { rawNotes: patch.rawNotes } : {}),
    // A stale autosave must not restore what the owner removed.
    ...("summary" in patch ? { summary: applySummaryPatch(fresh.summary, patch.summary) } : {}),
    ...("speakerNames" in patch ? { speakerNames: patch.speakerNames } : {}),
    ...(isVisibility(patch.visibility) ? { visibility: patch.visibility } : {}),
    // Only when the effective visibility moves.
    ...(visibilityChanged ? { visibilitySource: "user" as const } : {}),
    ...(invitedAttendees !== undefined ? { invitedAttendees } : {}),
    ...(sharedWith !== undefined ? { sharedWith } : {}),
    // Archiving again keeps the original time.
    ...(typeof archived === "boolean"
      ? { archivedAt: archived ? (fresh.archivedAt ?? new Date().toISOString()) : undefined }
      : {}),
    // Explicit `undefined`, so JSON drops the field: "follow the owner's rule".
    ...("autoJoinOverride" in patch
      ? { autoJoinOverride: patch.autoJoinOverride === null ? undefined : patch.autoJoinOverride }
      : {}),
  };
  await upsertMeeting(updated);
  // Best effort; lib/crm-notify.ts decides what a CRM hears.
  void notifyCrmUpdated(fresh, updated).catch((e) => {
    console.error(`[crm-notify] update push threw for meeting=${id}: ${e instanceof Error ? e.message : "failed"}`);
  });
  // The client reads again through the authorized GET, so a private meeting only reaches its owner.
  publish(ctx.orgId, { topic: "meeting", id });

  // Best effort: the grant is saved, so a failed email must never undo it. It spends the sharer's own send
  // limit.
  if (addedShares.length > 0) void notifyShared(updated, addedShares, ctx);
  if (addedShares.length > 0 && emailConfigured() && checkRateLimit(ctx.userId).ok) {
    void notifyNewShares(updated, addedShares, ctx).catch((e) => {
      console.error(
        `[share-notify] send threw for meeting=${id}: ${e instanceof Error ? e.message : "failed"}`,
      );
    });
  }

  return NextResponse.json({ meeting: updated });
}

/**
 * The owner only: an admin cannot rewrite someone else's record. Refused while the bot is live or an Enhance
 * is queued or running, because either can write the removed text back. A removed line leaves a tombstone, so
 * a late redelivery cannot restore it. The text is deleted, not hidden, and a VACUUM follows in the
 * background.
 */
/**
 * From the audio kept for a day after the call. The owner only: it replaces the transcript and the notes for
 * everyone.
 */
export async function arabicTranscriptRoute(ctx: SessionCtx, id: string): Promise<Response> {
  const meeting = await getMeeting(id, ctx.orgId, ctx.userId, ctx.email, ctx.role);
  if (!meeting) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (!arabicEnabled()) return NextResponse.json({ error: ARABIC_OFF, code: "arabic_off" }, { status: 409 });
  if (!canManageMeeting(meeting, ctx.userId)) {
    return NextResponse.json(
      { error: "Only the owner can write this transcript again in Arabic: it replaces the transcript and notes for everyone." },
      { status: 403 },
    );
  }
  if (isActive(meeting.status)) return NextResponse.json({ error: "Wait until the call has ended" }, { status: 409 });
  const writing = meeting.retranscribe?.state;
  if (writing === "queued" || writing === "running") {
    return NextResponse.json({ error: "The transcript is already being written. Wait until it has finished." }, { status: 409 });
  }
  // An Enhance in flight would race it.
  const enhancing = meeting.enhancement?.state;
  if (enhancing === "queued" || enhancing === "running") {
    return NextResponse.json({ error: "Wait until Enhance has finished" }, { status: 409 });
  }
  if (!canRedoInArabic(meeting)) return NextResponse.json({ error: ARABIC_NO_AUDIO, code: "no_audio" }, { status: 409 });
  const queued = await enqueueArabicPass(id);
  if (!queued) return NextResponse.json({ error: ARABIC_NO_AUDIO, code: "no_audio" }, { status: 409 });
  return NextResponse.json({ meeting: queued });
}

export async function redactMeetingRoute(ctx: SessionCtx, req: Request, id: string): Promise<Response> {
  const meeting = await getMeeting(id, ctx.orgId, ctx.userId, ctx.email, ctx.role);
  if (!meeting) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (!canManageMeeting(meeting, ctx.userId)) {
    return NextResponse.json({ error: "Only the owner can remove parts of this meeting" }, { status: 403 });
  }
  if (isActive(meeting.status)) {
    return NextResponse.json({ error: "Wait until the call has ended" }, { status: 409 });
  }
  // It writes from its own earlier read and would restore the removed line.
  const enhancing = meeting.enhancement?.state;
  if (enhancing === "queued" || enhancing === "running") {
    return NextResponse.json({ error: "Wait until Enhance has finished" }, { status: 409 });
  }

  const edit = parseRedaction(await req.json().catch(() => null));
  if (!edit) return NextResponse.json({ error: "Bad request" }, { status: 400 });
  // Pushed again so a receiver that keeps the latest copy loses the text too. A stale answer pushes as well,
  // because a first attempt may have failed after the removal. The AI notes are not in the event, so a line of
  // them pushes nothing.
  const pushes = edit.target !== "notes";
  const pushToCrm = async () => {
    const current = await getMeeting(id, ctx.orgId, ctx.userId, ctx.email, ctx.role);
    if (current && pushes) {
      void notifyCrmRedacted(current).catch((e) => {
        console.error(`[crm-notify] redaction push threw for meeting=${id}: ${e instanceof Error ? e.message : "failed"}`);
      });
    }
    return current;
  };
  const stale = async () => {
    await pushToCrm();
    return NextResponse.json({ error: "That part has changed since you loaded it. Refresh and try again." }, { status: 409 });
  };

  if (edit.target === "transcript") {
    const removed = await deleteTranscriptSegments(meeting.id, edit.segIds);
    // A box that ran the retired in-call helper still holds copies. Also on a stale retry, so a scrub that failed
    // is finished.
    if ((await scrubRetiredSidecar(meeting.id, ctx.orgId)) > 0) scrubDeletedContent();
    if (removed === 0) return stale();
  } else if (edit.target === "notes") {
    const next = meeting.enhancedNotes ? removeNotesLine(meeting.enhancedNotes, edit.line, edit.text) : null;
    if (next === null) return stale();
    await upsertMeeting({ ...meeting, enhancedNotes: next, notesRedactedAt: new Date().toISOString() });
    scrubDeletedContent();
  } else {
    const next = meeting.summary ? removeSummaryPart(meeting.summary, edit) : null;
    if (next === null) return stale();
    await upsertMeeting({ ...meeting, summary: next, notesRedactedAt: new Date().toISOString() });
    scrubDeletedContent();
  }

  publish(ctx.orgId, { topic: "meeting", id });
  const updated = await pushToCrm();
  return NextResponse.json({ meeting: updated });
}

/**
 * Anyone who can see the meeting reads its corrections; only the owner undoes them. Empty, not an error, while
 * the feature is off.
 */
export async function getCorrectionsRoute(ctx: SessionCtx, id: string): Promise<Response> {
  if (!(await canViewMeetingById(id, ctx.orgId, ctx.userId, ctx.email, ctx.role))) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const enabled = correctionLlmConfig() !== null;
  if (!enabled) return NextResponse.json({ enabled: false, corrections: [] });
  return NextResponse.json(
    { enabled: true, corrections: await listCorrections(id) },
    {
      headers: {
        // Per viewer.
        "Cache-Control": "private, no-store",
      },
    },
  );
}

export async function undoCorrectionRoute(ctx: SessionCtx, req: Request, id: string): Promise<Response> {
  const meeting = await getMeeting(id, ctx.orgId, ctx.userId, ctx.email, ctx.role);
  if (!meeting) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (!canManageMeeting(meeting, ctx.userId)) {
    return NextResponse.json({ error: "Only the owner can undo corrections" }, { status: 403 });
  }
  if (!correctionLlmConfig()) {
    return NextResponse.json({ error: "Transcript corrections are disabled" }, { status: 400 });
  }
  const body = (await req.json().catch(() => null)) as { correctionId?: unknown } | null;
  const correctionId = typeof body?.correctionId === "string" ? body.correctionId : "";
  if (!correctionId) return NextResponse.json({ error: "Send correctionId" }, { status: 400 });
  const undone = await undoCorrection(id, correctionId);
  if (!undone) return NextResponse.json({ error: "No such applied correction" }, { status: 404 });
  return NextResponse.json({ correction: undone, applied: await appliedCorrections(id) });
}

/** The bot must be live. The mp4 and the status come back over the webhook. */
export async function recordingControlRoute(ctx: SessionCtx, req: Request, id: string): Promise<Response> {
  // Visibility before the body: an unseen meeting gives one answer, whatever was sent.
  const meeting = await getMeeting(id, ctx.orgId, ctx.userId, ctx.email, ctx.role);
  if (!meeting) return NextResponse.json({ error: "Not found" }, { status: 404 });

  let action: unknown;
  try {
    action = (await req.json())?.recording;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  if (action !== "start" && action !== "stop") {
    return NextResponse.json({ error: 'recording must be "start" or "stop"' }, { status: 400 });
  }

  if (activeProvider() === "simulated") {
    return NextResponse.json(
      { error: "No bot service is configured: this meeting is a demo." },
      { status: 400 },
    );
  }
  if (meeting.source === "tab") return NextResponse.json({ error: TAB_NO_BOT }, { status: 409 });
  if (!meeting.botId || !isActive(meeting.status)) {
    return NextResponse.json(
      { error: "The bot isn't in the call, so there's nothing to record." },
      { status: 409 },
    );
  }

  const result = await controlRecording(meeting.botId, action, meeting.botOrigin);
  if (!result.ok) {
    // Nothing to change, or not in the call yet.
    return NextResponse.json({ error: result.note, state: result.state }, { status: 409 });
  }
  // The webhook writes the row; this only nudges open clients.
  publish(ctx.orgId, { topic: "meeting", id });
  return NextResponse.json({ ok: true, note: result.note, state: result.state });
}

/**
 * `text/plain` on success, JSON on an error: the client branches on content-type. Off while
 * `ASSISTANT_CHAT_URL` is set, so a stale tab or a script cannot reach it either.
 */
export async function askMeetingRoute(ctx: SessionCtx, req: Request, id: string): Promise<Response> {
  const assistant = resolveAssistant(config);
  if (assistant.chatUrl) {
    return NextResponse.json(
      { error: `Questions about meetings are asked in ${assistant.name ?? "the assistant"}, not here.` },
      { status: 404 },
    );
  }
  const meeting = await getMeeting(id, ctx.orgId, ctx.userId, ctx.email, ctx.role);
  if (!meeting) return NextResponse.json({ error: "Not found" }, { status: 404 });

  let question: string | undefined;
  let history: AskTurn[] = [];
  try {
    const body = await req.json();
    question = body?.question;
    if (Array.isArray(body?.history)) {
      // Only well-shaped turns, bounded in count and size.
      history = (body.history as unknown[])
        .filter(
          (t): t is AskTurn =>
            !!t &&
            typeof t === "object" &&
            ((t as AskTurn).role === "user" || (t as AskTurn).role === "assistant") &&
            typeof (t as AskTurn).content === "string",
        )
        .slice(-12)
        .map((t) => ({ role: t.role, content: t.content.slice(0, 4000) }));
    }
  } catch {
  }
  if (!question || !question.trim()) {
    return NextResponse.json({ error: "A question is required" }, { status: 400 });
  }
  const q = question.trim();

  let prior;
  try {
    // As the asker, not the owner: they must not read recaps of meetings they cannot open.
    prior = await priorMeetings(meeting, { viewer: ctx });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Couldn't answer that" },
      { status: 502 }
    );
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        // Charged to the asker's workspace on the playground, and metered on the asker in Admin.
        const answer = await withAiPrincipal(ctx.orgId, () =>
          askMeeting(q, meeting.title, meeting.transcript, meeting.invitedAttendees, prior, {
            history,
            notes: meeting.enhancedNotes,
            summary: meeting.summary,
            speakerNames: meeting.speakerNames,
          }),
          ctx.userId,
        );
        controller.enqueue(encoder.encode(answer));
        controller.close();
      } catch {
        controller.enqueue(encoder.encode("Couldn't answer that."));
        controller.close();
      }
    },
  });
  return new Response(stream, {
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}
