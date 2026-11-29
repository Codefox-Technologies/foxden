import type { Frame, Locator, Page } from "playwright";
import { config } from "../../config.js";
import type { BotSpec } from "../../types.js";
import { sleep } from "../async.js";
import { pageHasVirtualCamera } from "../camera.js";
import type { ChatMessage, JoinModule, JoinProgress } from "./types.js";
import type { SpeakerRead } from "./meetSpeaker.js";
import { serializedPageCall } from "./pageEvaluate.js";
import { setVideoTilesHidden } from "./videoTiles.js";
import { zoomSpeakerEvaluationSource, ZOOM_SPEAKER_SELECTORS } from "./zoomSpeaker.js";
import { normalizeZoomJoinUrl, zoomMeetingId } from "./zoomUrl.js";
import { signInToZoom, zoomCredentialsRefused } from "./zoomSignIn.js";
import { connectedEmail, contextHasZoomSession } from "../../profile.js";
import { sameMicrosoftIdentity, seedMicrosoftSession } from "../../microsoftSession.js";
import { BOT_NAME } from "../../brand.js";

/**
 * Zoom web-client join. Selector maintenance lives here (RUNBOOK §5).
 *
 * Two things make Zoom structurally unlike Meet and Teams, and both are why
 * this file is shaped the way it is:
 *
 * 1. **The client can live in an iframe.** A `/wc/join/` URL renders in the
 *    top frame, but the launcher path (`/j/` → "Join from Your Browser")
 *    mounts the client inside `#webclient`. Every read and click below goes
 *    through `zoomFrame`, which resolves whichever of the two is live on this
 *    page, so one code path serves both.
 * 2. **Being admitted is not being connected to the audio.** Zoom's browser
 *    client joins the meeting silent until something answers its "Join Audio
 *    by Computer" prompt: the tab plays nothing, the PulseAudio sink records
 *    silence, and the call produces a perfectly successful EMPTY transcript.
 *    `connectZoomAudio` is therefore part of the join, not a nicety.
 */

const NAME_INPUT_SELECTOR =
  '#input-for-name, #inputname, input[aria-label="Your Name"], ' +
  'input[placeholder="Your Name"], input[placeholder*="your name" i]';
const PASSCODE_INPUT_SELECTOR =
  '#input-for-pwd, #inputpasscode, input[aria-label*="passcode" i], ' +
  'input[placeholder*="passcode" i], input[placeholder*="password" i]';
const JOIN_BUTTON_SELECTOR =
  '#joinBtn, button.preview-join-button, button[class*="preview-join"], ' +
  'button:has-text("Join"), button:has-text("Join Meeting")';
const LEAVE_SELECTOR =
  '[class*="footer__leave-btn"], button[aria-label="Leave"], ' +
  'button[aria-label*="Leave" i], button:has-text("Leave")';
const IN_CALL_SELECTOR =
  `${LEAVE_SELECTOR}, #foot-bar, [class*="footer-button__participants"], ` +
  '[class*="footer-button__chat"], [class*="speaker-active-container"], ' +
  '[class*="gallery-video-container"], #wc-content, #sharee-container';
const PARTICIPANTS_BUTTON_SELECTOR =
  '[class*="footer-button__participants"], button[aria-label*="participants list pane" i], ' +
  'button[aria-label*="Participants" i], #participant';
const PARTICIPANTS_COUNT_SELECTOR =
  '[class*="footer-button__number-counter"], [class*="participants-header__count"]';
const PARTICIPANTS_PANEL_SELECTOR =
  '[class*="participants-section-container"], [class*="participants-ul"], ' +
  '#participants-ul, [aria-label*="participants list" i][role="region"]';
const CHAT_BUTTON_SELECTOR =
  '[class*="footer-button__chat"], button[aria-label*="chat panel" i], ' +
  'button[aria-label*="Chat" i], #chat';
const CHAT_INPUT_SELECTOR =
  '#chatTextarea, [class*="chat-box__chat-textarea"] textarea, ' +
  'textarea[aria-label*="Type message here" i], ' +
  'div[contenteditable="true"][aria-label*="Type message" i], ' +
  'div[contenteditable="true"][aria-label*="message" i]';
const CHAT_PANEL_SELECTOR =
  '#chat-list-content, [class*="chat-container"], [class*="chat-virtualized-list"]';
const MORE_BUTTON_SELECTOR =
  '[class*="footer-button-more"], button[aria-label*="More meeting control" i], ' +
  'button[aria-label="More"]';
const CAPTIONS_BUTTON_SELECTOR =
  '[class*="footer-button__cc"], button[aria-label*="Captions" i], ' +
  'button[aria-label*="Closed Caption" i], button[aria-label*="Live Transcript" i]';
const CAPTIONS_REGION_SELECTOR = ZOOM_SPEAKER_SELECTORS.captionRegion;
const MIC_BUTTON_SELECTOR =
  '[class*="footer-button__button"][aria-label*="mute" i], ' +
  'button[aria-label="Mute"], button[aria-label="Unmute"], ' +
  '#preview-audio-control-button, [class*="preview-audio-control"] button, #audioOptionMenu';
const CAMERA_BUTTON_SELECTOR =
  'button[aria-label="Start Video"], button[aria-label="Stop Video"], ' +
  'button[aria-label*="video" i][class*="footer-button"], ' +
  '#preview-video-control-button, [class*="preview-video-control"] button';
const JOIN_AUDIO_SELECTOR =
  '[class*="join-audio-by-voip__join-btn"], button:has-text("Join Audio by Computer"), ' +
  'button[aria-label*="Join Audio by Computer" i], button:has-text("Join with Computer Audio")';

const WAITING_ROOM_PHRASES = [
  "please wait, the meeting host will let you in soon",
  "waiting for the host to let you in",
  "you are in the waiting room",
];
const WAITING_FOR_HOST_PHRASES = [
  "waiting for the host to start this meeting",
  "the meeting has not started",
  "please wait for the host to start this meeting",
];
const DENIED_PHRASES = [
  "you have been removed by the host",
  "the host has denied your request to join",
  "host removed you from the waiting room",
  "you were removed from the waiting room",
];
const SIGNIN_PHRASES = [
  "this meeting is for authorized attendees only",
  "sign in to join this meeting",
  "please sign in to join",
  "you need to sign in to join this meeting",
  "authorized attendees only",
];
const REGISTRATION_PHRASES = [
  "this meeting requires registration",
  "register to join",
  "registration is required to join",
];
const PASSCODE_PHRASES = [
  "the meeting passcode is incorrect",
  "the passcode you entered is incorrect",
  "wrong meeting passcode",
  "invalid passcode",
];
const BAD_LINK_PHRASES = [
  "this meeting link is invalid",
  "invalid meeting id",
  "the meeting id is not valid",
  "this meeting id is not valid",
];
const ENDED_PHRASES = [
  "this meeting has been ended by host",
  "this meeting has been ended",
  "the meeting has ended",
  "host has ended this meeting",
  "you have been removed from this meeting",
];
const WEB_CLIENT_DISABLED_PHRASES = [
  "your account does not support joining from a browser",
  "the web client is not enabled",
  "joining from your browser is not supported",
];
const TRANSIENT_PHRASES = [
  "connecting to the meeting",
  "the network connection is unstable",
  "reconnecting",
];

