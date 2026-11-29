/**
 * The meeting routes' rules, moved out of the route files so the web app and
 * the MCP tools run the same code (packages/shared/src/mcp/AGENTS.md, "Everything
 * a screen does, a tool does"). Each takes the caller's session and the request
 * the route received, and answers with the route's own response; the route file
 * only resolves the session and the meeting id, and an MCP tool builds the same
 * request (`routeRequest` in lib/mcp-kit.ts) and reads the same answer.
 */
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
import { priorMeetings } from "./meeting-history";
import { normalizeSharedWith, notifyNewShares } from "./meeting-shares";
import { notifyShared } from "./notifications";
import { withAiPrincipal } from "./playground-limits";
import { applySummaryPatch, parseRedaction, removeNotesLine, removeSummaryPart } from "./redact";
import { domainOf } from "./tenancy";
import { isActive, visibilityOf, type AskTurn, type InvitedAttendee, type Meeting } from "./types";
const RESPONSE_STATUSES = new Set<InvitedAttendee["responseStatus"]>([
  "accepted",
  "declined",
  "tentative",
  "needsAction",
]);

/**
 * Coerce a wire-shape `invitedAttendees` payload into a safe, hydrated
 * `InvitedAttendee[]`. Drops malformed items (matches the calendar-dispatch
 * path in `app/api/bots/route.ts`) rather than rejecting the whole request.
 *
 * Trust boundary: the patch's `isOrgMember` is never read: accepting the
 * client's value would let anyone flip an external attendee to "in-org" and
 * abuse the visual accent. An address already on the meeting keeps the flag
 * stored for it when that is a real boolean (calendar sync sets it from the
 * connection owner's domain, so an editor from another allowed domain echoing
 * the list must not re-judge it; a meeting created by POST /api/bots stores
 * the dispatching client's flag as sent). A legacy string or 0/1 value, and
 * an address new in the patch, is computed from the caller's own domain.
 * `userId` + `image` are rehydrated from the users table so a client can't
 * spoof them either.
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
    // 254 is the SMTP-imposed upper bound; caps a runaway paste.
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
      // Server-held or computed here: client-set true is a trust-signal spoof.
      isOrgMember: stored.get(email) ?? isOrgEmail(email, ownDomain),
    });
  }
  const users = await getUsersByEmails(cleaned.map((a) => a.email), orgId);
  return hydrateAttendeesFromUsers(cleaned, users);
}

/**
 * Patch user-editable fields: title, rawNotes, summary (action-item ticks
 * only — see `applySummaryPatch`), speakerNames, visibility,
 * invitedAttendees, autoJoinOverride.
 *
 * `invitedAttendees` runs through `normalizeAttendeesFromPatch` so the client
 * can't spoof `isOrgMember` or inject stale userId/image values — see that
 * helper for the trust boundary.
 *
 * `autoJoinOverride` (the calendar popover's "Record this meeting" switch) is
 * owner-only, like visibility, and only accepted while the meeting is still
 * `upcoming` — the bot has either already been dispatched with whatever
 * decision was in effect, or the call is over, so overriding a live/done
 * meeting would silently do nothing. `null` clears the override (falls back
 * to the owner's connection-level rule); any other non-"join"/"skip" value
 * is rejected.
 */
