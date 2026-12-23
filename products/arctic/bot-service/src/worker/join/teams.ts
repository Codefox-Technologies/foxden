import type { Locator, Page } from "playwright";
import { config } from "../../config.js";
import type { BotSpec } from "../../types.js";
import { sleep } from "../async.js";
import { pageHasVirtualCamera } from "../camera.js";
import type { ChatMessage, JoinModule, JoinProgress } from "./types.js";
import type { SpeakerRead } from "./meetSpeaker.js";
import { serializedPageCall } from "./pageEvaluate.js";
import { setVideoTilesHidden } from "./videoTiles.js";
import {
  teamsSpeakerEvaluationSource,
  TEAMS_SPEAKER_SELECTORS,
} from "./teamsSpeaker.js";
import { normalizeTeamsJoinUrl } from "./teamsUrl.js";
import { BOT_NAME, BRAND_HANDLE, SELF_NAMES } from "../../brand.js";

const HANGUP_SELECTOR =
  '#hangup-button, button[data-tid="hangup-main-btn"], [data-inp="hangup-button"]';
const PREJOIN_JOIN_SELECTOR = '[data-tid="prejoin-join-button"]';
const NAME_INPUT_SELECTOR =
  '[data-tid="prejoin-display-name-input"], input[placeholder="Type your name"]';
const MIC_SELECTOR = '[data-tid="toggle-mute"]';
const CAMERA_SELECTOR = '[data-tid="toggle-video"]';
const CAPTIONS_MORE_SELECTOR =
  '#callingButtons-showMoreBtn, [data-inp="callingButtons-showMoreBtn"], ' +
  '[data-tid="callingButtons-showMoreBtn"], ' +
  'button[aria-label="More"], button[aria-label*="More actions" i]';
const CAPTIONS_MENU_SELECTOR =
  '#closed-captions-button, [data-inp="closed-captions-button"], ' +
  '[data-tid="closed-captions-button"], #toggle-live-captions, ' +
  '[data-testid="toggle-live-captions"], ' +
  '[role="menuitem"][title*="captions" i]';
const IN_CALL_SELECTOR =
  `${HANGUP_SELECTOR}, #roster-button, #chat-button, [data-tid="chat-button"], ` +
  '[data-tid="calling-toolbar"], [data-tid="call-roster"], ' +
  '[data-tid="modern-stage-wrapper"], [data-tid="callingScreen"], #raisehands-button';

/**
 * Look for toolbar buttons only here. A signed-in client has an app rail with its own "Chat": matching that
 * leaves the meeting for the Chat app.
 */
const IN_MEETING_TOOLBAR = '[data-tid="calling-toolbar"]';

const LOBBY_PHRASES = [
  "let you in",
  "When the meeting starts, we'll let people know you're waiting",
  "When the meeting starts, we’ll let people know you’re waiting",
];
const DENIED_PHRASES = [
  "you were denied access to the meeting",
  "Your request to join was declined",
];
const SIGNIN_PHRASES = [
  "We need to verify your info before you can join",
  "Sign in to Teams to join",
  "To join, sign in or use Teams on the web",
  "you need to be signed in",
  "Due to org policy, you need to sign in",
  "External participants are not permitted to join before the event begins",
];
const BAD_LINK_PHRASES = ["Looks like the meeting URL is incorrect"];
const TRANSIENT_PHRASES = ["we couldn't connect you", "we couldn’t connect you"];
const CAPTCHA_SELECTOR = '[data-tid="HIP-Captcha-Image"]';
const CAPTCHA_PHRASES = ["Verify you're a real person", "Verify you’re a real person"];

const END_SCREEN_PHRASES = [
  "You've been removed from this meeting",
  "You’ve been removed from this meeting",
  "You have been removed from this meeting",
  "Oh dear! Your call has dropped. Please try again.",
  "The meeting has ended",
  "This meeting has ended",
  "Meeting ended",
  "Call ended",
];
const END_SCREEN_SELECTOR =
  'button[data-tid="anon-meeting-end-screen-rejoin-button"]';

const JOIN_TIMEOUT_MS = 10 * 60_000;
const LOBBY_REARM_MS = 10_000;

/**
 * Teams' toggles are not checkboxes: a click starts acquiring the device and `aria-checked` changes only when
 * that is done. Reading it at once shows the old state, and a second click then turns the camera back off. So
 * wait until it settles, per attempt, before clicking again.
 */
const TEAMS_SWITCH_SETTLE_MS = 4_000;
const TEAMS_SWITCH_POLL_MS = 250;

/**
 * How long the join waits for the camera before going in without it, so the branded tile is not lost for the
 * whole call. Whether joining is safe is `teamsCameraSafeToJoin`'s question.
 */
const TEAMS_CAMERA_GRACE_MS = 15_000;

/**
 * None may contain the phrases that make MeetingView offer the Google fix; the two sign-in causes open with
 * the words the app's isTeamsSignInRequired matches. Teams holds a detected bot in the lobby whatever the
 * lobby setting, with no Admit button in the join alert, and an admin may block such bots outright, so the
 * denial and no-lobby causes name both.
 */
export const TEAMS_DENIED_CAUSE =
  "Teams turned the notetaker away from the lobby: an organizer denied it, or the " +
  "organizer's Teams policy blocks detected meeting bots. Try again and ask an organizer " +
  "to admit it from Suspected threats; if it is refused again at once, ask their Teams " +
  "admin about external bots.";
export const TEAMS_SIGNIN_CAUSE =
  "This Teams meeting requires participants to sign in, but the notetaker joined Teams as " +
  "an anonymous guest. Ask the organizer's Teams admin to allow anonymous participants, or " +
  "sign the bot into a Microsoft 365 account of the organizer's tenant in Settings, Notetaker.";
/** The connected account's session is no longer honoured by Entra. */
export const TEAMS_SESSION_EXPIRED_CAUSE =
  "Teams sent the notetaker to Microsoft's sign-in page although its Microsoft account is " +
  "connected: the session expired or was revoked, or a sign-in policy now asks for MFA " +
  "again. Sign the bot into Teams again in Settings, Notetaker, then try again.";
export const TEAMS_CAPTCHA_CAUSE =
  "Microsoft unexpectedly challenged this anonymous Teams join with a human-verification " +
  `check. The notetaker cannot complete it automatically. Retry once; if it persists, ask the ` +
  "host's Teams administrator about guest and external-bot access.";
export const TEAMS_BAD_LINK_CAUSE =
  "Teams rejected the meeting link. Double-check that the full current Teams join link " +
  "was pasted, including its query parameters.";
export const TEAMS_LOBBY_TIMEOUT_CAUSE =
  "Timed out in the Teams lobby: nobody admitted the notetaker. Teams holds detected bots " +
  "in the lobby even when everyone may bypass it, and its join alert has no Admit button " +
  "for them. An organizer has to open the lobby and admit it from Suspected threats.";
export const TEAMS_NO_LOBBY_CAUSE =
  "Teams never showed the notetaker its lobby or the meeting after it asked to join. The " +
  "organizer's Teams admin may block detected meeting bots, which no organizer can " +
  "override; ask them about external bots. Otherwise the join screenshot in the bot " +
  "debug directory shows what Teams displayed instead.";