const END_SCREEN_SELECTOR = '[class*="meeting-end"], #error-for-meeting, [class*="leave-meeting-container"]';

const JOIN_TIMEOUT_MS = 10 * 60_000;
/** How long Zoom may take to auto-fill an embedded `pwd` before we give up. */
const PASSCODE_GRACE_MS = 20_000;
/** The branded tile is worth a bounded wait, never a failed join (cf. Teams). */
const ZOOM_CAMERA_GRACE_MS = 15_000;

/**
 * Contract-stable user-facing causes. Zoom joins as a guest with a typed name,
 * so — exactly as on Teams — none of these may contain the phrases that make
 * MeetingView offer the Google-account remedy on a Meet failure.
 */
export const ZOOM_DENIED_CAUSE =
  "The host denied the notetaker's request to join from the Zoom waiting room. " +
  "Try again and ask the host to admit it: Zoom lists it under Participants → Waiting Room.";
export const ZOOM_SIGNIN_CAUSE =
  `This Zoom meeting only admits signed-in (or domain-restricted) attendees, and ` +
  `the notetaker joins as a guest. Ask the host to allow guest participants for this meeting.`;
export const ZOOM_REGISTRATION_CAUSE =
  "This Zoom meeting requires registration, which the notetaker cannot complete. " +
  "Ask the host for a direct join link, or register the notetaker and paste the " +
  "personal join link it is emailed.";
/**
 * The two passcode causes and the sign-in cause below lead with a fixed clause
 * the app matches on (`lib/meeting-connection-ui.ts`) to offer a passcode box or
 * the host-setting explanation — keep those openings stable.
 */
export const ZOOM_PASSCODE_CAUSE =
  "Zoom asked for a meeting passcode the link did not carry. Enter the passcode in " +
  "the app and try again, or paste the full invite link: the one containing `?pwd=`.";
export const ZOOM_PASSCODE_WRONG_CAUSE =
  "Zoom rejected the meeting passcode. Check the passcode on the invite, enter it in " +
  "the app and try again.";
export const ZOOM_WEB_AUTH_CAUSE =
  `Zoom sent the notetaker to its sign-in page: this meeting only lets signed-in Zoom users ` +
  "join from a browser. Sign the bot into Zoom on the app's Connect page, or ask the host " +
  "to turn off \"Only authenticated meeting participants and webinar attendees can join\".";
/** Same opening as above: the app matches it (isZoomSignInRequired). */
export const ZOOM_SESSION_EXPIRED_CAUSE =
  `Zoom sent the notetaker to its sign-in page although its Zoom account is connected: the ` +
  "session expired, or the host only admits its own domain. Sign the bot into Zoom again " +
  "on the app's Connect page, then try again.";
/** Same opening as above: the app matches it (isZoomSignInRequired). */
export const ZOOM_SIGNIN_FAILED_CAUSE =
  `Zoom sent the notetaker to its sign-in page and the configured Zoom account could not ` +
  "sign in: a wrong email or password, an SSO account, or Zoom asked for a verification " +
  "code. Check the bot's Zoom sign-in on the Connect page.";
export const ZOOM_BAD_LINK_CAUSE =
  "Zoom rejected the meeting link. Double-check the full current join link, including " +
  "its query parameters.";
export const ZOOM_ENDED_CAUSE =
  "The Zoom meeting had already ended (or had not been started by its host) when the " +
  "notetaker tried to join.";
export const ZOOM_WEB_CLIENT_CAUSE =
  "This Zoom account does not allow joining from a browser, which is the only way the " +
  "notetaker can join. Ask the host's Zoom administrator to enable the web client " +
  "(Settings → In Meeting (Advanced) → Show a \"Join from your browser\" link).";
export const ZOOM_WAITING_ROOM_TIMEOUT_CAUSE =
  `Timed out in the Zoom waiting room: nobody admitted the notetaker. Ask the host to ` +
  "admit it from Participants → Waiting Room, or to turn the waiting room off for this meeting.";
export const ZOOM_PREJOIN_TIMEOUT_CAUSE =
  "Timed out before Zoom's join screen rendered. Check the full meeting link and the " +
  "join screenshot in the bot debug directory.";
export const ZOOM_SERVER_CAUSE =
  "Zoom returned a server error while opening the meeting. Try joining again; if it " +
  "persists, check Zoom's service status.";

export const ZOOM_JOIN_FAILURE_REASONS = [
  ZOOM_DENIED_CAUSE,
  ZOOM_SIGNIN_CAUSE,
  ZOOM_REGISTRATION_CAUSE,
  ZOOM_PASSCODE_CAUSE,
  ZOOM_PASSCODE_WRONG_CAUSE,
  ZOOM_WEB_AUTH_CAUSE,
  ZOOM_SESSION_EXPIRED_CAUSE,
  ZOOM_SIGNIN_FAILED_CAUSE,
  ZOOM_BAD_LINK_CAUSE,
  ZOOM_ENDED_CAUSE,
  ZOOM_WEB_CLIENT_CAUSE,
  ZOOM_WAITING_ROOM_TIMEOUT_CAUSE,
  ZOOM_PREJOIN_TIMEOUT_CAUSE,
  ZOOM_SERVER_CAUSE,
] as const;

interface ZoomPageSignalsConfig {
  waitingRoomPhrases: string[];
  waitingForHostPhrases: string[];
  deniedPhrases: string[];
  signinPhrases: string[];
  registrationPhrases: string[];
  passcodePhrases: string[];
  badLinkPhrases: string[];
  endedPhrases: string[];
  webClientPhrases: string[];
  transientPhrases: string[];
}

export type ZoomTerminalKind =
  | "denied"
  | "signin"
  | "registration"
  | "passcode"
  | "bad_link"
  | "ended"
  | "web_client";

export interface ZoomPageSignals {
  waitingRoom: boolean;
  waitingForHost: boolean;
  transient: boolean;
  terminal: null | { kind: ZoomTerminalKind; phrase: string };
}

const PAGE_SIGNALS_CONFIG: ZoomPageSignalsConfig = {
  waitingRoomPhrases: WAITING_ROOM_PHRASES,
  waitingForHostPhrases: WAITING_FOR_HOST_PHRASES,
  deniedPhrases: DENIED_PHRASES,
  signinPhrases: SIGNIN_PHRASES,
  registrationPhrases: REGISTRATION_PHRASES,
  passcodePhrases: PASSCODE_PHRASES,
  badLinkPhrases: BAD_LINK_PHRASES,
  endedPhrases: ENDED_PHRASES,
  webClientPhrases: WEB_CLIENT_DISABLED_PHRASES,
  transientPhrases: TRANSIENT_PHRASES,
};

/**
 * Closure-free body classifier evaluated once per join tick.
 *
 * Terminal causes are ordered by how specific the sentence is, not by severity:
 * a waiting-room screen that then says "removed by the host" is a denial, and a
 * passcode prompt is only terminal once Zoom says the passcode was WRONG (an
 * empty prompt is handled by the join loop, which still has a `pwd` to spend).
 */