export async function patchMeetingRoute(ctx: SessionCtx, req: Request, id: string): Promise<Response> {
  const existing = await getMeeting(id, ctx.orgId, ctx.userId, ctx.email, ctx.role);
  if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const patch = (await req.json()) as Partial<Meeting>;
  // Visibility (the share-with-org / make-private toggle) is owner-only.
  const isOwner = existing.createdBy === ctx.userId;
  // Gate the CHANGE, not the key: autosave echoes the current visibility back.
  if (
    "visibility" in patch &&
    !isOwner &&
    isVisibility(patch.visibility) &&
    visibilityOf(existing) !== patch.visibility
  ) {
    return NextResponse.json({ error: "Only the owner can change visibility" }, { status: 403 });
  }
  // Title and notes are the owner's. Compared to the stored value so an
  // unchanged autosave echo from a viewer still passes; speakerNames stays open
  // because renaming speakers is shared work.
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

  // Archive is owner-only, like delete: it takes the meeting off everyone's
  // list, not just the caller's. Admins included, and a meeting with no owner
  // stays manageable by whoever can see it (see `canManageMeeting`).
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
    // Invitees fold into the read predicate (lib/db.ts visibleTo) exactly like
    // per-person shares, so who is on the list is owner-managed too. Gate the
    // CHANGE of the email set, not the key: autosave echoes the list back.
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

  // Per-person shares are owner-managed, like visibility. Gate the CHANGE (not
  // the key's presence): the autosave path may echo the current list back, and
  // a non-owner editing notes must not start 403ing. A share grants VIEW only —
  // it folds into the visibility predicate exactly as an invitee does.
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
    // Only genuinely NEW addresses get told below — the autosave path echoes
    // the current list back on every save, and an echo must never email
    // anybody. The sharer's own address never counts as news either.
    const before = new Set((existing.sharedWith ?? []).map((e) => e.toLowerCase()));
    addedShares = next.filter((e) => !before.has(e) && e !== ctx.email.toLowerCase());
  }

  // Merge onto a FRESH read, not the snapshot the gates ran against. The gap
  // between the first read and this write spans a JSON parse and a users-table
  // lookup — long enough for the dispatch sweep to flip status/botId. Writing
  // `...existing` back would revert that flip (stale `status: "upcoming"` +
  // `botId: null` over a live dispatch → double-dispatch next tick). Server-owned
  // fields (status, botId, id, orgId, createdBy, source, calendarEventId,
  // startedAt) are never in the spread below — the client allowlist is explicit —
  // so re-reading here is what keeps them current. Not a full CAS, but it
  // shrinks the lost-update window from "whole request" to the final write.
  const fresh = (await getMeeting(id, ctx.orgId, ctx.userId, ctx.email, ctx.role)) ?? existing;
  // Stamp provenance on the CHANGE, not on the key's mere presence: the
  // autosave path (app/page.tsx scheduleSave) echoes the current visibility
  // back on every keystroke-debounced note save. Stamping there would relabel
  // an auto-shared meeting as a user decision the first time anyone edits a
  // note, and quietly destroy the only signal that says whether people keep
  // undoing their own auto-share rule.
  const visibilityChanged =
    isVisibility(patch.visibility) && visibilityOf(fresh) !== patch.visibility;
  const updated: Meeting = {
    ...fresh,
    ...(typeof patch.title === "string" ? { title: patch.title } : {}),
    ...(typeof patch.rawNotes === "string" ? { rawNotes: patch.rawNotes } : {}),
    // Only action-item ticks: any tab's autosave echoes a whole summary, and a
    // stale one must not restore what the owner removed (lib/redact.ts).
    ...("summary" in patch ? { summary: applySummaryPatch(fresh.summary, patch.summary) } : {}),
    ...("speakerNames" in patch ? { speakerNames: patch.speakerNames } : {}),
    ...(isVisibility(patch.visibility) ? { visibility: patch.visibility } : {}),
    // A person moved this meeting after the fact — recorded only when the
    // effective visibility actually moves (see `visibilityChanged`).
    ...(visibilityChanged ? { visibilitySource: "user" as const } : {}),
    ...(invitedAttendees !== undefined ? { invitedAttendees } : {}),
    ...(sharedWith !== undefined ? { sharedWith } : {}),
    // Server-stamped; re-archiving keeps the original time.
    ...(typeof archived === "boolean"
      ? { archivedAt: archived ? (fresh.archivedAt ?? new Date().toISOString()) : undefined }
      : {}),
    ...(typeof patch.shareNudgeDismissedAt === "string"
      ? { shareNudgeDismissedAt: patch.shareNudgeDismissedAt }
      : {}),
    // Explicit `undefined` (not omitting the key) so JSON.stringify drops the
    // field entirely on a null-clear — a stored `undefined` is indistinguishable
    // from "never set", which is exactly "follow the owner's rule".
    ...("autoJoinOverride" in patch
      ? { autoJoinOverride: patch.autoJoinOverride === null ? undefined : patch.autoJoinOverride }
      : {}),
  };
  await upsertMeeting(updated);
  // A share with the org, a withdrawal or a rename reaches a CRM that holds
  // the meeting (lib/crm-notify.ts decides which). Best-effort, like the push.
  void notifyCrmUpdated(fresh, updated).catch((e) => {
    console.error(`[crm-notify] update push threw for meeting=${id}: ${e instanceof Error ? e.message : "failed"}`);
  });
  // Push so another viewer of this org-visible meeting (or the same user in a
  // second tab) sees the edit live. The client refetches through the authz'd
  // GET, so a private meeting only ever reaches its owner.
  publish(ctx.orgId, { topic: "meeting", id });

  // Tell the people who were just shared in. A grant used to be silent: the
  // address gained access and nobody knew unless the owner also messaged them
  // themselves. Best-effort by construction — the grant is already saved, so
  // an email failure must never undo or 500 it — and it spends the sharer's
  // own send budget, the same rate limit the copy-sender uses.
  // The bell of each new address that is a person here (lib/notifications.ts),
  // whether or not this install sends mail. Best-effort like the email.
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
 * Remove part of a meeting for good (beta): transcript lines, a line of the AI
 * notes, or one part of the summary. Owner only, like delete — the same
 * `canManageMeeting`, so an admin cannot rewrite someone else's record.
 *
 * Refused while the bot is live, and while an Enhance is queued or running:
 * either can write back what was just removed. A removed transcript line is
 * also tombstoned by id, so a late redelivery after the call cannot restore it.
 *
 * The removed text is really gone, not hidden: the row is deleted or
 * rewritten, and its search entries go with it (they are generated columns on
 * the same row). `scrubDeletedContent` then starts a best-effort VACUUM in the
 * background, so the dead row versions stop being readable through the
 * database; it does not block the response and never fails it (lib/db.ts
 * reclaimDeleted says what it does not reach).
 */