export const TEAMS_PREJOIN_TIMEOUT_CAUSE =
  "Timed out before the Teams pre-join screen rendered. Check the full meeting link and " +
  "the join screenshot in the bot debug directory.";
export const TEAMS_SERVER_CAUSE =
  "Microsoft Teams returned a server error while opening the meeting. Try joining again; " +
  "if it persists, check Microsoft's Teams service health.";

/**
 * In the lobby the bot waited on a person. If it never reached the lobby a policy most likely refused it, and
 * telling the person to admit it would be wrong.
 */
export function teamsJoinTimeoutCause(
  joinClicked: boolean,
  sawLobby: boolean,
): string {
  if (!joinClicked) return TEAMS_PREJOIN_TIMEOUT_CAUSE;
  return sawLobby ? TEAMS_LOBBY_TIMEOUT_CAUSE : TEAMS_NO_LOBBY_CAUSE;
}

interface TeamsPageSignalsConfig {
  lobbyPhrases: string[];
  deniedPhrases: string[];
  signinPhrases: string[];
  badLinkPhrases: string[];
  transientPhrases: string[];
  captchaPhrases: string[];
  captchaSelector: string;
}

interface TeamsPageSignals {
  lobby: boolean;
  transient: boolean;
  terminal: null | {
    kind: "captcha" | "bad_link" | "signin" | "denied";
    phrase: string;
  };
}

const PAGE_SIGNALS_CONFIG: TeamsPageSignalsConfig = {
  lobbyPhrases: LOBBY_PHRASES,
  deniedPhrases: DENIED_PHRASES,
  signinPhrases: SIGNIN_PHRASES,
  badLinkPhrases: BAD_LINK_PHRASES,
  transientPhrases: TRANSIENT_PHRASES,
  captchaPhrases: CAPTCHA_PHRASES,
  captchaSelector: CAPTCHA_SELECTOR,
};

/** Runs in the page: no closures. */
function readTeamsPageSignals(
  cfg: TeamsPageSignalsConfig,
): TeamsPageSignals {
  const text = document.body?.innerText || document.body?.textContent || "";
  const lower = text.toLowerCase();
  const match = (phrases: string[]): string | null => {
    for (const phrase of phrases) {
      if (lower.includes(phrase.toLowerCase())) return phrase;
    }
    return null;
  };
  const captcha =
    document.querySelector(cfg.captchaSelector) ? cfg.captchaPhrases[0] : match(cfg.captchaPhrases);
  const badLink = match(cfg.badLinkPhrases);
  const signin =
    document.querySelector('input[name="loginfmt"][type="email"]')
      ? "Microsoft sign-in form"
      : match(cfg.signinPhrases);
  const denied = match(cfg.deniedPhrases);
  const terminal = captcha
    ? { kind: "captcha" as const, phrase: captcha }
    : badLink
      ? { kind: "bad_link" as const, phrase: badLink }
      : signin
        ? { kind: "signin" as const, phrase: signin }
        : denied
          ? { kind: "denied" as const, phrase: denied }
          : null;
  return {
    lobby: match(cfg.lobbyPhrases) !== null,
    transient: match(cfg.transientPhrases) !== null,
    terminal,
  };
}

function pageSignalsEvaluationSource(): string {
  return serializedPageCall(readTeamsPageSignals, PAGE_SIGNALS_CONFIG);
}

async function teamsPageSignals(page: Page): Promise<TeamsPageSignals> {
  return page
    .evaluate<TeamsPageSignals>(pageSignalsEvaluationSource())
    .catch(() => ({ lobby: false, transient: false, terminal: null }));
}

async function readTeamsSpeakerObservation(
  page: Page,
): Promise<SpeakerRead | null> {
  return page
    .evaluate<SpeakerRead>(teamsSpeakerEvaluationSource(TEAMS_SPEAKER_SELECTORS))
    .catch(() => null);
}

const teamsBotNames = new WeakMap<Page, string>();
const teamsSignedInPages = new WeakSet<Page>();

export function markTeamsSignedIn(page: Page): void {
  teamsSignedInPages.add(page);
}

const SIGN_IN_TO_JOIN_PHRASE = "you need to be signed in";

/**
 * Teams shows this modal to a connected account even while its session is live, and its "Sign in" drops the
 * meeting. The guest join still works, so retry once as a guest. Only for the modal: Microsoft's own sign-in
 * page means the session is really gone.
 */
export function teamsShouldFallBackToGuest(
  signedIn: boolean,
  alreadyFellBack: boolean,
  signinPhrase: string,
  url: string,
): boolean {
  return signedIn && !alreadyFellBack && signinPhrase === SIGN_IN_TO_JOIN_PHRASE && !isMicrosoftLoginUrl(url);
}

const MICROSOFT_ACCOUNT_ORIGINS = [
  "https://teams.microsoft.com",
  "https://teams.cloud.microsoft",
  "https://login.microsoftonline.com",
  "https://login.microsoft.com",
  "https://login.live.com",
];

/** The profile is this join's throwaway copy, so nothing outside this meeting loses the session. */
async function forgetMicrosoftAccount(page: Page): Promise<void> {
  const context = page.context();
  await context.clearCookies();
  const cdp = await context.newCDPSession(page);
  try {
    for (const origin of MICROSOFT_ACCOUNT_ORIGINS) {
      await cdp.send("Storage.clearDataForOrigin", { origin, storageTypes: "all" });
    }
  } finally {
    await cdp.detach().catch(() => {});
  }
}

/** A guest must type the disclosed bot name; a signed-in join has no name field. */
export function teamsNameReady(
  signedIn: boolean,
  nameFieldVisible: boolean,
  typedName: string,
  botName: string,
): boolean {
  if (nameFieldVisible) return typedName.trim() === botName;
  return signedIn;
}

