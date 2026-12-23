import "server-only";
import type { WorkspaceBrand } from "@codefox/shared/contracts/workspace-profile.ts";
import { composeEmail, type EmailBlock } from "@codefox/shared/email/compose.ts";
import { unsubscribeHeaders } from "@codefox/shared/email/envelope.ts";
import { ResendError, sendResendEmail } from "@codefox/shared/email/resend.ts";
import { productEmailBrand, resolveEmailBrand, type EmailBrand, type EmailFooterLine } from "@codefox/shared/email/shell.ts";
import { formatDateTime } from "@codefox/shared/format";
import { withBasePath } from "@codefox/shared/http/base-path";
import { DEFAULT_BRAND, brand, type BrandIdentity } from "./brand";
import { isGuestAddress, PLAYGROUND_GUEST_EMAIL_REFUSAL } from "./playground";
import { PLATFORM_META, type Meeting } from "./types";

/**
 * Two mails. The access notice says which meeting was shared, by whom and where, and carries nothing of the
 * meeting itself. The recap goes to the owner who turned it on and, if they chose so, to the workspace members
 * they invited.
 */

export function emailConfigured(): boolean {
  return !!process.env.RESEND_API_KEY?.trim() && !!process.env.RESEND_FROM_EMAIL?.trim();
}

/** Best effort: per process, and reset on a restart. */
interface RateSlot {
  count: number;
  resetAt: number;
}

const RATE_LIMIT_MAX = 5;
const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000;
const rateLimit = new Map<string, RateSlot>();

export interface RateLimitResult {
  ok: boolean;
  /** Seconds until the window resets, only when `ok` is false. */
  retryAfter?: number;
  remaining: number;
}

/** Does not count a refused send. */
export function checkRateLimit(
  userId: string,
  now: number = Date.now(),
): RateLimitResult {
  const slot = rateLimit.get(userId);
  if (!slot || slot.resetAt <= now) {
    rateLimit.set(userId, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return { ok: true, remaining: RATE_LIMIT_MAX - 1 };
  }
  if (slot.count >= RATE_LIMIT_MAX) {
    return {
      ok: false,
      remaining: 0,
      retryAfter: Math.max(1, Math.ceil((slot.resetAt - now) / 1000)),
    };
  }
  slot.count += 1;
  return { ok: true, remaining: RATE_LIMIT_MAX - slot.count };
}

interface MeetingMail {
  meeting: Meeting;
  recipients: string[];
  /** `${appUrl}/m/${slugForMeeting(meeting)}`, composed by the caller. */
  shareUrl: string;
  /** The sender's org. Omitted: the install's own. */
  brand?: BrandIdentity;
  /** The company's brand from Codefox Admin. Null or omitted when Arctic runs alone. */
  company?: WorkspaceBrand | null;
}

export interface AccessNoticePayload extends MeetingMail {
  kind?: "share";
  fromName: string;
  fromEmail: string;
}

/** It has no human sender: the footer says why it arrived, and there is no reply-to. */
export interface RecapPayload extends MeetingMail {
  kind: "recap";
  /**
   * "opted_in": the owner, who turned recaps on. "owner": an invitee, who has no switch of their own, so the
   * footer offers none.
   */
  reason?: "opted_in" | "owner";
  settingsUrl?: string;
}

export type ShareEmailPayload = AccessNoticePayload | RecapPayload;

/** In UTC, and it says so: a mail has no reader's time zone. */
function metaLine(m: Meeting): string {
  const started = new Date(m.startedAt);
  const dateStr = Number.isFinite(started.getTime()) ? formatDateTime(started, { timeZone: "UTC", zone: true }) : "";
  // The call's real length when timed, else the scheduled slot.
  const mins = Math.max(0, Math.round((m.callSec || m.durationSec) / 60));
  const h = Math.floor(mins / 60);
  // A link sent by hand and never timed has no length: say nothing rather than "0m".
  const dur = mins === 0 ? null : h >= 1 ? (mins % 60 ? `${h}h ${mins % 60}m` : `${h}h`) : `${mins}m`;
  return [dateStr, dur, PLATFORM_META[m.platform].label].filter(Boolean).join(" · ");
}

/** The summary, and nothing else of the meeting. */
function summaryBlocks(m: Meeting): EmailBlock[] {
  const s = m.summary;
  if (!s) return [];
  const blocks: EmailBlock[] = [];
  if (s.tldr) blocks.push(s.tldr);
  if (s.decisions?.length) blocks.push({ heading: "Decisions" }, { list: s.decisions });
  if (s.actionItems?.length) {
    blocks.push({ heading: "Action items" }, { list: s.actionItems.map((a) => `${a.text}${a.owner ? ` (@${a.owner})` : ""}`) });
  }
  if (s.topics?.length) blocks.push({ note: `Topics: ${s.topics.join(" · ")}` });
  return blocks.length ? [{ heading: "Summary" }, ...blocks] : [];
}

/**
 * The logo is only an address the workspace profile gave, or the organization's own mark. An uploaded mark is
 * a `data:` URL, which no mail client renders, and Gmail strips SVG, so an own mark is used only when it is a
 * raster file with an address.
 */
function mailBrand(identity: BrandIdentity, descriptor: string, shareUrl: string, company: WorkspaceBrand | null): EmailBrand {
  const product = productEmailBrand("recall", { name: identity.name, descriptor });
  const ownMark = identity.mark !== DEFAULT_BRAND.mark && identity.mark !== company?.logoUrl;
  const look = resolveEmailBrand({ accent: company?.accent, logoUrl: ownMark ? null : company?.logoUrl }, product);
  if (look.logoUrl) return look;
  const mark = ownMark ? identity.mark : identity.name === DEFAULT_BRAND.name ? withBasePath("/brand/arctic-mark.png") : "";
  let origin = "";
  try {
    origin = new URL(shareUrl).origin;
  } catch {
    /* No absolute address for the app: skip an app-relative mark. */
  }
  const markUrl = /^https?:\/\//i.test(mark) ? mark : origin && mark.startsWith("/") ? origin + mark : "";
  return /\.(png|jpe?g|gif|webp)(\?|$)/i.test(markUrl) ? { ...look, markUrl } : look;
}

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
  /** On a mail its reader can turn off. */
  headers?: Record<string, string>;
}

