import { newId } from "./ids";
import { VISIBILITY_ORDER, type Role } from "@codefox/shared/access";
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
import { TAB_NO_BOT } from "./tab-capture/words";
import { ORGANIZER_MUST_AGREE_NOTE, isInternalCall, organizerMustAgree } from "./auto-join";

/**
 * The web routes and the MCP tools both dispatch here, so validation, defaults and capacity are the same.
 * `status` is the HTTP status; `reason` is a stable word a caller can act on.
 */

type DispatchFailureReason =
  | "invalid_url"
  | "invalid_visibility"
  | "invalid_passcode"
  | "demo"
  | "not_organizer"
  | "imported"
  | "tab"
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
  /** With the role, decides whether the caller may be told which meeting's bot is knocking. */
  email?: string;
  role?: Role;
}

type Defer = (task: () => Promise<void>) => void;

const fireAndForget: Defer = (task) => {
  void task().catch(() => {});
};

// The suite's ladder, not a local list.
const VISIBILITIES = new Set<MeetingVisibility>(VISIBILITY_ORDER);

const RESPONSE_STATUSES = new Set<InvitedAttendee["responseStatus"]>([
  "needsAction",
  "declined",
  "tentative",
  "accepted",
]);

/**
 * Named only when the caller may open that meeting; otherwise it is "a bot", so the refusal never gives away a
 * private title.
 */
function knockingElsewhere(title: string | null): DispatchResult {
  return {
    ok: false,
    status: 409,
    reason: "knocking",
    error: title
      ? `A bot is already on its way into this call ("${title}"). Admit it from the ` +
        "meeting's waiting room instead of sending another."
      : "A bot is already on its way into this call, from a meeting you cannot open. Ask whoever sent it to admit it " +
        "from the meeting's waiting room instead of sending another.",
  };
}

export const PASSCODE_MAX = 64;

/** Drops malformed items instead of rejecting the whole request. */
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

/** For an attendee the client did not fill in. One query, and only when a userId is missing. */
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
    // Never overwrite a displayName from the client; only fill it.
    return {
      ...a,
      userId: u.id,
      image: a.image ?? u.image ?? undefined,
      displayName: a.displayName ?? u.name ?? undefined,
    };
  });
}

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
  /** Whether the sender organizes the event, from the calendar popover. */
  organizerSelf?: unknown;
}

/**
 * Without `visibility` it takes the organization's default. Without a bot service it makes a simulated meeting
 * with a canned transcript.
 */
export async function dispatchNewMeeting(
  caller: Caller,
  payload: NewDispatch,
  defer: Defer = fireAndForget
): Promise<DispatchResult> {
  // A full URL, a bare Meet code or a raw Zoom ID, normalized to a join URL.
  const parsed = normalizeMeetingUrl(typeof payload.meetingUrl === "string" ? payload.meetingUrl : "");
  if (!parsed.url) {
    return {
      ok: false,
      status: 400,
      reason: "invalid_url",
      error: parsed.error || "A valid meeting link is required",
    };
  }
  // An unknown value is refused: falling back to org-visible would leak a meeting meant to stay private.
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

  // One bot per call applies to hand-sent bots too: a second knock on the same link counts against both with
  // Meet.
  const knocking = await findKnockingBotOnLink(caller.orgId, meetingUrl, Date.now(), null, caller);
  if (knocking) return knockingElsewhere(knocking.title);
  const now = new Date().toISOString();
  const id = newId("m");
  const title = requestedTitle || `${PLATFORM_META[platform].label} meeting`;

  // `${eventId}:${startISO}`; the format check keeps mangled ids out.
  const calendarEventId =
    typeof payload.calendarEventId === "string" && payload.calendarEventId.includes(":")
      ? payload.calendarEventId
      : undefined;

  const cleanedAttendees = sanitizeInvitedAttendees(payload.invitedAttendees);

  // Only its organizer may send a bot into an internal call. When we cannot show the sender is the organizer, it
  // is refused.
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

  // Must be the org's own default: an unset field would read as org-visible, whatever an admin chose.
  const orgDefault = (await getOrgSettings(caller.orgId)).defaultSharing;

  const base: Meeting = {
    id,
    orgId: caller.orgId,
    createdBy: caller.userId,
    visibility: visibility ?? orgDefault,
    // `manual` only when a person picked it on this dispatch; the org default is recorded as `auto`.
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
      // The person's own limit on the playground, not an outage.
      if (err instanceof PlaygroundBotLimitError) {
        return { ok: false, status: 429, reason: "playground_limit", error: message };
      }
      // 502 for both; the reason tells them apart.
      return {
        ok: false,
        status: 502,
        reason: err instanceof BotCapacityError ? "capacity" : "bot_service",
        error: message,
      };
    }
  } else {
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
  // Carries no payload: a private meeting reaches only its owner, through the authorized refetch.
  publish(caller.orgId, { topic: "meetings" });
  // A simulated meeting gets its title after the response; a real one from the "done" webhook.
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
 * The old bot is stopped first, because a wedged one still holds a slot. The caller already resolved `meeting`
 * through `getMeeting`; anyone who can see a meeting may send its bot again.
 */
export async function redispatchMeeting(
  caller: Caller,
  meeting: Meeting,
  passcode: unknown
): Promise<DispatchResult> {
  // No call to join.
  if (meeting.source === "import") {
    return { ok: false, status: 409, reason: "imported", error: "This meeting was imported from a recording." };
  }
  // No call either: its words come from the person's own browser.
  if (meeting.source === "tab") return { ok: false, status: 409, reason: "tab", error: TAB_NO_BOT };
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
  // A meeting done recently may be rejoined: the transcript is kept and appended to.
  const gate = canRejoin(meeting);
  if (!gate.ok) return { ok: false, status: 409, reason: "too_late", error: gate.error };

  if (meeting.source === "calendar" && organizerMustAgree({ internal: isInternalCall(meeting), organizerSelf: meeting.organizerSelf })) {
    return { ok: false, status: 403, reason: "not_organizer", error: ORGANIZER_MUST_AGREE_NOTE };
  }

  // Sending again withdraws a knock in progress (lib/knock-guard.ts). 429 on the cooldown reads as "later", 409
  // as "not while that one stands".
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
    ? await findKnockingBotOnLink(meeting.orgId, meeting.meetingUrl, Date.now(), meeting.id, caller)
    : null;
  if (elsewhere) return knockingElsewhere(elsewhere.title);

  // Takes the auto-join sweep's own claim, so exactly one bot goes.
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
    // Segments have stable ids, so the bot's retries dedupe.
    const rejoined = await upsertMeeting({
      ...meeting,
      botId: bot.id,
      botOrigin: bot.origin ?? null,
      botDispatchedAt: new Date().toISOString(),
      status: "scheduled",
      failureReason: null,
      // Cleared with its text, so a meeting that then succeeds keeps no stale cause.
      failureCode: null,
      meetingPasscode,
    });
    publish(caller.orgId, { topic: "meeting", id: meeting.id });
    return { ok: true, meeting: rejoined, simulated: false };
  } catch (err) {
    // Otherwise the claim keeps the sweep away until the reaper fails the row.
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