export const teams: JoinModule = {
  async join(
    page: Page,
    spec: BotSpec,
    onProgress?: (s: JoinProgress) => void | Promise<void>,
    signal?: AbortSignal,
  ): Promise<void> {
    teamsBotNames.set(page, spec.botName);
    let signedIn = teamsSignedInPages.has(page);
    let signInCause = signedIn ? TEAMS_SESSION_EXPIRED_CAUSE : TEAMS_SIGNIN_CAUSE;
    let fellBackToGuest = false;
    // A signed-in join goes in with its camera off: the full client's video effects never settle without a GPU,
    // and then the camera never publishes. real.ts turns effects off in the call and then the camera on
    // (ensureTeamsCameraSending). The guest client has no effects.
    const prejoinCamera = config.cameraEnabled && !signedIn;
    const response = await page.goto(normalizeTeamsJoinUrl(spec.meetingUrl, { anonymous: !signedIn }), {
      waitUntil: "domcontentloaded",
      timeout: 60_000,
    });
    if (response && response.status() >= 500) throw new Error(TEAMS_SERVER_CAUSE);
    await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
    await dismissTeamsInterstitials(page);

    const deadline = Date.now() + JOIN_TIMEOUT_MS;
    let joinClicked = false;
    let everJoinClicked = false;
    let everSawLobby = false;
    let joinClickedAt = 0;
    let waitingSignaled = false;
    let transientLogged = false;
    // 0: not pending.
    let cameraPendingSince = 0;
    let cameraGiveUpLogged = false;

    while (Date.now() < deadline) {
      if (signal?.aborted) return;

      const prejoinVisible = await isVisible(page, PREJOIN_JOIN_SELECTOR, 350);
      const inCall = await isVisible(page, IN_CALL_SELECTOR, 350);
      const signals = await teamsPageSignals(page);
      if (signals.lobby) everSawLobby = true;

      // Teams' lobby is a disabled prejoin screen that can show toolbar-like controls, so a visible prejoin control
      // always means not in the call.
      if (!prejoinVisible && inCall && !signals.lobby) {
        // This modal can mount just after admission. Clear it before returning: the greeting is posted before captions
        // run.
        for (let attempt = 0; attempt < 3; attempt += 1) {
          if (signal?.aborted) return;
          await dismissTeamsInterstitials(page);
          if (attempt < 2) await sleep(500, signal);
        }
        return;
      }

      await dismissTeamsInterstitials(page);

      if (isMicrosoftLoginUrl(page.url())) throw new Error(signInCause);

      if (signals.terminal) {
        if (signals.terminal.kind === "denied") {
          await clickIfPresent(page, '[data-tid="calling-retry-cancelbutton"]', 500);
          throw new Error(TEAMS_DENIED_CAUSE);
        }
        if (signals.terminal.kind === "signin") {
          if (teamsShouldFallBackToGuest(signedIn, fellBackToGuest, signals.terminal.phrase, page.url())) {
            fellBackToGuest = true;
            console.warn(
              `[${spec.botId}] Teams asked the signed-in notetaker to sign in to join; retrying as the anonymous guest`,
            );
            await forgetMicrosoftAccount(page);
            teamsSignedInPages.delete(page);
            signedIn = false;
            signInCause = TEAMS_SIGNIN_CAUSE;
            await page.goto(normalizeTeamsJoinUrl(spec.meetingUrl, { anonymous: true }), {
              waitUntil: "domcontentloaded",
              timeout: 60_000,
            });
            await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
            await dismissTeamsInterstitials(page);
            continue;
          }
          throw new Error(signInCause);
        }
        if (signals.terminal.kind === "captcha") throw new Error(TEAMS_CAPTCHA_CAUSE);
        throw new Error(TEAMS_BAD_LINK_CAUSE);
      }
      if (signals.transient && !transientLogged) {
        transientLogged = true;
        console.warn("[teams] Microsoft reported a transient join failure; retrying within the join deadline");
      }

      const joinButton = page.locator(PREJOIN_JOIN_SELECTOR).first();
      const joinVisible = await joinButton.isVisible().catch(() => false);
      const joinEnabled = joinVisible
        ? await joinButton.isEnabled().catch(() => false)
        : false;

      // Teams can drop a lobby connection back to the prejoin screen. Join again after a short wait, but notify only
      // once.
      if (
        joinClicked &&
        joinVisible &&
        joinEnabled &&
        Date.now() - joinClickedAt >= LOBBY_REARM_MS
      ) {
        joinClicked = false;
      }

      if (!joinClicked) {
        // A guest join must carry the disclosed bot name, never as a best effort.
        const nameInput = page.locator(NAME_INPUT_SELECTOR).first();
        const nameVisible = await nameInput.isVisible().catch(() => false);
        if (nameVisible) {
          const current = await nameInput.inputValue().catch(() => "");
          if (current.trim() !== spec.botName) {
            await nameInput.fill(spec.botName).catch(() => {});
          }
        }
        const nameReady = teamsNameReady(
          signedIn,
          nameVisible,
          nameVisible ? await nameInput.inputValue().catch(() => "") : "",
          spec.botName,
        );

        const microphoneSafe = await driveTeamsSwitchOff(page, MIC_SELECTOR);
        const virtualCameraReady =
          prejoinCamera && (await pageHasVirtualCamera(page));
        const cameraStateReady = await driveTeamsCamera(
          page,
          prejoinCamera,
          virtualCameraReady,
        );
        const cameraSafe = teamsCameraSafeToJoin(
          cameraStateReady,
          prejoinCamera,
          virtualCameraReady,
        );

        const cameraWait = teamsCameraWait(
          prejoinCamera && virtualCameraReady && !cameraStateReady,
          cameraPendingSince,
          Date.now(),
        );
        cameraPendingSince = cameraWait.pendingSince;
        if (cameraWait.giveUp && !cameraGiveUpLogged) {
          cameraGiveUpLogged = true;
          console.warn(
            `[teams] the virtual camera is live in the page but Teams never reported its ` +
              `camera switch ON within ${TEAMS_CAMERA_GRACE_MS} ms: joining with the avatar ` +
              `tile, so this call gets no branded tile and no beats. Check the ` +
              `"${CAMERA_SELECTOR}" pre-join control against the current Teams client.`,
          );
        }

        const ready =
          nameReady &&
          microphoneSafe &&
          cameraSafe &&
          !cameraWait.hold &&
          (await joinButton.isVisible().catch(() => false)) &&
          (await joinButton.isEnabled().catch(() => false));
        if (ready) {
          let clicked = false;
          try {
            await joinButton.click({ timeout: 3_000 });
            clicked = true;
          } catch {
            // The client can leave an invisible layer over the Join button. Check the name and both devices again, then
            // click only the enabled button through the DOM.
            const fallbackNameVisible = await nameInput.isVisible().catch(() => false);
            const fallbackNameReady = teamsNameReady(
              signedIn,
              fallbackNameVisible,
              fallbackNameVisible ? await nameInput.inputValue().catch(() => "") : "",
              spec.botName,
            );
            const fallbackMicrophoneSafe = await driveTeamsSwitchOff(
              page,
              MIC_SELECTOR,
            );
            const fallbackVirtualCameraReady =
              prejoinCamera && (await pageHasVirtualCamera(page));
            const fallbackCameraStateReady = await driveTeamsCamera(
              page,
              prejoinCamera,
              fallbackVirtualCameraReady,
            );
            const fallbackCameraSafe = teamsCameraSafeToJoin(
              fallbackCameraStateReady,
              prejoinCamera,
              fallbackVirtualCameraReady,
            );
            if (
              fallbackNameReady &&
              fallbackMicrophoneSafe &&
              fallbackCameraSafe
            ) {
              clicked = await domClickVerifiedTeamsJoin(joinButton);
            }
          }
          if (clicked) {
            joinClicked = true;
            everJoinClicked = true;
            joinClickedAt = Date.now();
          }
        }
      }

      if (joinClicked && !waitingSignaled) {
        const buttonStillVisible = await joinButton.isVisible().catch(() => false);
        const buttonStillEnabled = buttonStillVisible
          ? await joinButton.isEnabled().catch(() => false)
          : false;
        if (
          signals.lobby ||
          !buttonStillVisible ||
          !buttonStillEnabled ||
          Date.now() - joinClickedAt >= 2_000
        ) {
          waitingSignaled = true;
          await onProgress?.("waiting_admission");
        }
      }

      await sleep(1_000, signal);
    }

    throw new Error(teamsJoinTimeoutCause(everJoinClicked, everSawLobby));
  },

  async participantCount(page: Page): Promise<number | null> {
    const read = await page
      .evaluate<TeamsCountRead>(teamsCountEvaluationSource())
      .catch(() => null);
    if (!read) return null;
    const roster = teamsRosterCount(teamsRosterStates.get(page), read.inCall, Date.now());
    const count = teamsParticipantCount(read, teamsBadgeSeen.has(page), roster);
    // Only the badge itself proves the badge selector works.
    if (parseTeamsParticipantCount(read.badge) !== null) teamsBadgeSeen.add(page);
    return count;
  },

  async enableCaptions(page: Page): Promise<void> {
    let menuTouched = false;
    try {
      await dismissTeamsInterstitials(page);
      if (await teamsCaptionsOn(page)) return;
      await wakeToolbar(page);

      await clickIfPresent(page, CAPTIONS_MORE_SELECTOR, 800);
      menuTouched = true;
      await clickIfPresent(page, "#LanguageSpeechMenuControl-id", 500);
      await clickIfPresent(page, CAPTIONS_MENU_SELECTOR, 1_000);
      if (await waitForTeamsCaptions(page, 3_000)) return;

      // For builds where the menu ids changed.
      await clickIfPresent(page, CAPTIONS_MORE_SELECTOR, 800);
      const language = page
        .getByRole("menuitem", { name: /language and speech/i })
        .first();
      if (await language.isVisible({ timeout: 500 }).catch(() => false)) {
        await language.click({ timeout: 1_000 }).catch(() => {});
      }
      const captions = page.getByRole("menuitem", { name: /captions/i }).first();
      if (await captions.isVisible({ timeout: 800 }).catch(() => false)) {
        await captions.click({ timeout: 1_500 }).catch(() => {});
      }
      await waitForTeamsCaptions(page, 3_000);
    } catch {
      /* Speaking tiles remain the fallback. */
    } finally {
      if (menuTouched) await page.keyboard.press("Escape").catch(() => {});
    }
  },

  async activeSpeaker(page: Page): Promise<string | null> {
    return (await readTeamsSpeakerObservation(page))?.speaker ?? null;
  },

  async activeSpeakerObservation(page: Page): Promise<SpeakerRead | null> {
    return readTeamsSpeakerObservation(page);
  },

  async speakerDiagnostics(page: Page): Promise<SpeakerRead | null> {
    return readTeamsSpeakerObservation(page);
  },

  // Not a receive setting: the tiles stop being drawn (videoTiles.ts).
  setReceiveVideo(page: Page, mode: "audio-only" | "auto") {
    return setVideoTilesHidden(page, mode);
  },
  async leave(page: Page): Promise<void> {
    if (page.isClosed()) return;
    const hungUp = await clickIfPresent(page, HANGUP_SELECTOR, 3_000);
    if (hungUp) {
      await clickIfPresent(
        page,
        '[role="dialog"] button:has-text("Leave")',
        800,
      );
      return;
    }
    await clickIfPresent(page, '[data-tid="prejoin-cancel-button"]', 1_000);
  },

  async callEnded(page: Page): Promise<boolean> {
    if (page.isClosed()) return true;
    if (isMicrosoftLoginUrl(page.url())) return true;
    return page
      .evaluate<boolean>(teamsEndStateEvaluationSource())
      .catch(() => false);
  },

  async readChat(page: Page): Promise<ChatMessage[]> {
    const opened = await openTeamsChatPanel(page);
    if (opened === "unavailable") return [];
    const messages = await readTeamsChatBodiesFromPage(page);
    const state = chatStateFor(page);
    const output: ChatMessage[] = [];
    const botName = teamsBotNames.get(page) || BOT_NAME;
    for (const message of messages) {
      const raw = message.text.trim();
      if (!raw || state.seen.has(message.id)) continue;
      state.seen.add(message.id);
      if (state.sentByBot.has(raw)) continue;
      if (/was invited to the meeting/i.test(raw)) continue;
      output.push({
        id: message.id,
        sender: "participant",
        text: normalizeTeamsChatBody(message, botName),
      });
    }
    return output;
  },

  async sendChat(page: Page, text: string): Promise<boolean> {
    const opened = await openTeamsChatPanel(page);
    if (opened !== "opened") {
      console.warn(`[teams] sendChat: chat is ${opened}; skipping message`);
      return false;
    }
    const input = teamsChatInput(page);
    if (!(await input.isVisible({ timeout: 1_000 }).catch(() => false))) {
      return false;
    }

    await input.click({ timeout: 1_000 }).catch(() => {});
    await input.focus().catch(() => {});
    const state = chatStateFor(page);
    const lines = text.split("\n");
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed) state.sentByBot.add(trimmed);
    }
    for (let i = 0; i < lines.length; i += 1) {
      try {
        await page.keyboard.type(lines[i], { delay: 10 });
        if (i < lines.length - 1) await page.keyboard.press("Shift+Enter");
      } catch {
        return false;
      }
    }

    const send = page
      .locator('button[data-tid="newMessageCommands-send"]')
      .first();
    if (await send.isVisible({ timeout: 500 }).catch(() => false)) {
      try {
        await send.click({ timeout: 1_500 });
        return true;
      } catch {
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
    return enumerateTeamsParticipants(page);
  },
};

