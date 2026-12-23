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
 * Two things differ from Meet and Teams:
 * 1. The client may be in the `#webclient` iframe or the top frame, so every read and click goes through
 * `zoomFrame`.
 * 2. Being admitted does not connect the audio: until "Join Audio by Computer" is answered the tab is silent and
 * the transcript is empty. So `connectZoomAudio` is part of the join.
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
/** Zoom fills an embedded `pwd` by itself after a moment. */
const PASSCODE_GRACE_MS = 20_000;
/** A bounded wait, never a failed join. */
const ZOOM_CAMERA_GRACE_MS = 15_000;

/** None may contain the phrases that make MeetingView offer the Google-account fix. */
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
/** The app matches these openings (`lib/meeting-connection-ui.ts`): keep them. */
export const ZOOM_PASSCODE_CAUSE =
  "Zoom asked for a meeting passcode the link did not carry. Enter the passcode in " +
  "the app and try again, or paste the full invite link: the one containing `?pwd=`.";
export const ZOOM_PASSCODE_WRONG_CAUSE =
  "Zoom rejected the meeting passcode. Check the passcode on the invite, enter it in " +
  "the app and try again.";
export const ZOOM_WEB_AUTH_CAUSE =
  `Zoom sent the notetaker to its sign-in page: this meeting only lets signed-in Zoom users ` +
  "join from a browser. Sign the bot into Zoom in the app's Settings, Notetaker, or ask the host " +
  "to turn off \"Only authenticated meeting participants and webinar attendees can join\".";
/** The app matches this opening (isZoomSignInRequired). */
export const ZOOM_SESSION_EXPIRED_CAUSE =
  `Zoom sent the notetaker to its sign-in page although its Zoom account is connected: the ` +
  "session expired, or the host only admits its own domain. Sign the bot into Zoom again " +
  "in the app's Settings, Notetaker, then try again.";
/** The app matches this opening (isZoomSignInRequired). */
export const ZOOM_SIGNIN_FAILED_CAUSE =
  `Zoom sent the notetaker to its sign-in page and the configured Zoom account could not ` +
  "sign in: a wrong email or password, an SSO account, or Zoom asked for a verification " +
  "code. Check the bot's Zoom sign-in in Settings, Notetaker.";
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

type ZoomTerminalKind =
  | "denied"
  | "signin"
  | "registration"
  | "passcode"
  | "bad_link"
  | "ended"
  | "web_client";

interface ZoomPageSignals {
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
 * Runs in the page. Ordered by how specific the sentence is: a waiting room that says "removed by the host" is
 * a denial, and a passcode prompt is terminal only once Zoom says the passcode was wrong.
 */
function readZoomPageSignals(cfg: ZoomPageSignalsConfig): ZoomPageSignals {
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
 * Resolved on every call: Zoom replaces the frame mid-join. Only a frame whose path is the web client counts,
 * because the in-meeting client also embeds a whiteboard iframe from zoom.us, and reading that gives no
 * speakers and no roster.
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
    /* A page mid-navigation answers with the main frame. */
  }
  return main;
}

