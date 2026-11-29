import { VISIBILITY_ORDER } from "@codefox/shared/access";
import { getOrgSettings } from "./org-settings";
import {
  claimUpcomingDispatch,
  findKnockingBotOnLink,
  getUsersByEmails,
  releaseDispatchClaim,
  upsertMeeting,
} from "./db";
import { activeProvider, BOT_NAME, BotCapacityError, createBot, stopBot } from "./bot";
import { autoTitleByBotId } from "./webhook-handlers";
import { publish } from "./live";
import { normalizeMeetingUrl } from "./meeting-url";
import { canRejoin } from "./rejoin-rules";
import { redispatchBlock } from "./knock-guard";
import { PlaygroundBotLimitError } from "./playground-limits";
import type {
  InvitedAttendee,
  Meeting,
  MeetingVisibility,
  TranscriptSegment,
} from "./types";
import { PLATFORM_META } from "./types";
import { ORGANIZER_MUST_AGREE_NOTE, isInternalCall, organizerMustAgree } from "./auto-join";

/**
 * Sending the notetaker into a call — the two doors that do it, shared by the
 * web routes (`POST /api/bots`, `POST /api/meetings/[id]/bot`) and the MCP
 * tools (`dispatch_meeting_bot`, `retry_meeting_bot`), so an agent dispatches
 * with exactly the validation, defaults and capacity handling the browser gets.
 *
 * Each returns a result rather than a Response: `status` is the HTTP status the
 * route answers with, and `reason` is a stable word a non-HTTP caller can turn
 * into its own next step without parsing the sentence.
 */

export type DispatchFailureReason =
  | "invalid_url"
  | "invalid_visibility"
  | "invalid_passcode"
  | "demo"
  | "not_organizer"
  | "imported"
  | "too_late"
  | "already_dispatching"
  | "knocking"
  | "cooling_down"
  | "capacity"
  | "playground_limit"
  | "bot_service";

export type DispatchResult =
  | { ok: true; meeting: Meeting; simulated: boolean }
  | { ok: false; status: number; reason: DispatchFailureReason; error: string };

interface Caller {
  userId: string;
  orgId: string;
}

/** Run after the response; the route passes Next's `after`. */
type Defer = (task: () => Promise<void>) => void;

const fireAndForget: Defer = (task) => {
  void task().catch(() => {});
};

function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
}

// The suite ladder, not a local list: a rung added in @codefox/shared/access
// must not need a second edit here to become dispatchable.
const VISIBILITIES = new Set<MeetingVisibility>(VISIBILITY_ORDER);

const RESPONSE_STATUSES = new Set<InvitedAttendee["responseStatus"]>([
  "needsAction",
  "declined",
  "tentative",
  "accepted",
]);

/** Another meeting's bot is still knocking on this link (lib/knock-guard.ts). */
function knockingElsewhere(title: string): DispatchResult {
  return {
    ok: false,
    status: 409,
    reason: "knocking",
    error:
      `A bot is already on its way into this call ("${title}"). Admit it from the ` +
      "meeting's waiting room instead of sending another.",
  };
}

/** Longest Zoom passcode accepted on a retry. */
export const PASSCODE_MAX = 64;

/**
 * Best-effort validate + coerce the wire shape into `InvitedAttendee[]`.
 * Drops malformed items (never rejects the whole request) so a partial list
 * still lands on the meeting when the client sends one bad entry.
 */
function sanitizeInvitedAttendees(raw: unknown): InvitedAttendee[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: InvitedAttendee[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const a = item as Record<string, unknown>;
    if (typeof a.email !== "string" || !a.email.includes("@")) continue;
    if (typeof a.responseStatus !== "string") continue;
    const status = a.responseStatus as InvitedAttendee["responseStatus"];
    if (!RESPONSE_STATUSES.has(status)) continue;
    if (typeof a.isOrgMember !== "boolean") continue;
    out.push({
      email: a.email,
      displayName: typeof a.displayName === "string" ? a.displayName : undefined,
      responseStatus: status,
      isOrgMember: a.isOrgMember,
      userId: typeof a.userId === "string" ? a.userId : undefined,
      image: typeof a.image === "string" ? a.image : undefined,
    });
  }
  return out;
}

/**
 * Fill in `userId` + `image` for any attendee the client didn't already hydrate
 * (defensive — the calendar popover ships them pre-hydrated). One batched query,
 * only when at least one entry is missing a userId.
 */