const PARTICIPANT_BADGE_SELECTOR = 'span[data-tid="toolbar-item-badge"]';
const teamsBadgeSeen = new WeakSet<Page>();

interface TeamsCountRead {
  /** The first toolbar badge's text, or null when no badge is drawn. */
  badge: string | null;
  inCall: boolean;
}

/** Runs in the page: no closures. */
function readTeamsCountSignals(cfg: {
  badge: string;
  inCall: string;
}): TeamsCountRead {
  const badge = document.querySelector(cfg.badge);
  return {
    badge: badge ? badge.textContent || "" : null,
    inCall: document.querySelector(cfg.inCall) !== null,
  };
}

function teamsCountEvaluationSource(): string {
  return serializedPageCall(readTeamsCountSignals, {
    badge: PARTICIPANT_BADGE_SELECTOR,
    inCall: IN_CALL_SELECTOR,
  });
}

/**
 * Teams draws the People badge only while two or more are in the call, so a missing badge means the bot is
 * alone, but only once this page has shown one we could read: a renamed badge must never read as an empty
 * room. With no number at all, `roster` stands in (null when it has none either).
 */
function teamsParticipantCount(
  read: TeamsCountRead,
  badgeSeen: boolean,
  roster: number | null = null,
): number | null {
  if (read.badge !== null) {
    const parsed = parseTeamsParticipantCount(read.badge);
    if (parsed !== null) return parsed;
  } else if (badgeSeen && read.inCall) {
    return 1;
  }
  return roster;
}

