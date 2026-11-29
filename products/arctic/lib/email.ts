import "server-only";
import { BRAND, DEFAULT_BRAND, brand, mixHex, splitByline, type BrandIdentity } from "./brand";
import { PLATFORM_META, type Meeting, type TranscriptSegment } from "./types";
import {
  displayTranscriptSpeaker,
  inferredSpeakerLabels,
  speakerIndex,
} from "./speakers";
import { groupIntoTurns } from "./transcript-turns";
import { inlineTokens, parseBlocks } from "./markdown-blocks";
import { escapeHtml } from "@codefox/shared/email/html.ts";
import { unsubscribeHeaders } from "@codefox/shared/email/envelope.ts";
import { FONT_BODY, FONT_DISPLAY, FONT_MONO, emailButton, emailShell, productEmailBrand, type EmailBrand } from "@codefox/shared/email/shell.ts";
import { ResendError, sendResendEmail } from "@codefox/shared/email/resend.ts";
import { isGuestAddress, PLAYGROUND_GUEST_EMAIL_REFUSAL } from "./playground";
import { withBasePath } from "@codefox/shared/http/base-path";
export { escapeHtml };

/**
 * Meeting-share email — thin Resend REST wrapper + HTML template.
 *
 * Design choices:
 *  - No new npm dep. Resend's REST API is a single POST, sent through the
 *    suite's driver (`@codefox/shared/email/resend`, one `fetch`).
 *  - `renderMeetingShareEmail` is a pure function returning `{ html, text,
 *    subject }` — testable in isolation without hitting the network.
 *  - Everything user-controlled (meeting title, speaker names, transcript text,
 *    the sender's typed message) is escaped by `escapeHtml`. No React on this
 *    path — we build HTML strings by hand, so `dangerouslySetInnerHTML` never
 *    enters the picture.
 *  - Rate-limit and env-var checks live here (not in the route) so tests can
 *    exercise them and the route stays a thin adapter.
 */

/** True when both Resend env vars are present — the UI + route probe this. */
export function emailConfigured(): boolean {
  return !!process.env.RESEND_API_KEY?.trim() && !!process.env.RESEND_FROM_EMAIL?.trim();
}

/**
 * Lightweight email sanity check. Not RFC 5322 — no one implements the full
 * grammar and the recipient's SMTP server will do the real validation anyway.
 * We just want to reject obvious garbage (missing @, absurdly long strings,
 * whitespace, control chars) before spending an API call.
 */
export function validateEmail(s: string): boolean {
  if (typeof s !== "string") return false;
  const trimmed = s.trim();
  if (trimmed.length === 0 || trimmed.length > 254) return false;
  if (/\s/.test(trimmed)) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(trimmed)) return false;
  const at = trimmed.indexOf("@");
  if (at <= 0 || at === trimmed.length - 1) return false;
  if (trimmed.indexOf("@", at + 1) !== -1) return false;
  const domain = trimmed.slice(at + 1);
  if (!domain.includes(".")) return false;
  return true;
}

/**
 * In-memory per-user send counter. Best effort — resets on server restart and
 * is per-process (a multi-instance deploy will let each replica issue N sends
 * per hour). v2: move to Redis with a shared clock.
 */
interface RateSlot {
  count: number;
  resetAt: number;
}

const RATE_LIMIT_MAX = 5;
const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000;
const rateLimit = new Map<string, RateSlot>();

export interface RateLimitResult {
  ok: boolean;
  /** Seconds until the window resets — only set when `ok` is false. */
  retryAfter?: number;
  /** How many sends remain in the current window. */
  remaining: number;
}

/**
 * Check-and-increment. Returns `ok: false` (and does NOT increment) when the
 * user has already hit the cap. `now` is injectable for tests.
 */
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

/** Test-only reset — the module keeps state across imports otherwise. */
export function __resetRateLimitForTest(): void {
  rateLimit.clear();
}

/**
 * Turn `\n` in an escaped string into `<br>`. Call AFTER escapeHtml so a user
 * message that contains `<script>` never renders as markup.
 */
function nl2br(escaped: string): string {
  return escaped.replace(/\r?\n/g, "<br>");
}