const zoomBotNames = new WeakMap<Page, string>();
const zoomRosters = new WeakMap<Page, Set<string>>();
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
    // Signed in by this join, so a sign-in wall after it is the configured account's failure and the cause points
    // at Settings.
    let signedInWithCredentials = false;
    // The configured address, else the one the account was connected with.
    const zoomEmail = (): string => config.zoomEmail || connectedEmail("zoom") || "";
    const canSignIn = (): boolean => {
      if (signInAttempted) return false;
      const email = zoomEmail();
      if (!email) return false;
      if (config.zoomPassword && !zoomCredentialsRefused(email, config.zoomPassword)) return true;
      // It borrows the Teams account's Microsoft sign-in below, so it needs no Zoom password.
      return sameMicrosoftIdentity(email);
    };
    /** Once. False when aborted. */
    const signInAndReopen = async (): Promise<boolean> => {
      signInAttempted = true;
      const email = zoomEmail();
      // Same address only (microsoftSession.ts).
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

      // The waiting room has none of the in-call footer, so a footer means admitted, unless a waiting-room sentence
      // says otherwise. Pre-join controls always mean not in: some footer ids exist on that screen too.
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

      // For "only authenticated participants" Zoom sends the tab to its sign-in page. Sign in once when an account
      // is configured; otherwise, or on a second visit, fail fast.
      if (isZoomSignInRedirect(page.url())) {
        if (canSignIn()) {
          console.log("[zoom] Zoom asked the notetaker to sign in; signing in with the configured Zoom account");
          if (!(await signInAndReopen())) return;
          continue;
        }
        throw new Error(signInWallCause());
      }
      // The same wall drawn inside the client: go to Zoom's sign-in page for the same one attempt. If it stays, the
      // host admits only its own domain.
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
        // Only after a grace period: the field shows before Zoom fills in the link's `pwd`. A passcode typed into
        // Arctic is the numeric one this field wants, unlike `pwd`.
        let passcodeState = await readZoomPasscodeState(frame);
        if (passcodeState === "empty" && spec.passcode) {
          await frame.locator(PASSCODE_INPUT_SELECTOR).first().fill(spec.passcode).catch(() => {});
          passcodeState = await readZoomPasscodeState(frame);
        }

        // Signed in, Zoom names the bot from its account and may not draw the name field, so the rename is best
        // effort. The passcode step has no name field either.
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
          // Never gates the click: this screen often has no device controls. `settleIntoCall` is what makes sure the
          // microphone is off.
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

      if (!waitingSignaled && (signals.waitingRoom || signals.waitingForHost)) {
        waitingSignaled = true;
        await onProgress?.("waiting_admission");
      }

      // Zoom can return to the pre-join screen, or answer the first Join with a passcode screen. Allow another click
      // then, or the passcode is never typed. Notify only once.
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

      // On the footer in newer builds, behind More in older ones.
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
      // As a guest the bot can only turn on subtitles it is already sent.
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
      /* Speaking tiles remain the fallback. */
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
    await clickIfPresent(
      frame,
      '[class*="leave-meeting-options__btn"], button:has-text("Leave Meeting"), ' +
        'button:has-text("Leave meeting")',
      1_500,
    );
  },

  async callEnded(page: Page): Promise<boolean> {
    if (page.isClosed()) return true;
    // The post-attendee page: the strongest sign the call is over.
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
      // Zoom shows the bot's own messages in the list; without this it would answer itself.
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
    // Enter sends, so a message of several lines needs Shift+Enter between them.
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

/** Never throws: the bot is in the meeting, and a call without a branded tile beats a failed join. */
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
 * Without this the tab is in the meeting but not on its audio, and the bot records silence while every check
 * passes. Retried, because the prompt mounts a moment after admission.
 */
async function connectZoomAudio(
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
    // No prompt once audio is connected, so a visible mute control is success too.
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

/** Zoom labels the button by its action: "Unmute" means it is muted now. */
function readZoomMicStateFromLabel(label: string | null): ZoomMicState {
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
 * An unmuted notetaker feeds the room's audio back into the call. Checked after admission, not before the
 * join: the join screen often has no device controls, and failing closed there would refuse every join.
 */
async function ensureZoomMuted(page: Page, attempts = 3): Promise<boolean> {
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
 * On only when the page's virtual camera is verified live: otherwise it would publish whatever camera the box
 * has.
 */
async function driveZoomCamera(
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
      // Labelled by its action: "Stop Video" means it is on.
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

/** Never gates the join. */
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

type ZoomPasscodeState = "absent" | "empty" | "filled";

async function readZoomPasscodeState(frame: Frame): Promise<ZoomPasscodeState> {
  const input = frame.locator(PASSCODE_INPUT_SELECTOR).first();
  if (!(await input.isVisible({ timeout: 250 }).catch(() => false))) return "absent";
  const value = await input.inputValue().catch(() => "");
  return value.trim() ? "filled" : "empty";
}

/**
 * The passcode field is up and the name field is not. There is no name to fill, so the name gate must not hold
 * the second click back.
 */
function zoomPasscodeStep(nameVisible: boolean, passcode: ZoomPasscodeState): boolean {
  return !nameVisible && passcode !== "absent";
}

/**
 * `pendingSince` is set once and never again, so a flickering field cannot delay the refusal until the
 * deadline, where the person would get a timeout instead of the passcode message.
 */
function zoomPasscodeWait(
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

/** The only page the configured credentials are typed on. */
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

/** Runs in the page. Narrow on purpose. */
function readZoomEndState(cfg: ZoomEndStateConfig): boolean {
  if (document.querySelector(cfg.selector)) return true;
  // "The meeting has ended" can be said in chat or captions, so text counts only once no in-call marker is left.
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
  // The bot's own tile fills the speaker frame while it is alone, so name it, to keep lines off the bot.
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

function parseZoomParticipantCount(text: string | null): number | null {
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

/** Runs in the page: no closures. */
function readZoomParticipantNames(cfg: ZoomParticipantSelectors): string[] {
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

function zoomParticipantNamesEvaluationSource(): string {
  return serializedPageCall(readZoomParticipantNames, ZOOM_PARTICIPANT_SELECTORS);
}

/** "(Host)", "(Me)", "(Guest)" are Zoom's labels, not part of a name, and invitees are matched by name. */
function stripZoomRosterDecorations(value: string): string {
  return value
    .replace(/\s*\((?:host|co-host|me|guest|external|unverified|you)\)\s*$/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

function comparableName(value: string): string {
  // At most 256 characters: the pattern below is quadratic.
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

    // Leave the panel as it was: open, it narrows the stage, which is what a recording shows.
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
    // Labelled by its action, so a blind click could close a panel that is only slow to draw.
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

  // A message list without a composer means the host turned chat off, not that the panel is closed.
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

interface ZoomChatBody {
  /** The page's own id when there is one, else the text. */
  id: string;
  /** "" when the row had none. */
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
 * Runs in the page. Zoom groups messages under one sender header, so a row without a sender belongs to the row
 * above.
 */
function readZoomChatBodies(cfg: ZoomChatSelectors): ZoomChatBody[] {
  const output: ZoomChatBody[] = [];
  let lastSender = "";

  const textOf = (element: Element): string => {
    const clone = element.cloneNode(true) as Element;
    for (const node of Array.from(clone.querySelectorAll(cfg.metadata))) node.remove();
    for (const node of Array.from(clone.querySelectorAll(cfg.sender))) node.remove();
    return (clone.textContent || "").replace(/\s+/g, " ").trim();
  };

  for (const row of Array.from(document.querySelectorAll(cfg.rows))) {
    // The innermost row, or every message is read twice.
    if (row.querySelector(cfg.rows)) continue;

    const senderNode = row.querySelector(cfg.sender);
    let sender = (senderNode?.textContent || "").replace(/\s+/g, " ").trim();
    if (!sender) {
      // Rows also carry the label "Ada Lovelace to Everyone:".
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

function zoomChatBodiesEvaluationSource(): string {
  return serializedPageCall(readZoomChatBodies, ZOOM_CHAT_SELECTORS);
}

async function readZoomChatBodiesFromPage(page: Page): Promise<ZoomChatBody[]> {
  return zoomFrame(page)
    .evaluate<ZoomChatBody[]>(zoomChatBodiesEvaluationSource())
    .catch(() => [] as ZoomChatBody[]);
}

/**
 * Null when the line is the bot's own, or it would answer itself. An unknown name is still reported: people
 * join after the last scrape.
 */
function attributeZoomSender(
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
 * The cookie banner, the app prompt and the recording-consent modal, which must be answered to stay in a
 * recorded meeting.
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