export async function redactMeetingRoute(ctx: SessionCtx, req: Request, id: string): Promise<Response> {
  const meeting = await getMeeting(id, ctx.orgId, ctx.userId, ctx.email, ctx.role);
  if (!meeting) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (!canManageMeeting(meeting, ctx.userId)) {
    return NextResponse.json({ error: "Only the owner can remove parts of this meeting" }, { status: 403 });
  }
  if (isActive(meeting.status)) {
    return NextResponse.json({ error: "Wait until the call has ended" }, { status: 409 });
  }
  // A queued or running Enhance writes notes and summary back from its own
  // earlier read, which would silently restore a line removed in between.
  const enhancing = meeting.enhancement?.state;
  if (enhancing === "queued" || enhancing === "running") {
    return NextResponse.json({ error: "Wait until Enhance has finished" }, { status: 409 });
  }

  const edit = parseRedaction(await req.json().catch(() => null));
  if (!edit) return NextResponse.json({ error: "Bad request" }, { status: 400 });
  // A CRM that holds this meeting holds its transcript and summary too: push
  // the meeting as it is now so a receiver that keeps the latest push replaces
  // its copy (AcmeCRM does; Fennec keeps the first). Queued, not awaited
  // past the queue write. A stale answer pushes as well: a retry after a failure
  // past the removal finds nothing left to remove, and the push the first
  // attempt never reached would otherwise be lost (unchanged content is a no-op
  // downstream). The AI notes are not in the event, so removing a line of them
  // pushes nothing: the push would be the copy the CRM already holds.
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
    // Agent Assist cards keep a verbatim transcript quote (and a headline that
    // may echo it). Scrubbed for the whole meeting — see scrubAssistCardText
    // for why not per line — and on a stale retry too, so a scrub that failed
    // after an earlier delete is completed rather than lost. Lazy: a meeting
    // redaction never loads the feature unless it runs; the store no-ops when
    // the feature's table does not exist, and is not flag-gated on purpose.
    const { scrubAssistCardText } = await import("../features/sidecar/agent-assist/server/store");
    const cards = await scrubAssistCardText(meeting.id, ctx.orgId);
    // Sidecar's own state copies transcript lines verbatim (evidence quotes,
    // the local heuristic's card bodies, drafts built from them). Precise by
    // segment id, driven by the redaction tombstones — see
    // scrubSidecarRedactedText. Same lazy, unflagged, retry-safe contract.
    const { scrubSidecarRedactedText } = await import("../features/sidecar/server/store");
    const sidecar = await scrubSidecarRedactedText(meeting.id, ctx.orgId);
    if (cards + sidecar > 0) scrubDeletedContent();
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
 * The meeting's transcript-corrections layer (ARC-162): the names and terms
 * the local LLM pass fixed after the call, kept apart from the transcript
 * itself (lib/corrections-store.ts). The raw transcript keeps what was heard;
 * these rows are the undoable view of it.
 *
 * Same visibility rule as the transcript read: anyone who can see the meeting
 * sees its corrections (GET), and only the owner changes them (POST undo),
 * like removing parts. A viewer reads `status` and `undoneAt` so the page can
 * show why a word changed, and that it was put back.
 *
 * With the feature off the read is empty rather than an error: the pass never
 * ran, so there is nothing to show and nothing to 500 over.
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
        // Per-viewer and time-sensitive, like the transcript window beside it.
        "Cache-Control": "private, no-store",
      },
    },
  );
}