export interface ShareEmailPayload {
  meeting: Meeting;
  recipients: string[];
  fromName: string;
  fromEmail: string;
  include: {
    summary: boolean;
    transcript: boolean;
    recording: boolean;
    /** Enhanced notes — the headline artifact. Defaults on when omitted. */
    notes?: boolean;
  };
  message?: string;
  /** Composed by the route: `${appUrl}/m/${slugForMeeting(meeting)}`. */
  shareUrl: string;
  /**
   * The SENDER's org identity (lib/org-brand.ts). Omitted falls back to the
   * install's, which is right for anything with no tenant to speak of — a
   * test, a probe, a single-tenant box. Resolved by the caller rather than
   * here: this module is pure and has no session to read.
   */
  brand?: BrandIdentity;
  /**
   * `share` (the default) is a person sending a copy; `recap` is the opt-in
   * automatic recap (lib/recap-email.ts). A recap has no human sender, so its
   * eyebrow and footer say why it arrived instead of who sent it, it carries
   * no reply-to, and `settingsUrl` is where to turn it off.
   */
  kind?: "share" | "recap";
  /**
   * Recap only: why it arrived. "opted_in" = the meeting's owner, who turned
   * recaps on for themself. "owner" = an invitee, sent because the owner chose
   * to send their meetings' recap to the people they invite; an invitee has no
   * switch of their own, so the footer offers none.
   */
  reason?: "opted_in" | "owner";
  /** Recap only: the settings page that turns recaps off. */
  settingsUrl?: string;
}

/** A product name in both forms the template needs: plain text, and escaped. */
interface ProductName {
  name: string;
  html: string;
}

/** Turn cap — anything past this becomes an "…and N more" note. */
const TRANSCRIPT_TURN_CAP = 80;

// Arctic's email palette — token copies via lib/brand.ts (@codefox/brand).
// Email clients strip stylesheets, so every value is inlined as plain hex.
// Grammar follows the Pulse precedent (commit 630a939): machine-ink wrapper,
// mono-caps eyebrow in the dark-legible accent, white den card with den ink
// text, accent-fill CTA, byline device in the footer. Derived greys come from
// mixHex so they stay traceable to tokens — never hand-type a hex here.
const INK = BRAND.den.inkLight; // card text
const MUTED = mixHex(BRAND.den.inkLight, BRAND.den.surfaceLight, 0.28); // secondary card text (~6.4:1 on the card)
const FAINT = mixHex(BRAND.den.inkLight, BRAND.den.surfaceLight, 0.36); // fine print on the card (~4.8:1 — stays above the 4.5:1 text gate)
const BORDER = BRAND.den.borderLight;
const ACCENT = BRAND.accent.light; // fills and rules only — never small text on light
const ACCENT_INK = BRAND.accent.ink; // accent-coloured text/links on the card (text gate)
const ACCENT_SOFT = mixHex(BRAND.accent.light, BRAND.den.surfaceLight, 0.88); // ~12% accent tint (the pill/soft-chip recipe)
const SUCCESS = BRAND.semantic.success;
const CHIP_BG = BRAND.den.groundLight; // quiet blocks (message, inline code) on the card
const FOOTER_MUTED = mixHex(BRAND.machine.foreground, BRAND.machine.ink, 0.45); // footer grey on the wrapper (the Pulse derivation)

// The font stacks are the suite's (`@codefox/shared/email/shell`): the brand face for clients that have
// it, then the system register it echoes.
const FONT_STACK = FONT_BODY;

const A_STYLE = `color:${ACCENT_INK};text-decoration:underline`;

/** Quiet mono-caps section label with a hairline top rule (the house eyebrow register — Fragment Mono 400, wide-tracked). */
function sectionHeading(label: string): string {
  return `<div style="margin:26px 0 10px;padding-top:18px;border-top:1px solid ${BORDER};font-family:${FONT_MONO};font-size:11px;font-weight:400;letter-spacing:0.14em;text-transform:uppercase;color:${FAINT}">${label}</div>`;
}

/**
 * Meeting date/duration/platform meta as a compact string. Formatted plainly so
 * the email is readable across locales.
 */