export function readZoomPageSignals(cfg: ZoomPageSignalsConfig): ZoomPageSignals {
  const text = document.body?.innerText || document.body?.textContent || "";
  const lower = text.toLowerCase();
  const match = (phrases: string[]): string | null => {
    for (const phrase of phrases) {
      if (lower.includes(phrase.toLowerCase())) return phrase;
    }
    return null;
  };

  const denied = match(cfg.deniedPhrases);
  const registration = match(cfg.registrationPhrases);
  const signin = match(cfg.signinPhrases);
  const passcode = match(cfg.passcodePhrases);
  const badLink = match(cfg.badLinkPhrases);
  const webClient = match(cfg.webClientPhrases);
  const ended = match(cfg.endedPhrases);

  const terminal = denied
    ? { kind: "denied" as const, phrase: denied }
    : registration
      ? { kind: "registration" as const, phrase: registration }
      : signin
        ? { kind: "signin" as const, phrase: signin }
        : passcode
          ? { kind: "passcode" as const, phrase: passcode }
          : badLink
            ? { kind: "bad_link" as const, phrase: badLink }
            : webClient
              ? { kind: "web_client" as const, phrase: webClient }
              : ended
                ? { kind: "ended" as const, phrase: ended }
                : null;

  return {
    waitingRoom: match(cfg.waitingRoomPhrases) !== null,
    waitingForHost: match(cfg.waitingForHostPhrases) !== null,
    transient: match(cfg.transientPhrases) !== null,
    terminal,
  };
}

function pageSignalsEvaluationSource(): string {
  return serializedPageCall(readZoomPageSignals, PAGE_SIGNALS_CONFIG);
}

async function zoomPageSignals(page: Page): Promise<ZoomPageSignals> {
  const frame = zoomFrame(page);
  return frame
    .evaluate<ZoomPageSignals>(pageSignalsEvaluationSource())
    .catch(() => ({
      waitingRoom: false,
      waitingForHost: false,
      transient: false,
      terminal: null,
    }));
}

/**
 * The frame the Zoom client is actually in.
 *
 * The launcher path mounts it inside `#webclient`; a direct `/wc/join/` URL
 * renders in the top frame. Resolved per call rather than cached: Zoom
 * navigates the client frame mid-join (pre-join → meeting), which detaches the
 * frame object a cache would still be holding.
 *
 * Only a frame whose PATH is the web client counts. The in-meeting client
 * (app.zoom.us/wc/<id>/join, top frame) embeds Zoom's whiteboard dashboard as
 * an iframe on app.zoom.us/wb/embed/..., and matching any zoom.us frame
 * handed every in-call read (speaker, roster, chat) that empty iframe: every
 * Zoom transcript line read "Speaker" and the participant list stayed empty.
 */
export function zoomFrame(page: Page): Frame {
  const main = page.mainFrame();
  const isClientPath = (url: string): boolean => {
    try {
      return new URL(url).pathname.startsWith("/wc/");
    } catch {
      return false;
    }
  };
  try {
    for (const frame of page.frames()) {
      if (frame === main) continue;
      if (frame.isDetached?.()) continue;
      if ((frame.name?.() || "") === "webclient") return frame;
      if (isClientPath(frame.url() || "")) return frame;
    }
  } catch {
    /* a page mid-navigation answers with the main frame */
  }
  return main;
}

const zoomBotNames = new WeakMap<Page, string>();
const zoomRosters = new WeakMap<Page, Set<string>>();
/** Pages whose profile carries the bot's Zoom account (see real.ts). */
const zoomSignedInPages = new WeakSet<Page>();

export function markZoomSignedIn(page: Page): void {
  zoomSignedInPages.add(page);
}