async function hydrateAttendees(list: InvitedAttendee[], orgId: string): Promise<InvitedAttendee[]> {
  const missing = list.filter((a) => !a.userId).map((a) => a.email);
  if (!missing.length) return list;
  const users = await getUsersByEmails(missing, orgId);
  if (!users.length) return list;
  const byEmail = new Map(users.map((u) => [u.email.toLowerCase(), u]));
  return list.map((a) => {
    if (a.userId) return a;
    const u = byEmail.get(a.email.toLowerCase());
    if (!u) return a;
    // Never overwrite a displayName that came from the client; only fill it.
    return {
      ...a,
      userId: u.id,
      image: a.image ?? u.image ?? undefined,
      displayName: a.displayName ?? u.name ?? undefined,
    };
  });
}

/** Canned transcript used in simulated mode (no RECALL_API_KEY configured). */
const SIM_SCRIPT: { speaker: string; text: string }[] = [
  {
    speaker: BOT_NAME,
    text: `Hi everyone, ${BOT_NAME} here: I'll take notes for this call.`,
  },
  { speaker: "Dorian", text: "Thanks for hopping on. Wanted to walk through where the bot integration stands." },
  { speaker: "Guest", text: "Sounds good. We've been heads-down but I have a few open questions." },
  { speaker: "Dorian", text: "Let's start there. Biggest blocker is getting the bot to join Teams reliably." },
  { speaker: "Guest", text: "Right. And we need it live before the end of the quarter." },
  { speaker: "Dorian", text: "Doable. Let's lock scope today and I'll send a plan with owners." },
];

export interface NewDispatch {
  meetingUrl?: unknown;
  title?: unknown;
  visibility?: unknown;
  calendarEventId?: unknown;
  invitedAttendees?: unknown;
  /** Calendar-popover path: whether the sender organizes the event. */
  organizerSelf?: unknown;
}

/**
 * Dispatch the bot to a meeting link, creating the meeting.
 *
 * `calendarEventId`/`invitedAttendees` land only from the calendar-popover
 * "Send bot" path; the legacy NewMeetingDialog omits them and the meeting is
 * created with `invitedAttendees` left undefined (matches legacy rows).
 *
 * `visibility` is the dialog's explicit access choice. Omitting it falls back to
 * the organization's default sharing level, which is `org` until an admin sets
 * it otherwise — so an old client that never sends the field behaves exactly as
 * it always has. With a bot service configured we send a real bot and wait for
 * webhooks; without it, we create a simulated meeting with a canned transcript
 * so the flow is demoable.
 */