function metaLine(m: Meeting): string {
  const started = new Date(m.startedAt);
  const dateStr = Number.isFinite(started.getTime())
    ? `${started.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}, ${started.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" })} UTC`
    : "";
  // How long the call really ran when the notetaker timed it, else the scheduled slot.
  const mins = Math.max(0, Math.round((m.callSec || m.durationSec) / 60));
  const h = Math.floor(mins / 60);
  // A link sent by hand and never timed has no length (0): say nothing rather than "0m".
  const dur = mins === 0 ? null : h >= 1 ? (mins % 60 ? `${h}h ${mins % 60}m` : `${h}h`) : `${mins}m`;
  const platform = platformLabel(m.platform);
  return [dateStr, dur ? `${dur}` : null, platform]
    .filter(Boolean)
    .join(" · ");
}

function platformLabel(p: Meeting["platform"]): string {
  return PLATFORM_META[p].label;
}

function renderSummarySection(m: Meeting): { html: string; text: string } {
  const s = m.summary;
  if (!s) return { html: "", text: "" };
  const htmlParts: string[] = [];
  const textParts: string[] = [];

  htmlParts.push(
    sectionHeading("Summary"),
  );
  textParts.push("SUMMARY");

  if (s.tldr) {
    htmlParts.push(
      `<p style="margin:0 0 12px;font-size:14px;line-height:1.55;color:${INK}">${escapeHtml(s.tldr)}</p>`,
    );
    textParts.push(s.tldr);
  }

  if (s.decisions?.length) {
    htmlParts.push(
      `<h3 style="margin:14px 0 6px;font-size:13px;font-weight:600;color:${INK}">Decisions</h3>`,
    );
    htmlParts.push(
      `<ul style="margin:0 0 12px;padding-left:18px;font-size:14px;line-height:1.55;color:${INK}">${s.decisions
        .map((d) => `<li style="margin:2px 0">${escapeHtml(d)}</li>`)
        .join("")}</ul>`,
    );
    textParts.push("", "Decisions:");
    for (const d of s.decisions) textParts.push(`- ${d}`);
  }

  if (s.actionItems?.length) {
    htmlParts.push(
      `<h3 style="margin:14px 0 6px;font-size:13px;font-weight:600;color:${INK}">Action items</h3>`,
    );
    htmlParts.push(
      `<ul style="margin:0 0 12px;padding-left:18px;font-size:14px;line-height:1.55;color:${INK}">${s.actionItems
        .map(
          (a) =>
            `<li style="margin:2px 0">${escapeHtml(a.text)}${
              a.owner ? ` <span style="color:${MUTED}">(@${escapeHtml(a.owner)})</span>` : ""
            }</li>`,
        )
        .join("")}</ul>`,
    );
    textParts.push("", "Action items:");
    for (const a of s.actionItems)
      textParts.push(`- ${a.text}${a.owner ? ` (@${a.owner})` : ""}`);
  }

  if (s.topics?.length) {
    htmlParts.push(
      `<p style="margin:10px 0 4px;font-size:12px;line-height:1.6;color:${MUTED}">Topics: ${s.topics
        .map((t) => escapeHtml(t))
        .join(" &middot; ")}</p>`,
    );
    textParts.push("", `Topics: ${s.topics.join(", ")}`);
  }

  return { html: htmlParts.join(""), text: textParts.join("\n") };
}

/**
 * Enhanced notes, markdown -> email-safe HTML. Reuses the app's block parser
 * (lib/markdown-blocks) with inline styles only — email clients strip
 * stylesheets. Tasks render as glyphs; tables get real borders.
 */