export const zoom: JoinModule = {
  async join(
    page: Page,
    spec: BotSpec,
    onProgress?: (s: JoinProgress) => void | Promise<void>,
    signal?: AbortSignal,
  ): Promise<void> {
    zoomBotNames.set(page, spec.botName);
    const target = normalizeZoomJoinUrl(spec.meetingUrl);
    const id = zoomMeetingId(target);
    console.log(`[zoom] joining ${id ? `meeting ${id}` : "meeting"} via the web client`);

    const response = await page.goto(target, {
      waitUntil: "domcontentloaded",
      timeout: 60_000,
    });
    if (response && response.status() >= 500) throw new Error(ZOOM_SERVER_CAUSE);
    await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});

    const deadline = Date.now() + JOIN_TIMEOUT_MS;
    let joinClicked = false;
    let everJoinClicked = false;
    let waitingSignaled = false;
    let transientLogged = false;
    let passcodePendingSince = 0;
    let signInAttempted = false;
    // Signed in by THIS join with the configured account, as opposed to a
    // Connect session in the profile: a sign-in wall after it is the
    // configured account's failure, so the cause points at Settings → Install.
    let signedInWithCredentials = false;
    // The address to sign in with: the configured one, else the one the Zoom
    // account was connected with.
    const zoomEmail = (): string => config.zoomEmail || connectedEmail("zoom") || "";
    const canSignIn = (): boolean => {
      if (signInAttempted) return false;
      const email = zoomEmail();
      if (!email) return false;
      if (config.zoomPassword && !zoomCredentialsRefused(email, config.zoomPassword)) return true;
      // A Zoom account that signs in with Microsoft needs no Zoom password
      // when the Teams account is the same address: it borrows that
      // Microsoft sign-in below.
      return sameMicrosoftIdentity(email);
    };
    /** Sign in once with the configured account, then open the meeting again. False when aborted. */
    const signInAndReopen = async (): Promise<boolean> => {
      signInAttempted = true;
      const email = zoomEmail();
      // Same address only: lend this join's browser the Teams account's
      // Microsoft sign-in before Zoom sends it to Microsoft, so the hop
      // answers itself (microsoftSession.ts).
      if (sameMicrosoftIdentity(email)) await seedMicrosoftSession(page.context(), email);
      const signedIn = await signInToZoom(page, email, config.zoomPassword || "", signal, {
        confirmSession: () => contextHasZoomSession(page.context()),
      });
      if (signal?.aborted) return false;
      if (!signedIn) throw new Error(ZOOM_SIGNIN_FAILED_CAUSE);
      signedInWithCredentials = true;
      zoomSignedInPages.add(page);
      joinClicked = false;
      await page.goto(target, { waitUntil: "domcontentloaded", timeout: 60_000 });
      await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
      return true;
    };
    const signInWallCause = (): string => {
      const refused =
        !!config.zoomEmail && !!config.zoomPassword && zoomCredentialsRefused(config.zoomEmail, config.zoomPassword);
      if (signedInWithCredentials || refused) return ZOOM_SIGNIN_FAILED_CAUSE;
      return zoomSignedInPages.has(page) ? ZOOM_SESSION_EXPIRED_CAUSE : ZOOM_WEB_AUTH_CAUSE;
    };

    while (Date.now() < deadline) {
      if (signal?.aborted) return;

      await dismissZoomInterstitials(page);
      const frame = zoomFrame(page);
      const signals = await zoomPageSignals(page);

      // Admission is structural: Zoom's waiting room renders none of the
      // in-call footer, so a footer sighting that is not contradicted by a
      // waiting-room sentence is the real thing. The pre-join controls are a
      // hard negative — Zoom keeps the client's shell mounted around them, and
      // some of the footer container ids exist on that screen too.
      const prejoinVisible =
        (await isVisible(frame, NAME_INPUT_SELECTOR, 250)) ||
        (await isVisible(frame, PASSCODE_INPUT_SELECTOR, 250));
      const inCall =
        !prejoinVisible &&
        (await isVisible(frame, IN_CALL_SELECTOR, 350)) &&
        !signals.waitingRoom &&
        !signals.waitingForHost;
      if (inCall) {
        await settleIntoCall(page, signal);
        return;
      }

      // The account's "only authenticated participants" setting does not render
      // a sentence in the client — it navigates the whole tab to Zoom's sign-in
      // page, where the loop would otherwise sit out the full join deadline.
      // With the bot's Zoom email and password configured, sign in once and
      // open the meeting again; without them, or on a second visit, fail fast.
      if (isZoomSignInRedirect(page.url())) {
        if (canSignIn()) {
          console.log("[zoom] Zoom asked the notetaker to sign in; signing in with the configured Zoom account");
          if (!(await signInAndReopen())) return;
          continue;
        }
        throw new Error(signInWallCause());
      }
      // The same wall drawn inside the client instead ("authorized attendees
      // only"): there is no form on this page, so go to Zoom's own sign-in
      // page and take the same one attempt. A wall that stays after it is the
      // host admitting only its own domain, which no account of ours passes.
      if (signals.terminal?.kind === "signin" && canSignIn()) {
        console.log("[zoom] Zoom only admits signed-in attendees; signing in with the configured Zoom account");
        await page.goto(ZOOM_SIGNIN_URL, { waitUntil: "domcontentloaded", timeout: 60_000 });
        if (!(await signInAndReopen())) return;
        continue;
      }
      if (signals.terminal) throw new Error(causeFor(signals.terminal.kind));
      if (signals.transient && !transientLogged) {
        transientLogged = true;
        console.warn("[zoom] Zoom reported a transient connection state; retrying within the join deadline");
      }

      if (!joinClicked) {
        const nameInput = frame.locator(NAME_INPUT_SELECTOR).first();
        let nameReady = false;
        const nameVisible = await nameInput.isVisible({ timeout: 300 }).catch(() => false);
        if (nameVisible) {
          const current = await nameInput.inputValue().catch(() => "");
          if (current.trim() !== spec.botName) {
            await nameInput.fill(spec.botName).catch(() => {});
          }
          nameReady =
            (await nameInput.inputValue().catch(() => "")).trim() === spec.botName;
        }
        // A passcode field Zoom has not filled from the link's `pwd` is a join
        // this bot cannot complete — but only after a grace period, because the
        // field renders before the auto-fill lands.
        // A passcode the user typed into Arctic is the numeric one from the
        // invite — what this field wants, unlike the link's encoded `pwd`.
        let passcodeState = await readZoomPasscodeState(frame);
        if (passcodeState === "empty" && spec.passcode) {
          await frame.locator(PASSCODE_INPUT_SELECTOR).first().fill(spec.passcode).catch(() => {});
          passcodeState = await readZoomPasscodeState(frame);
        }

        // Signed in, Zoom names the bot from its account and may not draw (or
        // may lock) the name field — the rename above is best-effort, not a gate.
        // The same holds on the passcode step Zoom shows after the first Join:
        // it asks for the passcode alone, with no name field to fill.
        if (zoomSignedInPages.has(page) || zoomPasscodeStep(nameVisible, passcodeState)) {
          nameReady = true;
        }
        const passcodeWait = zoomPasscodeWait(
          passcodeState === "empty",
          passcodePendingSince,
          Date.now(),
        );
        passcodePendingSince = passcodeWait.pendingSince;
        if (passcodeWait.giveUp) throw new Error(ZOOM_PASSCODE_CAUSE);

        const joinButton = frame.locator(JOIN_BUTTON_SELECTOR).first();
        const ready =
          nameReady &&
          !passcodeWait.hold &&
          (await joinButton.isVisible({ timeout: 300 }).catch(() => false)) &&
          (await joinButton.isEnabled().catch(() => false));
        if (ready) {
          // Pre-join device state is best-effort on Zoom — the /wc/join screen
          // often has no device controls at all — so it never gates the click.
          // `settleIntoCall` is what actually guarantees the microphone is off.
          await driveZoomPreviewDevices(page);
          const clicked = await joinButton
            .click({ timeout: 3_000 })
            .then(() => true)
            .catch(() => false);
          if (clicked) {
            joinClicked = true;
            everJoinClicked = true;
          }
        }
      }

      // Both "the host hasn't started it" and "you're in the waiting room" are
      // the same thing to the app: admitted by a human, not by us.
      if (!waitingSignaled && (signals.waitingRoom || signals.waitingForHost)) {
        waitingSignaled = true;
        await onProgress?.("waiting_admission");
      }

      // Zoom can bounce a failed join back to the pre-join screen, and a meeting
      // whose link carried no `pwd` answers the first Join with a passcode
      // screen of its own. Re-arm the click (the progress signal stays
      // one-shot) when either field is showing, or the passcode is never typed.
      if (
        joinClicked &&
        !signals.waitingRoom &&
        !signals.waitingForHost &&
        ((await isVisible(frame, NAME_INPUT_SELECTOR, 250)) ||
          (await isVisible(frame, PASSCODE_INPUT_SELECTOR, 250)))
      ) {
        joinClicked = false;
      }

      await sleep(1_000, signal);
    }

    throw new Error(
      everJoinClicked ? ZOOM_WAITING_ROOM_TIMEOUT_CAUSE : ZOOM_PREJOIN_TIMEOUT_CAUSE,
    );
  },

  async participantCount(page: Page): Promise<number | null> {
    const frame = zoomFrame(page);
    const counter = frame.locator(PARTICIPANTS_COUNT_SELECTOR).first();
    const text = await counter.textContent({ timeout: 500 }).catch(() => null);
    const fromCounter = parseZoomParticipantCount(text);
    if (fromCounter !== null) return fromCounter;
    const label = await frame
      .locator(PARTICIPANTS_BUTTON_SELECTOR)
      .first()
      .getAttribute("aria-label")
      .catch(() => null);
    return parseZoomParticipantCount(label);
  },

  async enableCaptions(page: Page): Promise<void> {
    try {
      const frame = zoomFrame(page);
      if (await isVisible(frame, CAPTIONS_REGION_SELECTOR, 250)) return;
      await wakeToolbar(page);

      // Newer builds put a Captions button straight on the footer; older ones
      // hide it behind More. Try both, cheapest first.
      await clickIfPresent(frame, CAPTIONS_BUTTON_SELECTOR, 600);
      if (await waitForZoomCaptions(frame, 2_000)) return;

      await clickIfPresent(frame, MORE_BUTTON_SELECTOR, 800);
      for (const label of [
        /^captions$/i,
        /show captions/i,
        /live transcript/i,
        /closed caption/i,
      ]) {
        const item = frame.getByRole("menuitem", { name: label }).first();
        if (await item.isVisible({ timeout: 400 }).catch(() => false)) {
          await item.click({ timeout: 1_000 }).catch(() => {});
          break;
        }
      }
      // The captions submenu asks the host to start transcription; as a guest
      // the bot can only switch on the subtitles it is already being sent.
      for (const label of [
        /show subtitle/i,
        /enable auto.?transcription/i,
        /^show captions$/i,
      ]) {
        const item = frame.getByRole("menuitem", { name: label }).first();
        if (await item.isVisible({ timeout: 400 }).catch(() => false)) {
          await item.click({ timeout: 1_000 }).catch(() => {});
          break;
        }
      }
      await waitForZoomCaptions(frame, 3_000);
    } catch {
      /* best-effort; speaking tiles remain the fallback */
    } finally {
      await page.keyboard.press("Escape").catch(() => {});
    }
  },

  async activeSpeaker(page: Page): Promise<string | null> {
    return (await readZoomSpeakerObservation(page))?.speaker ?? null;
  },

  async activeSpeakerObservation(page: Page): Promise<SpeakerRead | null> {
    return readZoomSpeakerObservation(page);
  },

  async speakerDiagnostics(page: Page): Promise<SpeakerRead | null> {
    return readZoomSpeakerObservation(page);
  },

  // Not a receive setting: the tiles stop being drawn (videoTiles.ts).
  setReceiveVideo(page: Page, mode: "audio-only" | "auto") {
    return setVideoTilesHidden(page, mode);
  },
  async leave(page: Page): Promise<void> {
    if (page.isClosed()) return;
    const frame = zoomFrame(page);
    const left = await clickIfPresent(frame, LEAVE_SELECTOR, 3_000);
    if (!left) return;
    // Zoom's leave button opens a small menu whose entry says "Leave Meeting".
    await clickIfPresent(
      frame,
      '[class*="leave-meeting-options__btn"], button:has-text("Leave Meeting"), ' +
        'button:has-text("Leave meeting")',
      1_500,
    );
  },

  async callEnded(page: Page): Promise<boolean> {
    if (page.isClosed()) return true;
    // Zoom sends a finished attendee to its post-attendee page, which carries
    // no meeting UI at all — the strongest end signal there is.
    if (/\/postattendee\b|\/wc\/leave\b|\/leave\b/.test(page.url())) return true;
    return zoomFrame(page)
      .evaluate<boolean>(zoomEndStateEvaluationSource())
      .catch(() => false);
  },

  async readChat(page: Page): Promise<ChatMessage[]> {
    const opened = await openZoomChatPanel(page);
    if (opened === "unavailable") return [];
    const bodies = await readZoomChatBodiesFromPage(page);
    const state = chatStateFor(page);
    const botName = zoomBotNames.get(page) || BOT_NAME;
    const roster = zoomRosters.get(page);
    const output: ChatMessage[] = [];
    for (const body of bodies) {
      const text = body.text.trim();
      if (!text || state.seen.has(body.id)) continue;
      state.seen.add(body.id);
      // Zoom echoes the bot's own messages into the same list. Dropping them by
      // text is what stops the command loop answering itself in a loop.
      if (state.sentByBot.has(text)) continue;
      const sender = attributeZoomSender(body.sender, botName, roster);
      if (sender === null) continue;
      output.push({ id: body.id, sender, text });
    }
    return output;
  },

  async sendChat(page: Page, text: string): Promise<boolean> {
    const opened = await openZoomChatPanel(page);
    if (opened !== "opened") {
      console.warn(`[zoom] sendChat: chat is ${opened}; skipping message`);
      return false;
    }
    const frame = zoomFrame(page);
    const input = frame.locator(CHAT_INPUT_SELECTOR).first();
    if (!(await input.isVisible({ timeout: 1_000 }).catch(() => false))) return false;

    await input.click({ timeout: 1_000 }).catch(() => {});
    await input.focus().catch(() => {});
    const state = chatStateFor(page);
    const lines = text.split("\n");
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed) state.sentByBot.add(trimmed);
    }
    // Zoom's composer sends on Enter and newlines on Shift+Enter, so a
    // multi-line message has to be typed line by line or it arrives as several
    // messages — with the greeting's help text split across them.
    for (let i = 0; i < lines.length; i += 1) {
      try {
        await page.keyboard.type(lines[i], { delay: 10 });
        if (i < lines.length - 1) await page.keyboard.press("Shift+Enter");
      } catch {
        return false;
      }
    }
    try {
      await page.keyboard.press("Enter");
      return true;
    } catch {
      return false;
    }
  },

  async enumerateParticipants(page: Page): Promise<string[]> {
    return enumerateZoomParticipants(page);
  },

  noteRoster(page: Page, names: string[]): void {
    const roster = zoomRosters.get(page) ?? new Set<string>();
    for (const name of names) {
      const trimmed = name.trim();
      if (trimmed) roster.add(trimmed);
    }
    zoomRosters.set(page, roster);
  },
};