/** Undo one correction: `{ correctionId }`. Flips `applied` to `undone`; the word goes back to what was heard. */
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

/**
 * Start/stop the in-call screen recorder — the UI's record button. Body:
 * `{ recording: "start" | "stop" }`. The bot must be live (has a botId and an
 * active status); the actual mp4 + the "recording"/"in_call" status flip come
 * back over the webhook, so on success we just push a realtime nudge and return
 * the bot-service's note.
 */
export async function recordingControlRoute(ctx: SessionCtx, req: Request, id: string): Promise<Response> {
  // Visibility before the body, as on every meeting route: an unseen meeting
  // is one answer, whatever was sent.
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
  if (!meeting.botId || !isActive(meeting.status)) {
    return NextResponse.json(
      { error: "The bot isn't in the call, so there's nothing to record." },
      { status: 409 },
    );
  }

  const result = await controlRecording(meeting.botId, action, meeting.botOrigin);
  if (!result.ok) {
    // A no-op (e.g. "start" while already recording) or a not-in-call-yet 409.
    return NextResponse.json({ error: result.note, state: result.state }, { status: 409 });
  }
  // The recorder flipped status (recording ↔ in_call) and the bot-service will
  // webhook the authoritative row; nudge open clients so the badge/button
  // update without waiting on the poll.
  publish(ctx.orgId, { topic: "meeting", id });
  return NextResponse.json({ ok: true, note: result.note, state: result.state });
}

/**
 * Answer a question about a meeting from its transcript, recap, notes, series
 * history, and the chat so far. POST { question, history? }.
 *
 * Replies as a `text/plain` body, one flush (Codefox Admin's gateway does not
 * stream), which the client reads as a stream. Errors keep the JSON shape; the
 * client branches on content-type.
 *
 * Off while the install hands questions to another chat (`ASSISTANT_CHAT_URL`,
 * lib/assistant.ts): one assistant, one chat, so the in-app one stops answering
 * rather than staying reachable by a stale tab or a script.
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
      // Trust-boundary clamp: only well-shaped turns, bounded count and size.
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
    /* no body */
  }
  if (!question || !question.trim()) {
    return NextResponse.json({ error: "A question is required" }, { status: 400 });
  }
  const q = question.trim();

  let prior;
  try {
    // As the asker, not the owner: a colleague's Ask must not read recaps of
    // the owner's earlier meetings that the colleague cannot open.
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
        // askMeeting never throws (it degrades to a heuristic), so this
        // try/catch is belt-and-braces for the stream plumbing itself.
        // Charged to the asker's workspace on the playground, and metered on the asker in Admin (lib/playground-limits.ts).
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