function renderNotesSection(m: Meeting): { html: string; text: string } {
  const md = m.enhancedNotes?.trim();
  if (!md) return { html: "", text: "" };

  const inline = (t: string) =>
    inlineTokens(t)
      .map((tok) =>
        tok.type === "bold"
          ? `<strong>${escapeHtml(tok.text)}</strong>`
          : tok.type === "em"
            ? `<em style="color:${MUTED}">${escapeHtml(tok.text)}</em>`
            : tok.type === "code"
              ? `<code style="background:${CHIP_BG};border-radius:4px;padding:1px 5px;font-size:12.5px">${escapeHtml(tok.text)}</code>`
              : escapeHtml(tok.text),
      )
      .join("");

  const body = parseBlocks(md)
    .map((b) => {
      switch (b.type) {
        case "heading": {
          const size = b.level <= 1 ? 17 : b.level === 2 ? 15 : 13.5;
          return `<h3 style="margin:18px 0 6px;font-size:${size}px;font-weight:600;color:${INK}">${inline(b.text)}</h3>`;
        }
        case "hr":
          return `<div style="margin:18px 0;border-top:1px solid ${BORDER}"></div>`;
        case "quote":
          return `<blockquote style="margin:12px 0;padding:9px 14px;border-left:3px solid ${ACCENT};background:${ACCENT_SOFT};border-radius:0 6px 6px 0;font-style:italic;font-size:13px;line-height:1.55;color:${MUTED}">${b.lines
            .map(inline)
            .join("<br>")}</blockquote>`;
        case "table": {
          const th = b.header
            .map(
              (hd) =>
                `<th align="left" style="padding:5px 12px 5px 0;border-bottom:1px solid ${BORDER};font-size:13px;color:${INK}">${inline(hd)}</th>`,
            )
            .join("");
          const trs = b.rows
            .map(
              (row) =>
                `<tr>${row
                  .map(
                    (c) =>
                      `<td valign="top" style="padding:5px 12px 5px 0;border-bottom:1px solid ${BORDER};font-size:13px;line-height:1.5;color:${INK}">${inline(c)}</td>`,
                  )
                  .join("")}</tr>`,
            )
            .join("");
          return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:10px 0;border-collapse:collapse"><tr>${th}</tr>${trs}</table>`;
        }
        case "list": {
          const items = b.items
            .map((it, i) => {
              const indent = it.indent > 0 ? "margin-left:18px;" : "";
              const marker = it.task
                ? it.task === "done"
                  ? `<span style="color:${SUCCESS}">&#10003;</span> `
                  : "\u2610 "
                : b.ordered
                  ? `${i + 1}. `
                  : "&bull; ";
              const style = it.task === "done" ? `color:${MUTED};text-decoration:line-through` : `color:${INK}`;
              return `<div style="${indent}margin:3px 0;font-size:14px;line-height:1.55;${style}">${marker}${inline(it.text)}</div>`;
            })
            .join("");
          return `<div style="margin:8px 0">${items}</div>`;
        }
        case "p":
          return `<p style="margin:8px 0;font-size:14px;line-height:1.55;color:${INK}">${inline(b.text)}</p>`;
      }
    })
    .join("");

  const html =
    sectionHeading("Notes") + body;
  return { html, text: `\nNOTES\n${md}` };
}

/**
 * A resolved speaker label that's still email-shaped reads badly next to real
 * names ("hugo@codefox.ai: Good morning") — a user's manual speaker mapping
 * often points at an email. Swap in the invitee's display name when we know it.
 */
function prettySpeaker(m: Meeting, label: string): string {
  if (!label.includes("@")) return label;
  const invitee = (m.invitedAttendees ?? []).find(
    (a) => a.email.toLowerCase() === label.toLowerCase(),
  );
  return invitee?.displayName || label;
}

/**
 * `product` is the sender's product name in both forms — plain for the text
 * part, escaped once for the hand-built HTML (see the header note). Passed in
 * rather than read from env, because on a multi-tenant install the name
 * belongs to the sender's org, not to the process.
 */
function renderTranscriptSection(m: Meeting, product: ProductName): { html: string; text: string } {
  const segs = m.transcript ?? [];
  if (segs.length === 0) return { html: "", text: "" };
  // One row per speaker TURN, not per 15-second ASR fragment — the same
  // grouping the app's transcript pane and the .md export use, so the email
  // reads as a conversation instead of a machine log.
  const index = speakerIndex(segs);
  const inferred = inferredSpeakerLabels(segs);
  const turns = groupIntoTurns(segs, { index });
  const shown = turns.slice(0, TRANSCRIPT_TURN_CAP);
  const truncated = turns.length - shown.length;

  const rows = shown
    .map((turn) => {
      const speaker = prettySpeaker(
        m,
        displayTranscriptSpeaker(m, turn.segments[0], inferred, index),
      );
      const ts = formatClock(turn.tStart);
      const body = turn.segments.map((s: TranscriptSegment) => s.text).join(" ");
      return `<tr>
  <td valign="top" style="padding:6px 10px 6px 0;color:${MUTED};font-size:12px;white-space:nowrap;font-family:${FONT_STACK}">${escapeHtml(ts)}</td>
  <td valign="top" style="padding:6px 0;font-size:13px;color:${INK};line-height:1.55;font-family:${FONT_STACK}"><strong style="color:${INK}">${escapeHtml(speaker)}</strong><br>${escapeHtml(body)}</td>
</tr>`;
    })
    .join("");

  const truncNote = truncated
    ? `<p style="margin:12px 0 0;font-size:12px;color:${MUTED}">And ${truncated} more turn${truncated === 1 ? "" : "s"}. Read the full transcript in ${product.html}.</p>`
    : "";

  const html =
    sectionHeading("Transcript") +
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse">${rows}</table>` +
    truncNote;

  const textLines: string[] = ["", "TRANSCRIPT"];
  for (const turn of shown) {
    const speaker = prettySpeaker(
      m,
      displayTranscriptSpeaker(m, turn.segments[0], inferred, index),
    );
    const body = turn.segments.map((s: TranscriptSegment) => s.text).join(" ");
    textLines.push(`[${formatClock(turn.tStart)}] ${speaker}: ${body}`);
  }
  if (truncated) {
    textLines.push(`And ${truncated} more turn${truncated === 1 ? "" : "s"}. Read the full transcript in ${product.name}.`);
  }
  return { html, text: textLines.join("\n") };
}