export async function dispatchNewMeeting(
  caller: Caller,
  payload: NewDispatch,
  defer: Defer = fireAndForget
): Promise<DispatchResult> {
  // Accept whatever the user pasted — a full URL, a protocol-less link, a bare
  // Google Meet code, or a raw Zoom ID — and normalize to a canonical join URL.
  const parsed = normalizeMeetingUrl(typeof payload.meetingUrl === "string" ? payload.meetingUrl : "");
  if (!parsed.url) {
    return {
      ok: false,
      status: 400,
      reason: "invalid_url",
      error: parsed.error || "A valid meeting link is required",
    };
  }
  // Closed-set validated: an unrecognized value is a
  // client bug, and silently falling back to org-visible would be the failure
  // mode that leaks a meeting the user meant to keep to themselves.
  if (payload.visibility !== undefined && !VISIBILITIES.has(payload.visibility as MeetingVisibility)) {
    return {
      ok: false,
      status: 400,
      reason: "invalid_visibility",
      error: `visibility must be one of ${VISIBILITY_ORDER.join(", ")}`,
    };
  }
  const visibility = payload.visibility as MeetingVisibility | undefined;
  const requestedTitle = typeof payload.title === "string" ? payload.title.trim() : "";

  const meetingUrl = parsed.url;
  const platform = parsed.platform;

  // One bot per call applies to hand-sent bots too. A second one on a link
  // whose bot is still knocking is one more knock Meet weighs against both
  // (lib/knock-guard.ts); one was sent this way while the
  // meeting's own bot was being refused.
  const knocking = await findKnockingBotOnLink(caller.orgId, meetingUrl, Date.now());
  if (knocking) return knockingElsewhere(knocking.title);
  const now = new Date().toISOString();
  const id = newId("m");
  const title = requestedTitle || `${PLATFORM_META[platform].label} meeting`;

  // Calendar-popover path: stamp the event id (format `${eventId}:${startISO}`)
  // and mark the meeting as `source: "calendar"` so listMeetings/dedupe treat it
  // the same as an auto-joined one. Crude format check keeps mangled ids out.
  const calendarEventId =
    typeof payload.calendarEventId === "string" && payload.calendarEventId.includes(":")
      ? payload.calendarEventId
      : undefined;

  const cleanedAttendees = sanitizeInvitedAttendees(payload.invitedAttendees);

  // An internal calendar call is its organizer's to send the bot into
  // (lib/auto-join.ts). A calendar event whose organizer we cannot show to be
  // the sender is refused rather than assumed.
  if (
    calendarEventId &&
    organizerMustAgree({
      internal: isInternalCall({ invitedAttendees: cleanedAttendees }),
      organizerSelf: payload.organizerSelf === true,
    })
  ) {
    return { ok: false, status: 403, reason: "not_organizer", error: ORGANIZER_MUST_AGREE_NOTE };
  }
  const invitedAttendees = cleanedAttendees ? await hydrateAttendees(cleanedAttendees, caller.orgId) : undefined;

  // What the dialog gets when it does not choose: the ORG's default, not the
  // fold's. Leaving the field unset used to mean "org-visible" by way of
  // `visibilityOf`, which was right while that was the only shared level and
  // wrong the moment an admin could pick a different one — an organization that
  // sets its default to admins-only would still have every manual dispatch land
  // org-wide.
  const orgDefault = (await getOrgSettings(caller.orgId)).defaultSharing;

  const base: Meeting = {
    id,
    orgId: caller.orgId,
    createdBy: caller.userId,
    visibility: visibility ?? orgDefault,
    // A person picked this, on this dispatch — never the auto-share matrix.
    // Falling back to the org default is still not a person's choice, so it is
    // recorded as `auto`: the provenance field has to stay honest about who
    // decided, or the meeting screen tells the owner they chose something they
    // never saw.
    visibilitySource: visibility ? "manual" : "auto",
    ...(calendarEventId ? { source: "calendar" as const, calendarEventId } : {}),
    title,
    platform,
    meetingUrl,
    botId: null,
    startedAt: now,
    durationSec: 0,
    status: "scheduled",
    participants: [],
    ...(invitedAttendees ? { invitedAttendees } : {}),
    rawNotes: "",
    enhancedNotes: null,
    summary: null,
    transcript: [],
  };

  const simulated = activeProvider() === "simulated";

  if (!simulated) {
    try {
      const bot = await createBot(meetingUrl, {
        meetingId: id,
        meetingTitle: base.title,
        visibility: base.visibility ?? orgDefault,
        orgId: base.orgId,
      });
      base.botId = bot.id;
      base.botOrigin = bot.origin ?? null;
      base.botDispatchedAt = new Date().toISOString();
      base.status = "scheduled";
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to dispatch bot";
      // The playground's one notetaker per person (lib/playground-limits.ts):
      // the person's own limit, not an outage, so it is said as one.
      if (err instanceof PlaygroundBotLimitError) {
        return { ok: false, status: 429, reason: "playground_limit", error: message };
      }
      // 502 for both, as this route always answered; the reason tells them apart.
      return {
        ok: false,
        status: 502,
        reason: err instanceof BotCapacityError ? "capacity" : "bot_service",
        error: message,
      };
    }
  } else {
    // Simulated mode: pretend the bot joined and recorded a short call.
    base.botId = newId("sim");
    base.status = "recording";
    base.participants = ["Dorian", "Guest", BOT_NAME];
    base.transcript = SIM_SCRIPT.map((line, i): TranscriptSegment => ({
      id: newId("seg"),
      t: i * 9 + 4,
      speaker: line.speaker,
      text: line.text,
    }));
    base.durationSec = SIM_SCRIPT.length * 9;
    base.status = "done";
    base.title = requestedTitle || "Simulated meeting";
  }

  await upsertMeeting(base);
  // New row → nudge the org so other members' lists pick it up live (the
  // creator already has it from this response). Payload-free: a private meeting
  // stays owner-only through the authz'd list refetch.
  publish(caller.orgId, { topic: "meetings" });
  // Simulated meetings finish immediately with a transcript — name them after the
  // response (real meetings get titled from the "done" webhook instead), then
  // publish again so the generated title lands live.
  if (simulated && base.botId) {
    const botId = base.botId;
    defer(async () => {
      await autoTitleByBotId(botId);
      publish(caller.orgId, { topic: "meeting", id: base.id });
    });
  }
  return { ok: true, meeting: base, simulated };
}

/**
 * Send a fresh bot to an existing meeting's link. The old bot is stopped first
 * — a wedged one still holds a concurrency slot, and the box only has so many.
 * The caller has already resolved `meeting` through the visibility-scoped
 * `getMeeting`; anyone who can see a meeting may re-send its bot.
 */