/** Pure: no env, no network. */
export function renderMeetingShareEmail(payload: ShareEmailPayload): RenderedEmail {
  const { meeting, shareUrl } = payload;

  // The sender's identity, not the process's: two orgs can share one container and must not share a letterhead.
  // Per call, because an org can rename itself between two sends.
  const identity = payload.brand ?? brand();
  const NAME = identity.name;
  const recap = payload.kind === "recap";
  const title = meeting.title?.trim() || "Meeting recap";
  const meta = metaLine(meeting);
  const access = meeting.visibility === "private" ? "private" : "shared with your organization";

  // An invitee has no switch.
  const turnOff = payload.kind === "recap" && payload.reason !== "owner" ? payload.settingsUrl : undefined;
  const footer: EmailFooterLine[] =
    payload.kind === "recap"
      ? [
          `This meeting is ${access}.`,
          payload.reason === "owner"
            ? "You're receiving this because the meeting's owner sends its recap to the people they invited."
            : turnOff
              ? { lead: `You're receiving this because you turned on meeting recaps in ${NAME}.`, label: "Turn them off", url: turnOff }
              : `You're receiving this because you turned on meeting recaps in ${NAME}.`,
        ]
      : [
          `Sent by ${payload.fromName} (${payload.fromEmail}) · this meeting is ${access}.`,
          `You're receiving this because ${payload.fromName} shared it with you.`,
        ];

  // The shipped byline is the suite's; an org's own words come after its name, and `BRAND_BYLINE=none` gives
  // none.
  const shipped = identity.byline === DEFAULT_BRAND.byline;
  if (identity.byline && !shipped) footer.push(`${NAME}, ${identity.byline}`);

  const mail = composeEmail({
    brand: mailBrand(identity, recap ? "Meeting recap" : "Meeting notes", shareUrl, payload.company ?? null),
    preheader: meta,
    title,
    titleSize: 24,
    body: [...(meta ? [{ note: meta }] : []), ...(recap ? summaryBlocks(meeting) : [])],
    action: { url: shareUrl, label: `Open in ${NAME}` },
    footer,
    ...(shipped ? { byline: NAME } : {}),
  });

  return {
    subject: `[${NAME}] ${title}`,
    ...mail,
    // Opens their settings, so it makes no one-click promise.
    ...(turnOff ? { headers: unsubscribeHeaders(turnOff) } : {}),
  };
}

export type SendResult = { id: string; count: number } | { error: string };

/**
 * Env is read at send time, so a key set later works without a restart. Throws when a variable is missing; a
 * provider's refusal comes back as an object.
 */
export async function sendMeetingShareEmail(
  payload: ShareEmailPayload,
  /**
   * The provider drops a second request with the same key for 24 hours, so a retry after a crash sends nothing
   * twice. Recaps pass one per (meeting, person); a share has none.
   */
  opts: { idempotencyKey?: string } = {},
): Promise<SendResult> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const from = process.env.RESEND_FROM_EMAIL?.trim();
  if (!apiKey || !from) {
    throw new Error("Email is not configured (RESEND_API_KEY / RESEND_FROM_EMAIL).");
  }

  // A playground guest's address is a placeholder, never a mailbox.
  const recipients = payload.recipients.filter((r) => !isGuestAddress(r));
  if (recipients.length === 0 && payload.recipients.length > 0) return { error: PLAYGROUND_GUEST_EMAIL_REFUSAL };

  const mail = renderMeetingShareEmail(payload);
  const body = {
    from,
    to: recipients,
    ...(payload.kind === "recap" ? {} : { reply_to: payload.fromEmail }),
    ...mail,
  };

  try {
    // A share is a person's own mail; a recap is the machine's.
    const { id } = await sendResendEmail(body, { apiKey, idempotencyKey: opts.idempotencyKey, byPerson: payload.kind !== "recap" });
    return { id, count: recipients.length };
  } catch (e) {
    // Never log recipients.
    if (e instanceof ResendError && e.status !== undefined) {
      return { error: e.providerMessage ?? `Resend error ${e.status}` };
    }
    return { error: e instanceof Error ? e.message : "network error" };
  }
}