function causeFor(kind: ZoomTerminalKind): string {
  switch (kind) {
    case "denied":
      return ZOOM_DENIED_CAUSE;
    case "signin":
      return ZOOM_SIGNIN_CAUSE;
    case "registration":
      return ZOOM_REGISTRATION_CAUSE;
    case "passcode":
      return ZOOM_PASSCODE_WRONG_CAUSE;
    case "bad_link":
      return ZOOM_BAD_LINK_CAUSE;
    case "web_client":
      return ZOOM_WEB_CLIENT_CAUSE;
    case "ended":
      return ZOOM_ENDED_CAUSE;
  }
}

/**
 * Everything between "Zoom drew the footer" and "this call can actually be
 * recorded": connect the computer audio, clear the consent modal, prove the
 * microphone is off, and put the branded tile up when one is available.
 *
 * None of it throws. The bot is IN the meeting by this point, and a call that
 * transcribes without a branded tile is worth far more than a join failed over
 * a selector.
 */
async function settleIntoCall(page: Page, signal?: AbortSignal): Promise<void> {
  await connectZoomAudio(page);
  await dismissZoomInterstitials(page);
  if (signal?.aborted) return;
  const muted = await ensureZoomMuted(page);
  if (!muted) {
    console.warn(
      "[zoom] could not verify the microphone is muted: check the " +
        `"${MIC_BUTTON_SELECTOR}" control against the current Zoom web client`,
    );
  }
  await driveZoomCamera(page);
}

/**
 * Answer Zoom's "Join Audio by Computer" prompt.
 *
 * This is the silent-transcript trap: without it the tab is connected to the
 * meeting but not to its audio, so the capture sink records a perfectly valid
 * file of nothing at all and every downstream check passes. Retried, because
 * the modal mounts a beat after admission.
 */
export async function connectZoomAudio(
  page: Page,
  attempts = 6,
  gapMs = 1_000,
): Promise<boolean> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const frame = zoomFrame(page);
    if (await clickIfPresent(frame, JOIN_AUDIO_SELECTOR, 400)) {
      console.log("[zoom] joined computer audio");
      return true;
    }
    // The prompt is absent once audio is connected — which is also true when
    // Zoom connected it for us, so a visible mute control is success too.
    if (await isVisible(frame, MIC_BUTTON_SELECTOR, 250)) return true;
    if (attempt < attempts - 1) await sleep(gapMs);
  }
  console.warn(
    "[zoom] never saw the computer-audio prompt or a microphone control; " +
      "this call may record silence",
  );
  return false;
}