export async function redispatchMeeting(
  caller: Caller,
  meeting: Meeting,
  passcode: unknown
): Promise<DispatchResult> {
  // A meeting made from an imported recording has no call to join (lib/import/), for the route and the tool alike.
  if (meeting.source === "import") {
    return { ok: false, status: 409, reason: "imported", error: "This meeting was imported from a recording." };
  }
  const typedPasscode = typeof passcode === "string" ? passcode.trim() : "";
  if (typedPasscode.length > PASSCODE_MAX) {
    return { ok: false, status: 400, reason: "invalid_passcode", error: "That passcode is too long." };
  }
  if (activeProvider() === "simulated") {
    return {
      ok: false,
      status: 400,
      reason: "demo",
      error: "No bot service is configured: this meeting is a demo.",
    };
  }
  // A recently-done meeting may rejoin (told to leave, wanted back) — the
  // handler below keeps the transcript and appends. Only a long-over call is
  // refused (lib/rejoin-rules).
  const gate = canRejoin(meeting);
  if (!gate.ok) return { ok: false, status: 409, reason: "too_late", error: gate.error };

  // Someone else's internal call is not ours to send the bot into by hand.
  if (meeting.source === "calendar" && organizerMustAgree({ internal: isInternalCall(meeting), organizerSelf: meeting.organizerSelf })) {
    return { ok: false, status: 403, reason: "not_organizer", error: ORGANIZER_MUST_AGREE_NOTE };
  }

  // Re-sending withdraws a knock in progress, and Meet stops admitting a bot
  // that keeps doing that (lib/knock-guard.ts). 429 on the cooldown so a client
  // reads "later", 409 on the knock so it reads "not while that one stands".
  const block = redispatchBlock(meeting, Date.now());
  if (block) {
    return {
      ok: false,
      status: block.reason === "cooling_down" ? 429 : 409,
      reason: block.reason,
      error: block.error,
    };
  }
  const elsewhere = meeting.orgId
    ? await findKnockingBotOnLink(meeting.orgId, meeting.meetingUrl, Date.now(), meeting.id)
    : null;
  if (elsewhere) return knockingElsewhere(elsewhere.title);

  // "Send bot now" on an `upcoming` row races the auto-join sweep inside its
  // T-2min window — take the sweep's own dispatch claim so exactly one bot
  // goes, whichever side gets there first.
  const wasUpcoming = meeting.status === "upcoming";
  if (wasUpcoming && !(await claimUpcomingDispatch(meeting.id))) {
    return {
      ok: false,
      status: 409,
      reason: "already_dispatching",
      error: "A bot is already on its way to this meeting.",
    };
  }

  if (meeting.botId) await stopBot(meeting.botId, meeting.botOrigin);

  const meetingPasscode = typedPasscode || meeting.meetingPasscode || null;
  try {
    const bot = await createBot(meeting.meetingUrl, {
      meetingId: meeting.id,
      meetingTitle: meeting.title,
      visibility: meeting.visibility ?? "org",
      orgId: meeting.orgId ?? caller.orgId,
      passcode: meetingPasscode,
    });
    // Keep the transcript: a rejoin after a mid-call drop should add to what was
    // already captured, and segments carry stable ids so the bot's own retries
    // dedup rather than double up.
    const rejoined = await upsertMeeting({
      ...meeting,
      botId: bot.id,
      botOrigin: bot.origin ?? null,
      botDispatchedAt: new Date().toISOString(),
      status: "scheduled",
      failureReason: null,
      // Cleared with the prose it belongs to, so a meeting that then succeeds
      // does not leave a stale cause behind in its document.
      failureCode: null,
      meetingPasscode,
    });
    publish(caller.orgId, { topic: "meeting", id: meeting.id });
    return { ok: true, meeting: rejoined, simulated: false };
  } catch (err) {
    // Give the row back to the sweep — otherwise the sentinel wedges it until
    // the reaper flips it to failed long after the meeting started.
    if (wasUpcoming) await releaseDispatchClaim(meeting.id).catch(() => {});
    const message = err instanceof Error ? err.message : "Failed to dispatch bot";
    if (err instanceof PlaygroundBotLimitError) {
      return { ok: false, status: 429, reason: "playground_limit", error: message };
    }
    const capacity = err instanceof BotCapacityError;
    return {
      ok: false,
      status: capacity ? 503 : 502,
      reason: capacity ? "capacity" : "bot_service",
      error: message,
    };
  }
}