function renderRecordingSection(
  m: Meeting,
  shareUrl: string,
  product: ProductName,
): { html: string; text: string } {
  const count = m.recordings?.length ?? 0;
  if (count === 0) return { html: "", text: "" };
  const label =
    count > 1
      ? `Watch the ${count} recordings in ${product.name}`
      : `Watch the recording in ${product.name}`;
  const labelHtml =
    count > 1
      ? `Watch the ${count} recordings in ${product.html}`
      : `Watch the recording in ${product.html}`;
  const heading = count > 1 ? "Recordings" : "Recording";
  const html =
    sectionHeading(heading) +
    `<p style="margin:0;font-size:14px;line-height:1.55;color:${INK}">` +
    `<a href="${escapeHtml(shareUrl)}" style="${A_STYLE}">${labelHtml} &rarr;</a>` +
    `</p>`;
  const text = `\n${heading.toUpperCase()}\n${label}: ${shareUrl}`;
  return { html, text };
}

/** Compact mm:ss (matches the app's transcript formatting). */
function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

export interface RenderedEmail {
  html: string;
  text: string;
  subject: string;
}

/**
 * Pure renderer — no env, no network. `subject` is `[<product>] <title>` with a
 * safe fallback; HTML is table-based (Outlook / Gmail render flexbox
 * inconsistently, tables are boring but universal).
 */