type ZoomMicState = "muted" | "unmuted" | "absent";

/** Zoom labels the button by the ACTION, so "Unmute" means it is muted now. */
export function readZoomMicStateFromLabel(label: string | null): ZoomMicState {
  const value = (label || "").toLowerCase();
  if (!value) return "absent";
  if (value.includes("unmute")) return "muted";
  if (value.includes("mute")) return "unmuted";
  return "absent";
}

async function zoomMicState(page: Page): Promise<ZoomMicState> {
  const frame = zoomFrame(page);
  const button = frame.locator(MIC_BUTTON_SELECTOR).first();
  if (!(await button.isVisible({ timeout: 300 }).catch(() => false))) return "absent";
  const label =
    (await button.getAttribute("aria-label").catch(() => null)) ||
    (await button.textContent().catch(() => null));
  return readZoomMicStateFromLabel(label);
}

/**
 * Make sure the bot is muted, and say whether that is CONFIRMED.
 *
 * A notetaker that joins unmuted feeds the room's own audio back into the call.
 * Unlike Teams this is enforced after admission rather than before the join
 * click: Zoom's `/wc/join` screen frequently ships no device controls at all,
 * and failing closed on a control that is legitimately absent would refuse
 * every join on those builds.
 */
export async function ensureZoomMuted(page: Page, attempts = 3): Promise<boolean> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const state = await zoomMicState(page);
    if (state === "muted") return true;
    if (state === "absent") {
      if (attempt === attempts - 1) return false;
    } else {
      const frame = zoomFrame(page);
      await frame
        .locator(MIC_BUTTON_SELECTOR)
        .first()
        .click({ timeout: 1_000 })
        .catch(() => {});
    }
    await sleep(500);
  }
  return (await zoomMicState(page)) === "muted";
}

/**
 * Put the branded tile up, and never a real camera.
 *
 * The safety rule is the one Meet and Teams already hold: the camera goes on
 * only when the page-level `getUserMedia` patch verifies it is serving the
 * canvas. Without that, an enabled camera would publish whatever device the
 * host box has, so the bot stays dark.
 */
export async function driveZoomCamera(
  page: Page,
  graceMs: number = ZOOM_CAMERA_GRACE_MS,
): Promise<boolean> {
  if (!config.cameraEnabled) return false;
  if (!(await pageHasVirtualCamera(page))) {
    console.warn("[zoom] the virtual camera is not live in this page: joining with no tile");
    return false;
  }
  const deadline = Date.now() + graceMs;
  do {
    const frame = zoomFrame(page);
    const button = frame.locator(CAMERA_BUTTON_SELECTOR).first();
    if (await button.isVisible({ timeout: 300 }).catch(() => false)) {
      const label = ((await button.getAttribute("aria-label").catch(() => null)) || "").toLowerCase();
      // Same action-labelled control as the microphone: "Stop Video" is on.
      if (label.includes("stop video")) return true;
      await button.click({ timeout: 1_000 }).catch(() => {});
    }
    await sleep(500);
  } while (Date.now() < deadline);
  console.warn(
    `[zoom] Zoom never reported the camera ON within ${graceMs} ms: this call gets no ` +
      `branded tile. Check the "${CAMERA_BUTTON_SELECTOR}" control against the current client.`,
  );
  return false;
}

/** Pre-join device controls, where this build has any. Never gates the join. */
async function driveZoomPreviewDevices(page: Page): Promise<void> {
  const frame = zoomFrame(page);
  const mic = frame.locator('#preview-audio-control-button, [class*="preview-audio-control"] button').first();
  if (await mic.isVisible({ timeout: 250 }).catch(() => false)) {
    const label = ((await mic.getAttribute("aria-label").catch(() => null)) || "").toLowerCase();
    if (readZoomMicStateFromLabel(label) === "unmuted") {
      await mic.click({ timeout: 1_000 }).catch(() => {});
    }
  }
}

export type ZoomPasscodeState = "absent" | "empty" | "filled";

async function readZoomPasscodeState(frame: Frame): Promise<ZoomPasscodeState> {
  const input = frame.locator(PASSCODE_INPUT_SELECTOR).first();
  if (!(await input.isVisible({ timeout: 250 }).catch(() => false))) return "absent";
  const value = await input.inputValue().catch(() => "");
  return value.trim() ? "filled" : "empty";
}

/**
 * Whether the pre-join screen is Zoom's passcode step: the passcode field is
 * up and the name field is not. Zoom draws it after the first Join click when
 * the link carried no `pwd`, and it has no name to fill, so the name gate must
 * not hold the second click back.
 */
export function zoomPasscodeStep(nameVisible: boolean, passcode: ZoomPasscodeState): boolean {
  return !nameVisible && passcode !== "absent";
}

/**
 * How long an empty passcode field is given before the join is refused, as a
 * decision over the join loop's clock (cf. `teamsCameraWait`).
 *
 * `pendingSince` is anchored once and never re-armed, so a field that flickers
 * cannot push the refusal out to the ten-minute deadline — at which point the
 * user would get the generic timeout instead of the passcode sentence that
 * tells them exactly which link to paste.
 */
export function zoomPasscodeWait(
  passcodeMissing: boolean,
  pendingSince: number,
  now: number,
  graceMs: number = PASSCODE_GRACE_MS,
): { pendingSince: number; hold: boolean; giveUp: boolean } {
  if (!passcodeMissing) return { pendingSince, hold: false, giveUp: false };
  const since = pendingSince === 0 ? now : pendingSince;
  const expired = now - since >= graceMs;
  return { pendingSince: since, hold: !expired, giveUp: expired };
}

/** Whether the tab was navigated to Zoom's account sign-in page. */
/** Zoom's own sign-in page, the one place the configured credentials are typed. */
const ZOOM_SIGNIN_URL = "https://zoom.us/signin";

export function isZoomSignInRedirect(value: string): boolean {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    if (host !== "zoom.us" && !host.endsWith(".zoom.us")) return false;
    return /^\/signin(?:\/|$)/i.test(url.pathname);
  } catch {
    return false;
  }
}

interface ZoomEndStateConfig {
  selector: string;
  inCallSelector: string;
  phrases: string[];
}

/** Closure-free, deliberately narrow post-call reader. */
export function readZoomEndState(cfg: ZoomEndStateConfig): boolean {
  if (document.querySelector(cfg.selector)) return true;
  // "The meeting has ended" is also a sentence people type in chat, and the
  // caption strip repeats whatever was said. Text is terminal only once every
  // strong in-call marker is gone.
  if (document.querySelector(cfg.inCallSelector)) return false;
  const text = document.body?.innerText || document.body?.textContent || "";
  const lower = text.toLowerCase();
  return cfg.phrases.some((phrase) => lower.includes(phrase.toLowerCase()));
}

function zoomEndStateEvaluationSource(): string {
  return serializedPageCall(readZoomEndState, {
    selector: END_SCREEN_SELECTOR,
    inCallSelector: IN_CALL_SELECTOR,
    phrases: [...ENDED_PHRASES, ...DENIED_PHRASES],
  });
}

