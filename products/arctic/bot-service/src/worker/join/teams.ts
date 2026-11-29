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

/** Microsoft Teams anonymous web-client join. Selector maintenance lives here. */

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
 * Where a by-name toolbar fallback may look. A signed-in join runs the full
 * Teams client, whose left app rail has its own "Chat" (and other app) buttons:
 * an unscoped `button[aria-label*="chat"]` matched the rail first, navigated
 * the whole client to the Chat app and docked the meeting into the corner call
 * monitor, which left the bot with no toolbar, no chat, no roster and no video
 * for the rest of the call (Acme). A guest join has no rail.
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
 * How long Teams may take to COMMIT a device toggle we clicked.
 *
 * These controls are not checkboxes. Clicking one starts a device acquisition,
 * and `aria-checked` flips only once Teams has committed the new state — so
 * reading it back in the same tick reads the state the click was meant to
 * change. That is what this file did earlier, and the retry it fed
 * was the bug: a second click landed while the first was still in flight and
 * toggled the camera straight back off, after which `driveTeamsCamera` reported
 * a truthful "not on" and the join proceeded anyway (see the fail-open arm of
 * teamsCameraSafeToJoin). The bot joined with no branded tile, silently, for
 * the whole call — the "I don't see the bot" report.
 *
 * So: poll the switch until it settles, and only then decide whether a second
 * click is warranted. The budget is per attempt and generous on purpose — it is
 * spent in the pre-join screen, where nothing is waiting on us but a join that
 * has a ten-minute deadline of its own.
 */
const TEAMS_SWITCH_SETTLE_MS = 4_000;
const TEAMS_SWITCH_POLL_MS = 250;

/**
 * How long the join waits for a REQUESTED camera before going in without it.
 *
 * Joining camera-off is safe (Teams degrades to an avatar) and that safety is
 * not what this guards — `teamsCameraSafeToJoin` still decides that. This
 * guards the PRODUCT: the branded tile is the one brand surface every
 * participant in the call looks at, and clicking Join on the first pass, while
 * Teams was still committing the toggle, threw it away for the whole call.
 * Bounded, because a tile is never worth failing a join over.
 */
const TEAMS_CAMERA_GRACE_MS = 15_000;

/**
 * Contract-stable user-facing causes. None may contain the phrases that make
 * MeetingView offer the Google fix; the two sign-in causes open with the words
 * the app's isTeamsSignInRequired keys on, which offers Connect → Teams.
 *
 * The lobby wording follows Microsoft's external-bot detection (MC1251206, on
 * by default): a detected bot is held in the lobby under "Suspected threats"
 * whatever the meeting's lobby setting, and the join alert offers no Admit
 * button for it. An admin may instead block detected bots outright
 * (MC1459141). What a blocked bot is shown is undocumented, so the denial and
 * no-lobby causes name both readings.
 */
export const TEAMS_DENIED_CAUSE =
  "Teams turned the notetaker away from the lobby: an organizer denied it, or the " +
  "organizer's Teams policy blocks detected meeting bots. Try again and ask an organizer " +
  "to admit it from Suspected threats; if it is refused again at once, ask their Teams " +
  "admin about external bots.";
export const TEAMS_SIGNIN_CAUSE =
  "This Teams meeting requires participants to sign in, but the notetaker joined Teams as " +
  "an anonymous guest. Ask the organizer's Teams admin to allow anonymous participants, or " +
  "sign the bot into a Microsoft 365 account of the organizer's tenant on the Connect page.";
/** A join that carried the connected Microsoft account still met the sign-in
 * page: Entra no longer honours the session the profile holds. */
export const TEAMS_SESSION_EXPIRED_CAUSE =
  "Teams sent the notetaker to Microsoft's sign-in page although its Microsoft account is " +
  "connected: the session expired or was revoked, or a sign-in policy now asks for MFA " +
  "again. Sign the bot into Teams again on the Connect page, then try again.";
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

export const TEAMS_JOIN_FAILURE_REASONS = [
  TEAMS_DENIED_CAUSE,
  TEAMS_SIGNIN_CAUSE,
  TEAMS_SESSION_EXPIRED_CAUSE,
  TEAMS_CAPTCHA_CAUSE,
  TEAMS_BAD_LINK_CAUSE,
  TEAMS_LOBBY_TIMEOUT_CAUSE,
  TEAMS_NO_LOBBY_CAUSE,
  TEAMS_PREJOIN_TIMEOUT_CAUSE,
  TEAMS_SERVER_CAUSE,
] as const;