export function renderMeetingShareEmail(payload: ShareEmailPayload): RenderedEmail {
  const { meeting, fromName, fromEmail, include, message, shareUrl } = payload;

  // The SENDER's identity, not the process's: on a multi-tenant install two
  // orgs share one container and must not share a letterhead. Resolved per
  // call rather than at module load — an org can rename itself between two
  // sends, and there is no restart in between.
  const identity = payload.brand ?? brand();
  const NAME = identity.name;
  const BYLINE = identity.byline;
  /** Same name, escaped once — this file hand-builds HTML (see the header note). */
  const NAME_HTML = escapeHtml(NAME);
  const product: ProductName = { name: NAME, html: NAME_HTML };

  const recap = payload.kind === "recap";
  const title = meeting.title?.trim() || "Meeting recap";
  const subject = `[${NAME}] ${title}`;

  // Attribution device. BRAND_BYLINE="none" drops it entirely. The parent
  // orange is reserved for the shipped "Codefox" (splitByline) — custom text
  // takes the wrapper's own foreground, which is the readable colour here.
  const { prefix, attributed, orange } = splitByline(BYLINE);
  const bylineColor = orange ? BRAND.byline.codefox : BRAND.machine.foreground;
  const bylineHtml = BYLINE
    ? `<p style="margin:0 0 8px;font-size:11.5px;color:${BRAND.byline.byDark}">${escapeHtml(prefix)}<b style="font-family:${FONT_DISPLAY};font-weight:600;color:${bylineColor}">${escapeHtml(attributed)}</b></p>`
    : "";

  // The arctic head mark, served by the app itself (public/brand/arctic-mark.png,
  // rasterized from the documented copy public/brand/arctic.svg of
  // @codefox/brand assets/den/v9/arctic.svg; Gmail strips SVG, so emails get the
  // PNG). No third-party asset host, and a client that blocks images still
  // shows the text eyebrow next to it (alt is empty on purpose; the eyebrow
  // carries the name).
  let origin = "";
  try {
    origin = new URL(shareUrl).origin;
  } catch {
    /* malformed share URL — skip the logo */
  }
  // A white-labelled install must not email the Arctic fox. Its own mark is
  // used when it can survive an inbox — Gmail strips SVG, so a custom SVG mark
  // means no image at all and the text eyebrow carries the name on its own,
  // which is exactly the no-images case this header was already built for.
  // A tenant's uploaded logo is a data: URL, which no mail client renders —
  // it falls out at the `mailable` test below, exactly like a custom SVG, and
  // the text eyebrow carries the name on its own.
  const ownMark = identity.mark !== DEFAULT_BRAND.mark;
  const markUrl = ownMark ? identity.mark : NAME === DEFAULT_BRAND.name ? withBasePath("/brand/arctic-mark.png") : "";
  const mailable = /\.(png|jpe?g|gif|webp)(\?|$)/i.test(markUrl);
  const markSrc = /^https?:\/\//i.test(markUrl) ? markUrl : origin ? origin + markUrl : "";

  const summary = include.summary ? renderSummarySection(meeting) : { html: "", text: "" };
  const notes = include.notes !== false ? renderNotesSection(meeting) : { html: "", text: "" };
  const transcript = include.transcript
    ? renderTranscriptSection(meeting, product)
    : { html: "", text: "" };
  const recording = include.recording
    ? renderRecordingSection(meeting, shareUrl, product)
    : { html: "", text: "" };

  const messageHtml = message?.trim()
    ? `<p style="margin:0 0 20px;padding:12px 14px;background:${CHIP_BG};border-radius:8px;font-size:14px;line-height:1.55;color:${INK}">${nl2br(escapeHtml(message))}</p>`
    : "";

  const orgLabel = meeting.visibility === "private" ? "private" : "shared with your organization";

  const footerHtml = recap
    ? `<p style="margin:0 0 4px;font-size:11px;color:${FOOTER_MUTED}">This meeting is ${escapeHtml(orgLabel)}.</p>
              <p style="margin:0;font-size:11px;color:${FOOTER_MUTED}">${payload.reason === "owner" ? `You&rsquo;re receiving this because the meeting&rsquo;s owner sends its recap to the people they invited.` : `You&rsquo;re receiving this because you turned on meeting recaps in ${NAME_HTML}.`}${
                payload.settingsUrl && payload.reason !== "owner"
                  ? ` <a href="${escapeHtml(payload.settingsUrl)}" style="color:${FOOTER_MUTED};text-decoration:underline">Turn them off</a>.`
                  : ""
              }</p>`
    : `<p style="margin:0 0 4px;font-size:11px;color:${FOOTER_MUTED}">Sent by ${escapeHtml(fromName)} (${escapeHtml(fromEmail)}) &middot; this meeting is ${escapeHtml(orgLabel)}.</p>
              <p style="margin:0;font-size:11px;color:${FOOTER_MUTED}">You&rsquo;re receiving this because ${escapeHtml(fromName)} shared it with you.</p>`;

  const brandLook: EmailBrand = {
    ...productEmailBrand("recall", { name: NAME, descriptor: recap ? "Meeting recap" : "Meeting notes" }),
    ...(mailable && markSrc ? { markUrl: markSrc } : {}),
  };
  const html = emailShell({
    brand: brandLook,
    preheader: metaLine(meeting),
    title,
    titleSize: 24,
    width: 600,
    bodyHtml: `<div style="font-size:12px;color:${MUTED};margin:-10px 0 16px">${escapeHtml(metaLine(meeting))}</div>
              <div style="margin:0 0 22px">${emailButton(brandLook, { url: shareUrl, label: `Open in ${NAME}` }, { compact: true })}</div>
              ${messageHtml}
              ${summary.html}
              ${notes.html}
              ${transcript.html}
              ${recording.html}
              <hr style="border:0;border-top:1px solid ${BORDER};margin:28px 0 14px">
              <p style="margin:0;font-size:13px;color:${INK}">
                <a href="${escapeHtml(shareUrl)}" style="${A_STYLE}">View in ${NAME_HTML} &rarr;</a>
              </p>`,
    footerHtml: `${bylineHtml}
              ${footerHtml}`,
  });

  const textParts: string[] = [
    recap ? `${NAME}: meeting recap` : `${NAME}: meeting notes`,
    recap
      ? payload.reason === "owner"
        ? `The meeting's owner sends its recap to the people they invited.`
        : `You turned on meeting recaps in ${NAME}.`
      : `Sent by ${fromName} <${fromEmail}>`,
    ``,
    title,
    metaLine(meeting),
    ``,
  ];
  if (message?.trim()) {
    textParts.push(message.trim(), "");
  }
  if (summary.text) textParts.push(summary.text, "");
  if (notes.text) textParts.push(notes.text, "");
  if (transcript.text) textParts.push(transcript.text, "");
  if (recording.text) textParts.push(recording.text, "");
  textParts.push(
    "",
    `View in ${NAME}: ${shareUrl}`,
    ...(recap && payload.settingsUrl && payload.reason !== "owner" ? [`Turn recaps off: ${payload.settingsUrl}`] : []),
    "",
    [NAME, BYLINE].filter(Boolean).join(", "),
  );

  return { html, text: textParts.join("\n"), subject };
}