/**
 * For participantCount when no badge can be read, as in the signed-in client: otherwise the bot stays in an
 * empty room, holding its slot, until the cap.
 */
interface TeamsRosterState {
  /** Epoch ms. */
  at: number;
  /** The bot not counted. */
  others: number;
  emptyStreak: number;
  namedOthers: boolean;
}

/** 30 s apart, before the bot counts as alone. */
const TEAMS_ROSTER_EMPTY_READS = 3;
/** Two and a half periods: older says nothing about the room now. */
const TEAMS_ROSTER_FRESH_MS = 75_000;

const teamsRosterStates = new WeakMap<Page, TeamsRosterState>();

function nextTeamsRosterState(
  prev: TeamsRosterState | undefined,
  others: number,
  now: number,
): TeamsRosterState {
  return {
    at: now,
    others,
    emptyStreak: others > 0 ? 0 : (prev?.emptyStreak ?? 0) + 1,
    namedOthers: (prev?.namedOthers ?? false) || others > 0,
  };
}

/** Exported for the tests. */
function recordTeamsRosterRead(page: Page, others: number, now = Date.now()): void {
  teamsRosterStates.set(page, nextTeamsRosterState(teamsRosterStates.get(page), others, now));
}

/**
 * The bot included; null when there is no answer. Empty means alone only once a read on this page has named
 * somebody else, which proves the list was read, and only after TEAMS_ROSTER_EMPTY_READS in a row, so one read
 * during a redraw cannot end a live call.
 */
function teamsRosterCount(
  roster: TeamsRosterState | undefined,
  inCall: boolean,
  now: number,
): number | null {
  if (!roster || !inCall || !roster.namedOthers) return null;
  if (now - roster.at > TEAMS_ROSTER_FRESH_MS) return null;
  if (roster.others > 0) return roster.others + 1;
  return roster.emptyStreak >= TEAMS_ROSTER_EMPTY_READS ? 1 : null;
}