/**
 * Which timeout the join deadline means. A bot that reached the lobby waited
 * on a person; one that asked to join and never saw the lobby or the call was
 * most likely refused by policy (or the lobby wording drifted), and telling
 * that user to go and admit it sends them to someone who cannot.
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

export interface TeamsPageSignals {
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

/** Closure-free body/structural classifier evaluated once per join tick. */
export function readTeamsPageSignals(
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
/** Pages whose profile carries the bot's Microsoft 365 account (see real.ts). */
const teamsSignedInPages = new WeakSet<Page>();

export function markTeamsSignedIn(page: Page): void {
  teamsSignedInPages.add(page);
}

/** The phrase of Teams' "Sign in to join the meeting" modal (SIGNIN_PHRASES). */
const SIGN_IN_TO_JOIN_PHRASE = "you need to be signed in";

/**
 * Whether a signed-in join that met Teams' "Sign in to join the meeting" modal
 * should retry once as the anonymous guest.
 *
 * the web client shows that modal to the bot's connected
 * Microsoft 365 account on every meeting link, with the session still live
 * (Entra issues a code silently and the client loads signed in). Clicking its
 * "Sign in" signs in silently and lands on the Teams home page, dropping the
 * meeting, on both teams.microsoft.com and teams.cloud.microsoft. Every client
 * Teams join failed on it as "session expired". The guest join still reaches
 * the prejoin, so the call is recorded as a guest rather than lost.
 *
 * Only the modal qualifies: Microsoft's own sign-in page means the session
 * really is gone, and that keeps failing as expired.
 */
export function teamsShouldFallBackToGuest(
  signedIn: boolean,
  alreadyFellBack: boolean,
  signinPhrase: string,
  url: string,
): boolean {
  return signedIn && !alreadyFellBack && signinPhrase === SIGN_IN_TO_JOIN_PHRASE && !isMicrosoftLoginUrl(url);
}

/** Origins whose cookies and storage carry the Microsoft account into a Teams page. */
const MICROSOFT_ACCOUNT_ORIGINS = [
  "https://teams.microsoft.com",
  "https://teams.cloud.microsoft",
  "https://login.microsoftonline.com",
  "https://login.microsoft.com",
  "https://login.live.com",
];

/**
 * Drop the Microsoft account from this join's browser so the next load is an
 * anonymous guest. The profile is the join's own throwaway copy (real.ts), so
 * nothing outside this meeting loses the session.
 */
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

/**
 * Whether the prejoin's name requirement is met. A guest join must type the
 * disclosed bot name; a signed-in join has no name field at all — Teams shows
 * the account's own display name, which the tenant admin set when creating it.
 */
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
    // A signed-in join goes in with its camera OFF. The full client sends a
    // camera through its video-effects pipeline, which never settles on this
    // GPU-less box, and once one request is stuck there the camera never
    // publishes for the rest of the call (Acme: switch ON, no
    // sender). real.ts turns effects off in the call and only then turns the
    // camera on (ensureTeamsCameraSending). The guest client has no effects.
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
    // When the branded tile was first asked for and still hasn't appeared. 0 is
    // "not pending" — either it is on, or this box never wanted it.
    let cameraPendingSince = 0;
    let cameraGiveUpLogged = false;

    while (Date.now() < deadline) {
      if (signal?.aborted) return;

      const prejoinVisible = await isVisible(page, PREJOIN_JOIN_SELECTOR, 350);
      const inCall = await isVisible(page, IN_CALL_SELECTOR, 350);
      const signals = await teamsPageSignals(page);
      if (signals.lobby) everSawLobby = true;

      // The prejoin control is a hard negative: Teams' lobby is a disabled
      // prejoin screen and can expose toolbar-ish controls that look in-call.
      if (!prejoinVisible && inCall && !signals.lobby) {
        // This modal can mount just after admission. Settle briefly and clear it
        // before returning: the worker posts its greeting before captions run.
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

      // Teams occasionally drops a lobby connection back onto an enabled
      // prejoin control. Re-arm after a short stability window, but keep the
      // progress notification one-shot across retries.
      if (
        joinClicked &&
        joinVisible &&
        joinEnabled &&
        Date.now() - joinClickedAt >= LOBBY_REARM_MS
      ) {
        joinClicked = false;
      }

      if (!joinClicked) {
        // A guest join must carry the explicit disclosed bot name — never an
        // optional best effort. A signed-in join shows the account's name.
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
            // The current consumer client can leave a pointer-intercepting
            // hydration shroud over a fully rendered Join button. Re-check the
            // disclosure and both device gates after Playwright's wait, then
            // dispatch only the canonical enabled button through the DOM.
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
    // Only the badge itself proves the badge selector; a count the roster
    // supplied says nothing about it.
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

      // One role/name fallback for builds where the menu ids churned.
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
      /* best-effort; speaking tiles remain the fallback */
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
        // Full client fallback below; light-meetings normally succeeds above.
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
/** Pages whose People badge has been read as a number at least once. */
const teamsBadgeSeen = new WeakSet<Page>();

interface TeamsCountRead {
  /** The first toolbar badge's text, or null when no badge is drawn. */
  badge: string | null;
  inCall: boolean;
}

/** Closure-free page read for participantCount. */
export function readTeamsCountSignals(cfg: {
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
 * Teams draws the People badge only while two or more are in the call: when
 * the last other person leaves, the badge goes rather than reading "1". Read as
 * unknown, that left the bot in an empty call until its hard cap (
 * a Teams meeting held in_call for hours after its only guest left). So a
 * missing badge, while the call is still up, means the bot is alone, but only
 * once this page has drawn a badge we could read: that proves the selector
 * matches this Teams build, so a renamed badge cannot read as an empty room
 * and end a live meeting.
 *
 * When the badge gives no number at all, the roster's count stands in for it
 * (`roster`, from teamsRosterCount; null when the roster has no answer either).
 */
export function teamsParticipantCount(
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
 * What this page's roster reads have shown, for participantCount when the
 * People badge gives no number.
 *
 * The client a bot signed in to a Teams account joins through draws no badge
 * the selector above reads, so participantCount read unknown for the whole call
 * and the bot stayed in the empty room until its four-hour cap. a
 * 30-minute call held a bot, one of the box's three slots, for four hours, and
 * the updater's wait for idle bots timed out behind it. The roster scrape
 * (enumerateParticipants, every 30 s) does read that client: it counted that
 * room down to nobody, and across two days of live Teams calls (about 560
 * reads) it never read an empty room while anyone was in it.
 */
export interface TeamsRosterState {
  /** When the last good read finished (epoch ms). */
  at: number;
  /** People other than the bot in the last good read. */
  others: number;
  /** Good reads in a row that named nobody but the bot. */
  emptyStreak: number;
  /** A read on this page has named someone other than the bot. */
  namedOthers: boolean;
}

/** Empty roster reads in a row (30 s apart) before the bot counts as alone. */
export const TEAMS_ROSTER_EMPTY_READS = 3;
/** A roster read older than this (two and a half periods) says nothing about the room now. */
export const TEAMS_ROSTER_FRESH_MS = 75_000;

const teamsRosterStates = new WeakMap<Page, TeamsRosterState>();

export function nextTeamsRosterState(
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

/** Fold one good roster read into this page's state. Exported for the tests. */
export function recordTeamsRosterRead(page: Page, others: number, now = Date.now()): void {
  teamsRosterStates.set(page, nextTeamsRosterState(teamsRosterStates.get(page), others, now));
}

/**
 * The roster's count, the bot included, or null when it has no answer. An
 * empty roster means alone only once a read on this page has named someone
 * else, which proves the scrape matches this Teams build (a renamed list
 * cannot read as an empty room), and only after TEAMS_ROSTER_EMPTY_READS reads
 * in a row, so one read taken while the list redrew cannot end a live call.
 */
export function teamsRosterCount(
  roster: TeamsRosterState | undefined,
  inCall: boolean,
  now: number,
): number | null {
  if (!roster || !inCall || !roster.namedOthers) return null;
  if (now - roster.at > TEAMS_ROSTER_FRESH_MS) return null;
  if (roster.others > 0) return roster.others + 1;
  return roster.emptyStreak >= TEAMS_ROSTER_EMPTY_READS ? 1 : null;
}

export function parseTeamsParticipantCount(text: string | null): number | null {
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
  // Playwright's locator.isChecked() returns false for some non-input ARIA
  // switches instead of rejecting. That would turn a missing/hydrating state
  // into a false "off" reading. Only a native checkbox/radio owns a reliable
  // boolean checked property; every other state-less control remains unknown.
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
  // Custom switches sometimes mirror state in a literal checked attribute.
  // Native inputs were handled above because their attribute is only the
  // default state and can disagree with the live checked property.
  const checked = await control.getAttribute("checked").catch(() => null);
  if (checked === "true" || checked === "checked" || checked === "") return "on";
  if (checked === "false") return "off";
  return "unknown";
}

export async function driveTeamsSwitchOff(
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
 * An absent mute control is safe only when the browser itself proves there is
 * no microphone it could publish. Prefer the native prototype method so this
 * check sees enumeration failures hidden by the virtual-camera device wrapper;
 * any missing API, rejection or malformed result stays fail-closed.
 */
export async function readTeamsHasNoAudioInputs(_unused: null): Promise<boolean> {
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
 * Make the signed-in client's video-effects manager report no effect, so its
 * camera path skips the effects pipeline and hands the track straight to the
 * sender. Same reach as attendee's Teams bot (disableVideoEffects): the active
 * call is found through Teams' own debug handles. Returns whether the manager
 * was found and patched; a client that moved it reads false, not an error.
 */
export function disableTeamsVideoEffects(_unused: null): { patched: boolean; wasEnabled: boolean | null } {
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
    // A getter on the manager, not a method: read it, then shadow it.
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

/**
 * Read the switch until it reaches `target`, the control goes away, or the
 * budget runs out — the answer being whatever it settled on.
 *
 * Returns as soon as the target is reached, so the budget is a ceiling and not
 * a delay: a switch Teams commits optimistically costs one read, exactly as
 * before. "absent" ends the wait because a control that is gone will never
 * reach any state, and the callers already have an answer for it.
 */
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
 * Drive the camera toward its requested UI state and report only a verified
 * result. Enabling succeeds only when Teams subsequently reports ON; virtual
 * camera safety and avatar degradation are handled separately by the caller.
 *
 * Each click is followed by a SETTLE (see TEAMS_SWITCH_SETTLE_MS), never by a
 * same-tick re-read: the second click exists to recover a click Teams dropped,
 * and it can only tell the difference once the first one has had time to land.
 * `settleMs` is that budget, a parameter solely so the unit tests can model a
 * slow toggle without spending real seconds on it.
 */
export async function driveTeamsCamera(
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
    // Never blind-click an unknown switch merely to force the branded tile,
    // and never claim the camera is enabled unless Teams verifies it.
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
 * Joining with the camera still off is safe only when the requested camera is
 * backed by the page-level virtual patch; Teams then degrades to an avatar
 * instead of exposing a real device. Keep that safety decision distinct from
 * driveTeamsCamera's verified-state result.
 */
export function teamsCameraSafeToJoin(
  cameraStateReady: boolean,
  cameraEnabled: boolean,
  virtualCameraReady: boolean,
): boolean {
  return cameraStateReady || (cameraEnabled && virtualCameraReady);
}

/**
 * The branded tile's bounded wait, as a decision over the clock the join loop
 * keeps. Safety is not in scope here — `teamsCameraSafeToJoin` owns that, and
 * this can only ever DELAY a join it has already called safe.
 *
 * The problem it solves: joining camera-off is safe, so the fail-open arm above
 * says yes on the very first pass — before Teams has had a chance to commit the
 * toggle we just clicked. That threw the tile away for the whole call, because
 * nothing turns the camera on again once the bot is in. So hold briefly, then
 * go in regardless and let the caller say what was lost.
 *
 * `pendingSince` is anchored ONCE and never rearmed: `cameraMissing` is
 * re-derived each pass from a live page call, and a rearming clock would let
 * one flap of it hold the join open until the ten-minute deadline — trading a
 * missing tile for a missing bot, which is the worse failure by far.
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
 * Bypass Teams' pointer-intercepting hydration shroud without weakening the
 * prejoin safety gate. The caller has already re-verified the disclosed name,
 * microphone and virtual-camera state; this accepts only Teams' canonical,
 * connected, enabled Join button.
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

/** Closure-free, deliberately narrow post-call reader. */
export function readTeamsEndState(cfg: TeamsEndStateConfig): boolean {
  if (document.querySelector(cfg.selector)) return true;
  // Chat/captions can contain phrases such as "Call ended" while the meeting
  // is live. Text is terminal only after every strong in-call marker is gone.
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

/** Closure-free Teams roster/stage/caption union. */
export function readTeamsParticipantNames(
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
        /* stage/caption fallbacks still work */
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
    // A read that failed is no read: it must not count toward an empty room.
    if (raw === null) return [];

    // Every name the bot can show under: the typed name on a guest join, and
    // on a signed-in join the account's own display name (BOT_ACCOUNT_NAME, in
    // SELF_NAMES), the same set the attendance stream drops (real.ts). A bot
    // counted as its own attendee is never alone, so it never leaves.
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
  // At most 256 characters: the pattern below is quadratic on a long name.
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

  // The composer wasn't found — try to open it BEFORE concluding anything from
  // CHAT_PANEL_SELECTOR. That selector's `[role="log"]` fallback is generic
  // enough to match some other live region Teams tags the same way (live
  // captions are a common one, and this bot turns those on for every call —
  // see enableCaptions). Checking it first — as an earlier version of this
  // function did — meant a caption region satisfying it read as "chat is
  // disabled" on the very first poll, before the toggle was ever clicked, and
  // readChat/sendChat never worked for the rest of the call.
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
    // "Hide conversation" means Teams already believes the panel is open —
    // clicking it would close a panel that's merely slow to render its
    // composer, not reveal one. Leave it alone and just wait a beat instead.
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

  // Composer never appeared, whether or not a toggle click landed. NOW a
  // generic message-pane sighting is read as a genuinely read-only/disabled
  // chat (Teams omits the composer without its usual "chat disabled" sentence)
  // rather than as a reason to skip trying to open it in the first place.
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

export interface TeamsChatBody {
  /** Stable DOM identity when Teams exposes one; text fallback otherwise. */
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
  // Teams' current rendered DOM uses the Skype schema marker. Microsoft
  // Graph's canonical chat body format uses <at id="…"> for the same token.
  mentions:
    'at[id], [data-lpc-hover-target-id][aria-label^="Mentioned "], ' +
    '[itemtype="mention"], [itemtype*="schema.skype.com/Mention"]',
  mentionWrappers:
    '[data-lpc-hover-target-id][aria-label^="Mentioned "]',
  metadata:
    '[data-tid="message-author-name"], [data-tid*="message-author"], ' +
    '[data-tid*="timestamp"], [data-tid="message-status"], time, [aria-hidden="true"]',
};

/** Closure-free message-body reader: never treats author/time metadata as commands. */
export function readTeamsChatBodies(cfg: TeamsChatSelectors): TeamsChatBody[] {
  const bodies: TeamsChatBody[] = [];
  for (const element of Array.from(document.querySelectorAll(cfg.bodies))) {
    // Prefer the innermost known content node. Current Teams can wrap a clean
    // message-body node in an accessibility heading that also contains
    // visually-hidden "by <author>" text.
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

    // data-mid is absent while some Teams clients hydrate a message, but the
    // content node's id is already stable. Keying by that identity lets a user
    // send the same command twice without replaying every old rendered row on
    // each 2-second poll. The text fallback preserves older generic shapes.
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
      // A mention later in a sentence is ordinary message content. Ignore
      // whitespace and the invisible editor fillers Teams places before a
      // leading mention, but no visible text.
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
 * Teams replaces a typed @arctic token with a participant mention whose text
 * is the bot's display name (for example "Arctic Notetaker (Guest)"). Restore
 * the platform-neutral command token only when that structural leading mention
 * names this bot; ordinary text containing the display name is never promoted.
 */
export function normalizeTeamsChatBody(
  body: TeamsChatBody,
  botName: string,
): string {
  const raw = body.text.trim();
  const identity = (value: string): string =>
    value.toLowerCase().replace(/\s+/g, " ").trim();
  const expected = identity(botName);
  const mentioned = identity(body.leadingMention || "");
  // Teams decorates anonymous/external participants differently across the
  // consumer and enterprise clients. These are platform trust labels, not part
  // of the disclosed bot name, so all three still identify this exact bot.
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