export type SendResult = { id: string; count: number } | { error: string };

/**
 * POST to Resend. Reads env at send-time (so a late-configured key is picked up
 * without a restart) and throws a clean Error if either var is missing. Returns
 * an error-shaped object on provider failure — the caller decides the HTTP
 * status.
 */
/** Whether a send would put any of the meeting's content in the message. */
export function carriesContent(payload: Pick<ShareEmailPayload, "include">): boolean {
  const i = payload.include;
  return i.summary || i.transcript || i.recording || i.notes !== false;
}

export async function sendMeetingShareEmail(
  payload: ShareEmailPayload,
  /**
   * Resend's `Idempotency-Key`: the provider drops a second request with the
   * same key (for 24 hours), so a send that went out before its process died
   * is not sent again when the caller retries. Recaps pass one per
   * (meeting, person); a person-initiated share has no natural key.
   */
  opts: { idempotencyKey?: string } = {},
): Promise<SendResult> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const from = process.env.RESEND_FROM_EMAIL?.trim();
  if (!apiKey || !from) {
    throw new Error("Email is not configured (RESEND_API_KEY / RESEND_FROM_EMAIL).");
  }

  // Notes never leave by email except in the recap, which lib/recap-email.ts sends
  // only to the workspace's own active members. Anything else (the "you now have
  // access" notice) carries no content, and a send that would is refused here,
  // whoever the caller is (lib/email-notes.ts).
  if (payload.kind !== "recap" && carriesContent(payload)) {
    return { error: "Meeting notes are never sent by email." };
  }

  // A playground guest's address is a placeholder, never a mailbox (lib/playground.ts).
  const recipients = payload.recipients.filter((r) => !isGuestAddress(r));
  if (recipients.length === 0 && payload.recipients.length > 0) return { error: PLAYGROUND_GUEST_EMAIL_REFUSAL };

  const rendered = renderMeetingShareEmail(payload);

  const recap = payload.kind === "recap";
  const body = {
    from,
    to: recipients,
    // A recap has no human sender to reply to.
    ...(recap ? {} : { reply_to: payload.fromEmail }),
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
    // A person who turned recaps on can turn them off: the footer says where, and so does the header,
    // which puts the same link beside the sender's name in Gmail and Apple Mail. It opens their settings,
    // so it makes no one-click promise.
    ...(recap && payload.settingsUrl && payload.reason !== "owner" ? { headers: unsubscribeHeaders(payload.settingsUrl) } : {}),
  };

  try {
    // A share is a person's own mail, with their address to reply to; a recap is the machine's.
    const { id } = await sendResendEmail(body, { apiKey, idempotencyKey: opts.idempotencyKey, byPerson: !recap });
    return { id, count: recipients.length };
  } catch (e) {
    // Never log recipients. A refusal reads as the provider's own message where it gave one.
    if (e instanceof ResendError && e.status !== undefined) {
      return { error: e.providerMessage ?? `Resend error ${e.status}` };
    }
    return { error: e instanceof Error ? e.message : "network error" };
  }
}