function parseTeamsParticipantCount(text: string | null): number | null {
  const value = text?.trim() ?? "";
  if (!/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

type TeamsSwitchState = "on" | "off" | "absent" | "unknown";

async function readTeamsSwitchState(
  page: Page,
  selector: string,
): Promise<TeamsSwitchState> {
  const controls = page.locator(selector);
  const count = await controls.count().catch(() => -1);
  if (count === 0) return "absent";
  if (count !== 1) return "unknown";
  const control = controls.first();
  if (!(await control.isVisible({ timeout: 300 }).catch(() => false))) {
    return "unknown";
  }
  const aria = await control.getAttribute("aria-checked").catch(() => null);
  if (aria === "true") return "on";
  if (aria === "false") return "off";
  // isChecked() returns false for some ARIA switches instead of rejecting. Only a native checkbox or radio gives
  // a reliable answer; anything else stays unknown.
  const inputChecked = await control
    .evaluate<boolean | null>((element) =>
      element instanceof HTMLInputElement &&
      (element.type === "checkbox" || element.type === "radio")
        ? element.checked
        : null,
    )
    .catch(() => null);
  if (inputChecked === true) return "on";
  if (inputChecked === false) return "off";
  // Only for custom switches: a native input's attribute is its default, not its live state.
  const checked = await control.getAttribute("checked").catch(() => null);
  if (checked === "true" || checked === "checked" || checked === "") return "on";
  if (checked === "false") return "off";
  return "unknown";
}

async function driveTeamsSwitchOff(
  page: Page,
  selector: string,
): Promise<boolean> {
  const state = await readTeamsSwitchState(page, selector);
  if (state === "unknown") return false;
  if (state === "absent") return teamsHasNoAudioInputs(page);
  if (state === "on") {
    const control = page.locator(selector).first();
    await control.click({ timeout: 1_000 }).catch(() => {});
  }
  const finalState = await readTeamsSwitchState(page, selector);
  if (finalState === "off") return true;
  if (finalState === "absent") return teamsHasNoAudioInputs(page);
  return false;
}

/**
 * A missing mute control is safe only when the browser proves there is no microphone. Use the native prototype
 * method, because the virtual camera wraps the other and hides failures. Any error fails closed.
 */
async function readTeamsHasNoAudioInputs(_unused: null): Promise<boolean> {
  try {
    const mediaDevices = navigator.mediaDevices;
    if (!mediaDevices) return false;
    const prototype = Object.getPrototypeOf(mediaDevices) as {
      enumerateDevices?: () => Promise<MediaDeviceInfo[]>;
    } | null;
    const enumerate =
      typeof prototype?.enumerateDevices === "function"
        ? prototype.enumerateDevices.bind(mediaDevices)
        : typeof mediaDevices.enumerateDevices === "function"
          ? mediaDevices.enumerateDevices.bind(mediaDevices)
          : null;
    if (!enumerate) return false;
    const devices = await enumerate();
    return (
      Array.isArray(devices) &&
      devices.every((device) => device?.kind !== "audioinput")
    );
  } catch {
    return false;
  }
}

/**
 * Makes the video-effects manager report no effect, so the camera goes straight to the sender. False when the
 * manager is not found.
 */
function disableTeamsVideoEffects(_unused: null): { patched: boolean; wasEnabled: boolean | null } {
  try {
    const w = window as unknown as {
      callingDebug?: { observableCall?: unknown };
      msteamscalling?: { deref?: () => { callingService?: { getActiveCall?: () => unknown } } | undefined };
    };
    let call: unknown = w.callingDebug?.observableCall ?? null;
    const active = w.msteamscalling?.deref?.()?.callingService?.getActiveCall?.();
    if (active) call = active;
    const vem = (call as {
      mediaAgent?: { deviceManager?: { effectsManagerInternal?: { videoEffectManager?: Record<string, unknown> } } };
    } | null)?.mediaAgent?.deviceManager?.effectsManagerInternal?.videoEffectManager;
    if (!vem) return { patched: false, wasEnabled: null };
    if (vem.__cfxEffectsOff) return { patched: true, wasEnabled: null };
    // A getter on the manager, not a method.
    const probe = vem.isEffectEnabled;
    const wasEnabled = typeof probe === "boolean" ? probe : null;
    Object.defineProperty(vem, "isEffectEnabled", {
      configurable: true,
      get: () => false,
    });
    vem.__cfxEffectsOff = true;
    return { patched: true, wasEnabled };
  } catch {
    return { patched: false, wasEnabled: null };
  }
}

export async function teamsDisableVideoEffects(
  page: Page,
): Promise<{ patched: boolean; wasEnabled: boolean | null }> {
  return page
    .evaluate<{ patched: boolean; wasEnabled: boolean | null }>(serializedPageCall(disableTeamsVideoEffects, null))
    .catch(() => ({ patched: false, wasEnabled: null }));
}

async function teamsHasNoAudioInputs(page: Page): Promise<boolean> {
  return page
    .evaluate<boolean>(
      serializedPageCall(readTeamsHasNoAudioInputs, null),
    )
    .catch(() => false);
}

/** Returns as soon as the target is reached. "absent" ends the wait: a control that is gone reaches no state. */
async function settleTeamsSwitch(
  page: Page,
  selector: string,
  target: "on" | "off",
  budgetMs: number,
): Promise<TeamsSwitchState> {
  const deadline = Date.now() + budgetMs;
  let state = await readTeamsSwitchState(page, selector);
  while (state !== target && state !== "absent" && Date.now() < deadline) {
    await sleep(TEAMS_SWITCH_POLL_MS);
    state = await readTeamsSwitchState(page, selector);
  }
  return state;
}

/**
 * On only when Teams then reports it. Every click is followed by a settle, never an immediate read: a second
 * click is for one Teams dropped. `settleMs` is a parameter for the tests.
 */
async function driveTeamsCamera(
  page: Page,
  cameraEnabled: boolean,
  virtualCameraReady: boolean,
  settleMs: number = TEAMS_SWITCH_SETTLE_MS,
): Promise<boolean> {
  const shouldEnable = cameraEnabled && virtualCameraReady;
  let state = await readTeamsSwitchState(page, CAMERA_SELECTOR);
  const control = page.locator(CAMERA_SELECTOR).first();

  if (shouldEnable) {
    if (state === "off") {
      await control.click({ timeout: 1_000 }).catch(() => {});
      state = await settleTeamsSwitch(page, CAMERA_SELECTOR, "on", settleMs);
      if (state === "off") {
        await control.click({ timeout: 1_000 }).catch(() => {});
        state = await settleTeamsSwitch(page, CAMERA_SELECTOR, "on", settleMs);
      }
    }
    // Never click an unknown switch blindly, and never claim the camera is on unless Teams says so.
    return state === "on";
  }

  if (state === "on") {
    await control.click({ timeout: 1_000 }).catch(() => {});
    state = await settleTeamsSwitch(page, CAMERA_SELECTOR, "off", settleMs);
    if (state === "on") {
      await control.click({ timeout: 1_000 }).catch(() => {});
      state = await settleTeamsSwitch(page, CAMERA_SELECTOR, "off", settleMs);
    }
  }
  return state === "off" || state === "absent";
}

/**
 * Joining with the camera off is safe only when the page's virtual camera is live: Teams then shows an avatar,
 * never a real device.
 */
function teamsCameraSafeToJoin(
  cameraStateReady: boolean,
  cameraEnabled: boolean,
  virtualCameraReady: boolean,
): boolean {
  return cameraStateReady || (cameraEnabled && virtualCameraReady);
}

/**
 * Can only delay a join `teamsCameraSafeToJoin` already allows. `pendingSince` is set once and never again: a
 * flapping reading must not hold the join open until the deadline, because a missing bot is worse than a
 * missing tile.
 */
export function teamsCameraWait(
  cameraMissing: boolean,
  pendingSince: number,
  now: number,
  graceMs: number = TEAMS_CAMERA_GRACE_MS,
): { pendingSince: number; hold: boolean; giveUp: boolean } {
  if (!cameraMissing) return { pendingSince, hold: false, giveUp: false };
  const since = pendingSince === 0 ? now : pendingSince;
  const expired = now - since >= graceMs;
  return { pendingSince: since, hold: !expired, giveUp: expired };
}

/**
 * For the invisible layer over the Join button. The caller has just checked the name, microphone and camera
 * again.
 */
export async function domClickVerifiedTeamsJoin(
  button: Locator,
): Promise<boolean> {
  return button
    .evaluate((element) => {
      if (!(element instanceof HTMLButtonElement)) return false;
      if (!element.isConnected) return false;
      if (element.dataset.tid !== "prejoin-join-button") return false;
      if (
        element.disabled ||
        element.getAttribute("aria-disabled") === "true"
      ) {
        return false;
      }
      element.click();
      return true;
    })
    .catch(() => false);
}

function isMicrosoftLoginUrl(value: string): boolean {
  try {
    const host = new URL(value).hostname.toLowerCase();
    return [
      "login.microsoftonline.com",
      "login.live.com",
      "login.microsoft.com",
    ].includes(host);
  } catch {
    return false;
  }
}

interface TeamsEndStateConfig {
  selector: string;
  inCallSelector: string;
  phrases: string[];
}

/** Runs in the page. Narrow on purpose. */
function readTeamsEndState(cfg: TeamsEndStateConfig): boolean {
  if (document.querySelector(cfg.selector)) return true;
  // "Call ended" can be said in chat or captions, so text counts only once no in-call marker is left.
  if (document.querySelector(cfg.inCallSelector)) return false;
  const text = document.body?.innerText || document.body?.textContent || "";
  return cfg.phrases.some((phrase) => text.includes(phrase));
}

function teamsEndStateEvaluationSource(): string {
  return serializedPageCall(readTeamsEndState, {
    selector: END_SCREEN_SELECTOR,
    inCallSelector: IN_CALL_SELECTOR,
    phrases: END_SCREEN_PHRASES,
  });
}

async function teamsCaptionsOn(page: Page): Promise<boolean> {
  return (
    (await isVisible(
      page,
      '[data-tid="closed-caption-renderer-wrapper"], ' +
        '[data-tid="closed-caption-v2-virtual-list-content"]',
      250,
    )) ||
    (await isVisible(page, '[data-tid="closed-captions-turn-off-button"]', 250))
  );
}

async function waitForTeamsCaptions(page: Page, timeout: number): Promise<boolean> {
  return page
    .locator(
      '[data-tid="closed-caption-renderer-wrapper"], ' +
        '[data-tid="closed-caption-v2-virtual-list-content"]',
    )
    .first()
    .waitFor({ state: "visible", timeout })
    .then(() => true)
    .catch(() => teamsCaptionsOn(page));
}

interface TeamsParticipantSelectors {
  panel: string;
  rosterItems: string;
  liveRosterItems: string;
  stageTiles: string;
  captionAuthors: string;
}

const TEAMS_PARTICIPANT_SELECTORS: TeamsParticipantSelectors = {
  panel: '[data-tid="call-roster"]',
  rosterItems: '[data-cid="roster-participant"], li[role]',
  liveRosterItems: '[data-tid="menur1j"]',
  stageTiles: '[data-stream-type="Video"]',
  captionAuthors: '[data-tid="author"]',
};

/** Runs in the page: no closures. */
function readTeamsParticipantNames(
  cfg: TeamsParticipantSelectors,
): string[] {
  const output: string[] = [];
  const push = (value: string | null | undefined): void => {
    const name = (value || "").trim();
    if (name) output.push(name);
  };
  const ariaName = (element: Element): string =>
    (element.getAttribute("aria-label") || "").split(",")[0].trim();

  for (const panel of Array.from(document.querySelectorAll(cfg.panel))) {
    for (const item of Array.from(panel.querySelectorAll(cfg.rosterItems))) {
      push(ariaName(item));
    }
  }
  for (const item of Array.from(document.querySelectorAll(cfg.liveRosterItems))) {
    push(ariaName(item));
  }
  for (const tile of Array.from(document.querySelectorAll(cfg.stageTiles))) {
    push(tile.getAttribute("data-tid") || tile.getAttribute("aria-label"));
  }
  for (const author of Array.from(document.querySelectorAll(cfg.captionAuthors))) {
    push(author.textContent);
  }
  return output;
}

export function teamsParticipantNamesEvaluationSource(): string {
  return serializedPageCall(readTeamsParticipantNames, TEAMS_PARTICIPANT_SELECTORS);
}

async function enumerateTeamsParticipants(page: Page): Promise<string[]> {
  try {
    if (page.isClosed()) return [];
    await wakeToolbar(page);
    const panel = page.locator(TEAMS_PARTICIPANT_SELECTORS.panel).first();
    const alreadyOpen = await panel.isVisible({ timeout: 250 }).catch(() => false);
    const rosterButton = page
      .locator(`#roster-button, ${IN_MEETING_TOOLBAR} button[aria-label*="people" i]`)
      .first();
    let openedByUs = false;
    if (!alreadyOpen && (await rosterButton.isVisible({ timeout: 500 }).catch(() => false))) {
      try {
        await rosterButton.click({ timeout: 1_000 });
        openedByUs = true;
      } catch {
        /* The stage and caption fallbacks still work. */
      }
    }
    if (openedByUs) {
      await panel.waitFor({ state: "visible", timeout: 3_000 }).catch(() => {});
    }

    const raw = await page
      .evaluate<string[]>(teamsParticipantNamesEvaluationSource())
      .catch(() => null);

    if (openedByUs) {
      const closed = await rosterButton
        .click({ timeout: 1_000 })
        .then(() => true)
        .catch(() => false);
      if (!closed) await page.keyboard.press("Escape").catch(() => {});
    }
    // A failed read must not count toward an empty room.
    if (raw === null) return [];

    // Every name the bot can show under (SELF_NAMES), the same set real.ts drops. A bot counted as its own
    // attendee never leaves.
    const self = new Set(
      [...SELF_NAMES, teamsBotNames.get(page) || BOT_NAME].map(comparableName),
    );
    const seen = new Set<string>();
    const output: string[] = [];
    for (const value of raw) {
      const name = value.trim();
      if (!name || self.has(comparableName(name))) continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      output.push(name);
    }
    recordTeamsRosterRead(page, output.length);
    console.log(`[teams] participants: ${output.length} found`);
    return output;
  } catch {
    return [];
  }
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

type OpenChatResult = "opened" | "disabled" | "unavailable";
interface TeamsChatState {
  seen: Set<string>;
  sentByBot: Set<string>;
  diagnosticsLogged: boolean;
}

const chatStates = new WeakMap<Page, TeamsChatState>();
const CHAT_INPUT_SELECTOR =
  '[data-tid="ckeditor"][contenteditable="true"], ' +
  '[data-tid="ckeditor"] [contenteditable="true"], ' +
  'div[role="textbox"][contenteditable][aria-label*="message" i], ' +
  '[aria-label="Type a message"], [placeholder="Type a message"]';
const CHAT_PANEL_SELECTOR =
  '#chat-pane-list, [data-tid="chat-pane-list"], ' +
  '[data-tid="message-pane-list-runway"], [role="log"]';

function chatStateFor(page: Page): TeamsChatState {
  const existing = chatStates.get(page);
  if (existing) return existing;
  const created: TeamsChatState = {
    seen: new Set<string>(),
    sentByBot: new Set<string>(),
    diagnosticsLogged: false,
  };
  chatStates.set(page, created);
  return created;
}

function teamsChatInput(page: Page): Locator {
  return page.locator(CHAT_INPUT_SELECTOR).first();
}

async function teamsChatDisabled(page: Page): Promise<boolean> {
  const input = teamsChatInput(page);
  if (await input.isVisible({ timeout: 200 }).catch(() => false)) {
    return input
      .isEditable({ timeout: 200 })
      .then((editable) => !editable)
      .catch(() => true);
  }
  const panelText = await teamsChatPanelText(page);
  return /chat (?:is|has been) (?:disabled|unavailable|not available)/i.test(
    panelText || "",
  );
}

async function openTeamsChatPanel(page: Page): Promise<OpenChatResult> {
  const input = teamsChatInput(page);
  if (await input.isVisible({ timeout: 200 }).catch(() => false)) {
    return (await teamsChatDisabled(page)) ? "disabled" : "opened";
  }

  // Try to open the composer first. CHAT_PANEL_SELECTOR is generic enough to match the live captions, which
  // would read as "chat is disabled" before the toggle was ever clicked.
  const panel = page.locator(CHAT_PANEL_SELECTOR).first();
  await wakeToolbar(page);
  const toggle = page
    .locator(
      '#chat-button, [data-inp="chat-button"], [data-tid="chat-button"], ' +
      `${IN_MEETING_TOOLBAR} button[aria-label*="chat" i], ` +
      'button[aria-label="Show conversation"], button[aria-label="Hide conversation"]',
    )
    .first();
  let clicked = false;
  if (await toggle.isVisible({ timeout: 800 }).catch(() => false)) {
    // "Hide conversation" means the panel is open but slow to draw: a click would close it.
    const label = (await toggle.getAttribute("aria-label").catch(() => null)) || "";
    if (!/hide conversation/i.test(label)) {
      try {
        await toggle.click({ timeout: 1_500 });
        clicked = true;
      } catch {
        /* diagnostic below */
      }
    }
  }
  const inputReady = await input
    .waitFor({ state: "visible", timeout: clicked ? 3_000 : 1_000 })
    .then(() => true)
    .catch(() => false);
  if (inputReady) return (await teamsChatDisabled(page)) ? "disabled" : "opened";

  // The composer never appeared, so only now does a message pane mean chat is read-only.
  if (await panel.isVisible({ timeout: 500 }).catch(() => false)) {
    return "disabled";
  }

  const state = chatStateFor(page);
  if (!state.diagnosticsLogged) {
    state.diagnosticsLogged = true;
    const buttonCount = await page
      .locator('[data-tid="calling-toolbar"] button, [data-tid="calling-toolbar"] [role="button"]')
      .count()
      .catch(() => 0);
    console.warn(`[teams] chat panel unavailable (toolbar buttons visible: ${buttonCount})`);
  }
  return "unavailable";
}

async function teamsChatPanelText(page: Page): Promise<string | null> {
  return page
    .locator(CHAT_PANEL_SELECTOR)
    .first()
    .innerText({ timeout: 500 })
    .catch(() => null);
}

interface TeamsChatSelectors {
  bodies: string;
  mentions: string;
  mentionWrappers: string;
  metadata: string;
}

interface TeamsChatBody {
  /** The page's own id when there is one, else the text. */
  id: string;
  text: string;
  leadingMention: string | null;
  afterLeadingMention: string;
}

const TEAMS_CHAT_SELECTORS: TeamsChatSelectors = {
  bodies:
    '[data-tid="chat-pane-message"] > [id^="content-"], ' +
    '[data-tid="chat-pane-message"] [id^="content-"], ' +
    '[data-tid="messageBodyContent"], [data-tid="messageContent"], ' +
    '[data-tid="message-body"], [data-tid="message-content"], [data-message-content], ' +
    '[id^="content-message-body"], [id^="message-body-"] [id^="content-"]',
  // Teams' page uses a Skype schema marker; Graph's chat format uses <at id="…"> for the same thing.
  mentions:
    'at[id], [data-lpc-hover-target-id][aria-label^="Mentioned "], ' +
    '[itemtype="mention"], [itemtype*="schema.skype.com/Mention"]',
  mentionWrappers:
    '[data-lpc-hover-target-id][aria-label^="Mentioned "]',
  metadata:
    '[data-tid="message-author-name"], [data-tid*="message-author"], ' +
    '[data-tid*="timestamp"], [data-tid="message-status"], time, [aria-hidden="true"]',
};

/** Runs in the page. Never reads author or time metadata as commands. */
function readTeamsChatBodies(cfg: TeamsChatSelectors): TeamsChatBody[] {
  const bodies: TeamsChatBody[] = [];
  for (const element of Array.from(document.querySelectorAll(cfg.bodies))) {
    // The innermost node: Teams can wrap it in a heading that also holds hidden "by <author>" text.
    if (element.querySelector(cfg.bodies)) continue;

    const excluded = (node: Node): boolean => {
      let current =
        node.nodeType === Node.ELEMENT_NODE
          ? (node as Element)
          : node.parentElement;
      while (current && current !== element.parentElement) {
        if (current.matches(cfg.metadata)) return true;
        const style = getComputedStyle(current);
        if (style.display === "none" || style.visibility === "hidden") return true;
        const clip = style.clip || "";
        const clipPath = style.clipPath || "";
        if (
          (clip !== "" && clip !== "auto") ||
          clipPath.includes("inset(50%")
        ) {
          return true;
        }
        if (style.position === "absolute" || style.position === "fixed") {
          const rect = current.getBoundingClientRect();
          if (rect.width <= 2 && rect.height <= 2 && style.overflow === "hidden") {
            return true;
          }
        }
        if (current === element) break;
        current = current.parentElement;
      }
      return false;
    };
    const collectText = (afterMention?: Element): string => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      let after = !afterMention;
      let text = "";
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (afterMention?.contains(node)) {
          after = true;
          continue;
        }
        if (after && !excluded(node)) text += node.textContent || "";
      }
      return text.trim();
    };
    const textBefore = (boundary: Element): string => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      let text = "";
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (boundary.contains(node)) break;
        if (!excluded(node)) text += node.textContent || "";
      }
      return text;
    };
    const text = collectText();
    if (!text) continue;

    // data-mid is missing while a message loads, but the content node's id is stable. Keyed by it, the same
    // command can be sent twice without replaying old rows.
    const container = element.closest('[data-tid="chat-pane-message"]');
    const domId =
      element.id ||
      element.getAttribute("data-mid") ||
      element.getAttribute("data-message-id") ||
      container?.id ||
      container?.getAttribute("data-mid") ||
      container?.getAttribute("data-message-id") ||
      "";
    const id = domId ? `dom:${domId}` : `text:${text}`;

    let leadingMention: string | null = null;
    let afterLeadingMention = "";
    const checkedMentions = new Set<Element>();
    for (const mention of Array.from(element.querySelectorAll(cfg.mentions))) {
      const wrapper = mention.closest(cfg.mentionWrappers);
      const token = wrapper && element.contains(wrapper) ? wrapper : mention;
      if (checkedMentions.has(token) || excluded(token)) continue;
      checkedMentions.add(token);
      // Only a leading mention counts: ignore whitespace and Teams' invisible fillers before it, but no visible
      // text.
      if (textBefore(token).replace(/[\s\u200B-\u200D\u2060\uFEFF]/g, "")) {
        continue;
      }

      const labelledName = (token.getAttribute("aria-label") || "")
        .replace(/^Mentioned\s+/i, "")
        .trim();
      leadingMention =
        labelledName || (token.textContent || "").replace(/\s+/g, " ").trim() || null;
      if (leadingMention) {
        afterLeadingMention = collectText(token);
      }
      break;
    }

    bodies.push({ id, text, leadingMention, afterLeadingMention });
  }
  return bodies;
}