async function readZoomSpeakerObservation(page: Page): Promise<SpeakerRead | null> {
  // The bot's own tile fills the active-speaker frame while it is alone or
  // just admitted; naming it keeps those lines off the bot. The noted roster
  // feeds the roster-caption step, which speaker view's single tile starves.
  const source = zoomSpeakerEvaluationSource(ZOOM_SPEAKER_SELECTORS, {
    selfName: zoomBotNames.get(page) || BOT_NAME,
    rosterNames: Array.from(zoomRosters.get(page) ?? []),
  });
  return zoomFrame(page)
    .evaluate<SpeakerRead>(source)
    .catch(() => null);
}

async function waitForZoomCaptions(frame: Frame, timeout: number): Promise<boolean> {
  return frame
    .locator(CAPTIONS_REGION_SELECTOR)
    .first()
    .waitFor({ state: "visible", timeout })
    .then(() => true)
    .catch(() => false);
}

export function parseZoomParticipantCount(text: string | null): number | null {
  const value = (text || "").trim();
  if (!value) return null;
  if (/^\d+$/.test(value)) {
    const exact = Number(value);
    return Number.isSafeInteger(exact) ? exact : null;
  }
  // "open the participants list pane, 4 participants" / "Participants (4)".
  const match = value.match(/(\d+)\s*participant|participants?\s*\((\d+)\)/i);
  const digits = match?.[1] ?? match?.[2];
  if (!digits) return null;
  const parsed = Number(digits);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

interface ZoomParticipantSelectors {
  panel: string;
  items: string;
  name: string;
  tiles: string;
  tileName: string;
}

const ZOOM_PARTICIPANT_SELECTORS: ZoomParticipantSelectors = {
  panel: PARTICIPANTS_PANEL_SELECTOR,
  items: '[class*="participants-li"], [class*="participants-item"], li[role]',
  name: '[class*="participants-item__display-name"], [class*="display-name"]',
  tiles: ZOOM_SPEAKER_SELECTORS.tile,
  tileName: ZOOM_SPEAKER_SELECTORS.tileName,
};

/** Closure-free roster/stage union. Names as the UI renders them. */
export function readZoomParticipantNames(cfg: ZoomParticipantSelectors): string[] {
  const output: string[] = [];
  const push = (value: string | null | undefined): void => {
    const name = (value || "").replace(/\s+/g, " ").trim();
    if (name) output.push(name);
  };

  for (const panel of Array.from(document.querySelectorAll(cfg.panel))) {
    for (const item of Array.from(panel.querySelectorAll(cfg.items))) {
      const node = item.querySelector(cfg.name);
      push(node ? node.textContent : (item.getAttribute("aria-label") || "").split(",")[0]);
    }
  }
  for (const tile of Array.from(document.querySelectorAll(cfg.tiles))) {
    const node = tile.querySelector(cfg.tileName);
    push(node ? node.textContent : (tile.getAttribute("aria-label") || "").split(",")[0]);
  }
  return output;
}

export function zoomParticipantNamesEvaluationSource(): string {
  return serializedPageCall(readZoomParticipantNames, ZOOM_PARTICIPANT_SELECTORS);
}

/**
 * Zoom decorates roster names with the viewer's relationship to them — "(Host)",
 * "(Me)", "(Guest)" — and those are UI labels, not part of anybody's name. The
 * app reconciles these against the calendar invitee list, where nobody is
 * called "Ada Lovelace (Host)".
 */
export function stripZoomRosterDecorations(value: string): string {
  return value
    .replace(/\s*\((?:host|co-host|me|guest|external|unverified|you)\)\s*$/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

function comparableName(value: string): string {
  // At most 256 characters: the pattern below is quadratic on a long name.
  return value
    .slice(0, 256)
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

async function enumerateZoomParticipants(page: Page): Promise<string[]> {
  try {
    if (page.isClosed()) return [];
    await wakeToolbar(page);
    const frame = zoomFrame(page);
    const panel = frame.locator(ZOOM_PARTICIPANT_SELECTORS.panel).first();
    const alreadyOpen = await panel.isVisible({ timeout: 250 }).catch(() => false);
    const button = frame.locator(PARTICIPANTS_BUTTON_SELECTOR).first();
    let openedByUs = false;
    if (!alreadyOpen && (await button.isVisible({ timeout: 500 }).catch(() => false))) {
      openedByUs = await button
        .click({ timeout: 1_000 })
        .then(() => true)
        .catch(() => false);
    }
    if (openedByUs) {
      await panel.waitFor({ state: "visible", timeout: 3_000 }).catch(() => {});
    }

    const raw = await frame
      .evaluate<string[]>(zoomParticipantNamesEvaluationSource())
      .catch(() => [] as string[]);

    // Leave the panel as we found it: an open participants panel narrows the
    // video stage, and the stage is what the call's own recording captures.
    if (openedByUs) {
      const closed = await button
        .click({ timeout: 1_000 })
        .then(() => true)
        .catch(() => false);
      if (!closed) await page.keyboard.press("Escape").catch(() => {});
    }

    const self = comparableName(zoomBotNames.get(page) || BOT_NAME);
    const seen = new Set<string>();
    const output: string[] = [];
    for (const value of raw) {
      const name = stripZoomRosterDecorations(value);
      if (!name || comparableName(name) === self) continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      output.push(name);
    }
    console.log(`[zoom] participants: ${output.length} found`);
    return output;
  } catch {
    return [];
  }
}

type OpenChatResult = "opened" | "disabled" | "unavailable";

interface ZoomChatState {
  seen: Set<string>;
  sentByBot: Set<string>;
  diagnosticsLogged: boolean;
}

const chatStates = new WeakMap<Page, ZoomChatState>();

function chatStateFor(page: Page): ZoomChatState {
  const existing = chatStates.get(page);
  if (existing) return existing;
  const created: ZoomChatState = {
    seen: new Set<string>(),
    sentByBot: new Set<string>(),
    diagnosticsLogged: false,
  };
  chatStates.set(page, created);
  return created;
}

async function openZoomChatPanel(page: Page): Promise<OpenChatResult> {
  const frame = zoomFrame(page);
  const input = frame.locator(CHAT_INPUT_SELECTOR).first();
  if (await input.isVisible({ timeout: 200 }).catch(() => false)) {
    return (await zoomChatDisabled(frame)) ? "disabled" : "opened";
  }

  await wakeToolbar(page);
  const toggle = frame.locator(CHAT_BUTTON_SELECTOR).first();
  let clicked = false;
  if (await toggle.isVisible({ timeout: 800 }).catch(() => false)) {
    // The button is labelled by what clicking it DOES ("close the chat panel"
    // when it is open), so a blind click can close a panel whose composer is
    // merely slow to render.
    const label = ((await toggle.getAttribute("aria-label").catch(() => null)) || "").toLowerCase();
    if (!label.includes("close the chat")) {
      clicked = await toggle
        .click({ timeout: 1_500 })
        .then(() => true)
        .catch(() => false);
    }
  }
  const ready = await input
    .waitFor({ state: "visible", timeout: clicked ? 3_000 : 1_000 })
    .then(() => true)
    .catch(() => false);
  if (ready) return (await zoomChatDisabled(frame)) ? "disabled" : "opened";

  // No composer. A visible message list now means the host has restricted chat
  // to "no one" (Zoom renders the transcript of what was said before, with no
  // input), rather than that the panel was never opened.
  if (await isVisible(frame, CHAT_PANEL_SELECTOR, 500)) return "disabled";

  const state = chatStateFor(page);
  if (!state.diagnosticsLogged) {
    state.diagnosticsLogged = true;
    const buttons = await frame.locator("#foot-bar button").count().catch(() => 0);
    console.warn(`[zoom] chat panel unavailable (footer buttons visible: ${buttons})`);
  }
  return "unavailable";
}

async function zoomChatDisabled(frame: Frame): Promise<boolean> {
  const input = frame.locator(CHAT_INPUT_SELECTOR).first();
  if (await input.isVisible({ timeout: 200 }).catch(() => false)) {
    return input
      .isEditable({ timeout: 200 })
      .then((editable) => !editable)
      .catch(() => true);
  }
  return true;
}

interface ZoomChatSelectors {
  rows: string;
  sender: string;
  body: string;
  metadata: string;
}

export interface ZoomChatBody {
  /** Stable DOM identity when Zoom exposes one; text fallback otherwise. */
  id: string;
  /** Display name of the sender, or "" when the row carried none. */
  sender: string;
  text: string;
}

const ZOOM_CHAT_SELECTORS: ZoomChatSelectors = {
  rows:
    '[class*="new-chat-message__container"], [class*="chat-message-group"] [class*="chat-item"], ' +
    '[id^="chat-message-content"], [class*="chat-message__container"]',
  sender: '[class*="chat-item__sender"], [class*="chat-message__sender"], [class*="sender-name"]',
  body:
    '[class*="new-chat-message__text-content"], [class*="chat-message__text"], ' +
    '[class*="chat-item__text"], [id^="chat-message-content"]',
  metadata: '[class*="chat-item__time"], [class*="timestamp"], time, [aria-hidden="true"]',
};

/**
 * Closure-free chat reader.
 *
 * Zoom groups consecutive messages from one person under a single sender
 * header, so a row with no sender node belongs to whoever sent the row above
 * it — carried forward in DOM order here rather than guessed at by the caller.
 */
export function readZoomChatBodies(cfg: ZoomChatSelectors): ZoomChatBody[] {
  const output: ZoomChatBody[] = [];
  let lastSender = "";

  const textOf = (element: Element): string => {
    const clone = element.cloneNode(true) as Element;
    for (const node of Array.from(clone.querySelectorAll(cfg.metadata))) node.remove();
    for (const node of Array.from(clone.querySelectorAll(cfg.sender))) node.remove();
    return (clone.textContent || "").replace(/\s+/g, " ").trim();
  };

  for (const row of Array.from(document.querySelectorAll(cfg.rows))) {
    // Prefer the innermost known row: Zoom nests a content node inside its
    // message container, and reading both would double every message.
    if (row.querySelector(cfg.rows)) continue;

    const senderNode = row.querySelector(cfg.sender);
    let sender = (senderNode?.textContent || "").replace(/\s+/g, " ").trim();
    if (!sender) {
      // Rows are also labelled "Ada Lovelace to Everyone:" for screen readers.
      const label = row.getAttribute("aria-label") || "";
      const said = label.match(/^(?:from\s+)?(.+?)\s+(?:to|says|said)\b/i);
      if (said) sender = said[1].replace(/\s+/g, " ").trim();
    }
    sender = sender.replace(/\s*:\s*$/, "").replace(/\s+to\s+everyone$/i, "").trim();

    const bodyNode = row.querySelector(cfg.body);
    const text = textOf(bodyNode ?? row);
    if (!text) continue;

    if (sender) lastSender = sender;
    const domId =
      row.id ||
      row.getAttribute("data-msg-id") ||
      row.getAttribute("data-message-id") ||
      "";
    output.push({
      id: domId ? `dom:${domId}` : `text:${lastSender}:${text}`,
      sender: sender || lastSender,
      text,
    });
  }
  return output;
}

export function zoomChatBodiesEvaluationSource(): string {
  return serializedPageCall(readZoomChatBodies, ZOOM_CHAT_SELECTORS);
}

async function readZoomChatBodiesFromPage(page: Page): Promise<ZoomChatBody[]> {
  return zoomFrame(page)
    .evaluate<ZoomChatBody[]>(zoomChatBodiesEvaluationSource())
    .catch(() => [] as ZoomChatBody[]);
}

/**
 * Who a chat line is from, or null when the line is the bot's own.
 *
 * The roster is advisory (`noteRoster`): a name it has seen is reported
 * verbatim, an unknown name is still reported — people join after the last
 * scrape — and only a line Zoom attributes to this bot is dropped, because
 * answering our own greeting is how a command loop starts talking to itself.
 */
export function attributeZoomSender(
  sender: string,
  botName: string,
  roster?: ReadonlySet<string>,
): string | null {
  const name = stripZoomRosterDecorations(sender);
  if (!name) return "participant";
  const key = comparableName(name);
  if (key === comparableName(botName)) return null;
  if (roster) {
    for (const known of roster) {
      if (comparableName(known) === key) return known;
    }
  }
  return name;
}

/**
 * Everything Zoom puts between a link and its client: the cookie banner, the
 * app-launch nag, and the recording-consent modal a notetaker must answer to
 * stay in a recorded meeting.
 */
async function dismissZoomInterstitials(page: Page): Promise<void> {
  for (const [scope, selector] of interstitialSelectors(page)) {
    await clickIfPresent(scope, selector, 150);
  }
}

function interstitialSelectors(page: Page): Array<[Frame, string]> {
  const main = page.mainFrame();
  const client = zoomFrame(page);
  const shared: string[] = [
    '#onetrust-accept-btn-handler, button:has-text("Accept Cookies")',
    'button:has-text("Continue")',
    'button:has-text("I Agree")',
    'button:has-text("Got it")',
    'button[aria-label="close"], button[aria-label="Close"]',
  ];
  const launcher: string[] = [
    'a:has-text("Join from Your Browser")',
    'a:has-text("Join from your browser")',
    'a:has-text("Launch Meeting")',
    'button:has-text("Launch Meeting")',
  ];
  const entries: Array<[Frame, string]> = [];
  for (const selector of launcher) entries.push([main, selector]);
  for (const selector of shared) {
    entries.push([main, selector]);
    if (client !== main) entries.push([client, selector]);
  }
  return entries;
}

async function wakeToolbar(page: Page): Promise<void> {
  await page.mouse.move(400, 300).catch(() => {});
  await page.mouse.move(600, 400).catch(() => {});
}

async function isVisible(frame: Frame, selector: string, timeout: number): Promise<boolean> {
  return frame
    .locator(selector)
    .first()
    .isVisible({ timeout })
    .catch(() => false);
}

async function clickIfPresent(
  frame: Frame,
  selector: string,
  timeout: number,
): Promise<boolean> {
  const element: Locator = frame.locator(selector).first();
  if (!(await element.isVisible({ timeout }).catch(() => false))) return false;
  return element
    .click({ timeout: Math.max(timeout, 500) })
    .then(() => true)
    .catch(() => false);
}