/**
 * Teams turns a typed @arctic into a mention of the bot's display name. Put the command word back only when a
 * leading mention names this bot, never for ordinary text with that name.
 */
function normalizeTeamsChatBody(
  body: TeamsChatBody,
  botName: string,
): string {
  const raw = body.text.trim();
  const identity = (value: string): string =>
    value.toLowerCase().replace(/\s+/g, " ").trim();
  const expected = identity(botName);
  const mentioned = identity(body.leadingMention || "");
  // Trust labels Teams adds to guests, not part of the bot's name.
  const undecoratedMention = mentioned.replace(
    /\s+\((?:guest|external|unverified)\)$/,
    "",
  );
  if (
    !expected ||
    undecoratedMention !== expected
  ) {
    return raw;
  }
  const command = body.afterLeadingMention
    .replace(/^[\s\u200B-\u200D\u2060\uFEFF]+/, "")
    .trim();
  return command ? `@${BRAND_HANDLE} ${command}` : `@${BRAND_HANDLE}`;
}

export function teamsChatBodiesEvaluationSource(): string {
  return serializedPageCall(readTeamsChatBodies, TEAMS_CHAT_SELECTORS);
}

async function readTeamsChatBodiesFromPage(page: Page): Promise<TeamsChatBody[]> {
  return page
    .evaluate<TeamsChatBody[]>(teamsChatBodiesEvaluationSource())
    .catch(() => [] as TeamsChatBody[]);
}

async function dismissTeamsInterstitials(page: Page): Promise<void> {
  for (const selector of [
    'button[data-tid="joinOnWeb"]',
    'button[data-tid="joinOnWebButton"]',
    'button:has-text("Continue on this browser")',
    'button:has-text("Join meeting from this browser")',
    'button:has-text("Join on this browser")',
    'button:has-text("Continue without audio or video")',
    '[role="dialog"] button:has-text("Continue without audio or video")',
    '[role="alertdialog"] button:has-text("Continue without audio or video")',
    'button[aria-label="Close"]',
    'button:has-text("Accept all")',
    'button:has-text("Accept")',
    'button:has-text("Got it")',
  ]) {
    await clickIfPresent(page, selector, 150);
  }
}

async function wakeToolbar(page: Page): Promise<void> {
  await page.mouse.move(400, 300).catch(() => {});
  await page.mouse.move(600, 400).catch(() => {});
}

async function isVisible(
  page: Page,
  selector: string,
  timeout: number,
): Promise<boolean> {
  return page
    .locator(selector)
    .first()
    .isVisible({ timeout })
    .catch(() => false);
}

async function clickIfPresent(
  page: Page,
  selector: string,
  timeout: number,
): Promise<boolean> {
  const element = page.locator(selector).first();
  if (!(await element.isVisible({ timeout }).catch(() => false))) return false;
  return element
    .click({ timeout: Math.max(timeout, 500) })
    .then(() => true)
    .catch(() => false);
}
