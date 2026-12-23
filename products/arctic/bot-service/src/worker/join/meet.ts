import type { Locator, Page } from "playwright";
import { config } from "../../config.js";
import { pageHasVirtualCamera } from "../camera.js";
import type { BotSpec } from "../../types.js";
import { sleep } from "../async.js";
import { parseArcticCommand } from "../chatCommands.js";
import type {
  ChatMessage,
  JoinModule,
  JoinProgress,
  ReceiveVideoOutcome,
  ReceiveVideoResult,
} from "./types.js";
import {
  meetSpeakerEvaluationSource,
  SPEAKER_SELECTORS,
  type SpeakerRead,
} from "./meetSpeaker.js";
import { serializedPageCall } from "./pageEvaluate.js";
import { meetCaptionsEvaluationSource, type CaptionRead } from "./meetCaptions.js";
import { clearSignInWall, meetUrlForAccount, signInWallReason } from "./meetSignInWall.js";
import {
  classifyResolutionLabel,
  MEET_RECEIVE_VIDEO_NAMES,
  pickReceiveOption,
  sameResolutionChoice,
  type ReceiveVideoMode,
} from "./meetReceiveVideo.js";
import { SELF_NAMES } from "../../brand.js";
import { connectedEmail, recordMeetSessionVerdict } from "../../profile.js";
import { watchMeetDevice } from "./meetDeviceSignal.js";

/**
 * Google Meet has no media API, so this drives the web page. Signed in is the path production relies on; an
 * empty profile tries a guest join, which the host org may refuse.
 * Each tick checks for the in-call toolbar, a refusal, then the green room, until admitted, refused or timed
 * out.
 */

const LEAVE_SELECTOR = '[aria-label*="Leave call"], button[aria-label*="Leave call"]';
const JOIN_SELECTOR =
  'button:has-text("Join now"), button:has-text("Ask to join"), ' +
  '[aria-label="Join now"], [aria-label="Ask to join"]';

/**
 * This text means not admitted yet, whatever buttons show: the waiting room also has a Leave button and a mic
 * control.
 */
const WAITING_ROOM_PHRASE = "Please wait until a meeting host";

/**
 * Any one proves the bot is in: none exists in the waiting room. Several, so one renamed label does not
 * matter.
 */
const IN_CALL_SELECTOR =
  'button[aria-label*="captions" i], ' +
  'button[aria-label*="Turn on captions" i], ' +
  'button[aria-label*="Show everyone" i], ' +
  'button[aria-label*="People" i], ' +
  'button[aria-label*="Present now" i], ' +
  'button[aria-label*="Share screen" i], ' +
  'button[aria-label*="Raise hand" i]';

/**
 * Waiting cannot clear these. "You can't join this video call" shows for an ended call as well as a refusal,
 * and the page does not say which, so we do not guess: read the debug screenshot.
 */
const BLOCK_PHRASES = [
  "You can't join this video call",
  "You can’t join this video call",
  "Return to home screen",
  "You've been removed from the meeting",
  "You can't create a meeting yourself",
  "Check your meeting code",
  "Your meeting code isn't valid",
];

/**
 * The end screen, where the people count is gone and auto-leave would never fire. Narrow on purpose: every
 * phrase appears only there, so one match may end the meeting.
 */
const END_SCREEN_PHRASES = [
  "Return to home screen",
  "You've been removed from the meeting",
  "You’ve been removed from the meeting",
  "You've left the meeting",
  "You’ve left the meeting",
  "Rate the meeting",
];

/**
 * The link itself is wrong. Must not carry the refusal causes below, or the app points the person at admission
 * and Connect.
 */
const BAD_LINK_PHRASES = [
  "You can't create a meeting yourself",
  "Check your meeting code",
  "Your meeting code isn't valid",
];

/**
 * An ended call and a refused bot read the same, so the causes are listed by our own guess at likelihood. Keep
 * the words "Connect bot account": components/MeetingView.tsx matches them to offer the sign-in link.
 */
const REFUSAL_CAUSES =
  "The meeting may have already ended: Meet shows the same message for an ended " +
  "call as for a refusal. Or the bot wasn't signed in and the host's organization " +
  "doesn't allow participants who aren't (Admin console → Meet safety settings → " +
  "Domain), or no host admitted it from the waiting room. Meet also refuses, for " +
  "a while, a bot that has knocked and been withdrawn or denied several times. " +
  "Check the meeting is still live, sign the bot's Google account in (app → " +
  "Settings → Connect bot account), wait a couple of minutes, and admit it when " +
  "it knocks.";

/**
 * A device flag goes inside the parenthesis, so it survives the 300-character clamp and leaves the opening
 * that the app and the classifier match. `signedOut` is the green room's verdict; lib/meeting-connection-ui.ts
 * matches "Google account is signed out".
 */
export function meetBlockedMessage(blocked: string, deviceFlag: number | null, signedOut = false): string {
  if (BAD_LINK_PHRASES.includes(blocked)) {
    return `Google Meet rejected the link ("${blocked}"). Double-check the meeting link or code.`;
  }
  const flag = deviceFlag ? `; Meet device flag ${deviceFlag}` : "";
  return `Google Meet wouldn't let the bot in ("${blocked}"${flag}). ${signedOut ? MEET_SIGNED_OUT_CAUSE : REFUSAL_CAUSES}`;
}

const MEET_SIGNED_OUT_CAUSE =
  "The notetaker's Google account is signed out, so Meet treated it as a guest. " +
  "A manager can reconnect it from the account menu's Connect item, then send the bot back in.";

/** Not a sign-in problem, so no Connect wording: the app must not offer a sign-in that would not help. */
export const MEET_DENIED_CAUSE =
  "Someone in the Google Meet call denied the bot's request to join. If that was " +
  "a mistake, wait a couple of minutes, send it once more and admit it when it knocks.";

export const MEET_REQUEST_TIMEOUT_CAUSE =
  "Timed out in the Meet waiting room: nobody answered the bot's request to join, " +
  "so Meet withdrew it.";

/**
 * Null for anything else. Matched on the request wording alone: the denial page also carries "Return to home
 * screen", and "You can't join" says nothing about a knock.
 */
function meetAdmissionRefusal(text: string): "denied" | "request_timeout" | null {
  const t = text.replace(/\s+/g, " ");
  if (/denied your request to join/i.test(t)) return "denied";
  if (/no ?one responded to your request to join/i.test(t)) return "request_timeout";
  return null;
}

async function readMeetSpeakerObservation(
  page: Page
): Promise<SpeakerRead | null> {
  return page
    .evaluate<SpeakerRead>(meetSpeakerEvaluationSource(SPEAKER_SELECTORS))
    .catch(() => null);
}

export const meet: JoinModule = {
  async join(
    page: Page,
    spec: BotSpec,
    onProgress?: (s: JoinProgress) => void,
    signal?: AbortSignal
  ): Promise<void> {
    // Before the first navigation: the registration happens while the green room loads.
    const device = watchMeetDevice(page, ({ status, flag }) =>
      console.log(`[${spec.botId}] [join] meet-device status=${status} flag=${flag ?? "unreadable"}`)
    );
    await page.goto(meetUrlForAccount(spec.meetingUrl, connectedEmail("google")), {
      waitUntil: "domcontentloaded",
      timeout: 60_000,
    });
    await dismissInterstitials(page);

    // Long enough for a host to admit the bot from the waiting room.
    const deadline = Date.now() + 6 * 60_000;
    let joinClicked = false;
    let nameFilled = false;
    let waitingSignaled = false;
    let signInWallAttempted = false;
    // Meet's own answer to "is the bot signed in?", recorded once per join (recordMeetSessionVerdict).
    let guestNameSeen = false;
    let sessionVerdictRecorded = false;

    while (Date.now() < deadline) {
      // Cancelled: the page is being closed. Every check below swallows its errors, so without this the loop would
      // poll a dead page to the deadline and hold the slot.
      if (signal?.aborted) return;

      // Admitted only when an in-call-only marker shows: the waiting room has a Leave button too.
      if (await isVisible(page, LEAVE_SELECTOR, 500)) {
        const stillWaiting = await page
          .evaluate((phrase) => (document.body?.innerText || "").includes(phrase), WAITING_ROOM_PHRASE)
          .catch(() => false);
        if (!stillWaiting && (await isVisible(page, IN_CALL_SELECTOR, 500))) return;
      }

      // Clears what would otherwise stall the join: consent banners, device prompts, the account chooser.
      await dismissInterstitials(page);

      // On accounts.google.com no selector below can match. With the password set, clear the wall once (a wrong
      // password must never retry toward a lockout); otherwise fail fast with the cause.
      const wall = signInWallReason(page.url());
      if (wall) {
        // Either alone is worth an attempt: a challenge for the second factor needs only the key.
        if ((config.googlePassword || config.googleTotpSecret) && !signInWallAttempted) {
          signInWallAttempted = true;
          console.log("[join] Google re-verification wall: attempting break-glass sign-in");
          if (await clearSignInWall(page, config.googlePassword, signal, config.googleTotpSecret || undefined)) {
            console.log("[join] sign-in wall cleared, resuming join");
            continue;
          }
        }
        throw new Error(
          signInWallAttempted
            ? `${wall} Automatic re-sign-in did not clear it: the challenge may need ` +
              "a human (2FA/captcha), or BOT_GOOGLE_PASSWORD is stale."
            : wall
        );
      }

      // Before blockReason: "Return to home screen" is on the denial page too, and would file it as a refusal of
      // unknown cause.
      if (joinClicked) {
        const answer = meetAdmissionRefusal(await pageText(page));
        if (answer === "denied") throw new Error(MEET_DENIED_CAUSE);
        if (answer === "request_timeout") throw new Error(MEET_REQUEST_TIMEOUT_CAUSE);
      }

      const blocked = await blockReason(page);
      if (blocked) throw new Error(meetBlockedMessage(blocked, device.flag(), guestNameSeen));

      if (!joinClicked) {
        if (!nameFilled) {
          const nameInput = page
            .locator('input[placeholder="Your name"], input[aria-label="Your name"]')
            .first();
          if (await nameInput.isVisible().catch(() => false)) {
            guestNameSeen = true;
            if (!sessionVerdictRecorded) {
              sessionVerdictRecorded = true;
              recordMeetSessionVerdict(false);
            }
            await nameInput.fill(spec.botName).catch(() => {});
            // Check the value landed: Meet keeps the join button disabled until there is a name, so a swallowed fill error
            // would stall the join.
            const value = await nameInput.inputValue().catch(() => "");
            nameFilled = value.trim().length > 0;
          }
        }
        await clickIfPresent(page, '[aria-label*="Turn off microphone"]', 300);
        // Click "Turn on camera" only when the virtual camera is live in this page: otherwise the toggle drives the
        // real camera, and a box with a webcam must never broadcast it. On any doubt it is turned off. Meet remembers
        // the toggle per profile, so click either way.
        let cameraSafe = true;
        if (config.cameraEnabled && (await pageHasVirtualCamera(page))) {
          await clickIfPresent(page, '[aria-label*="Turn on camera"]', 300);
        } else {
          await clickIfPresent(page, '[aria-label*="Turn off camera"]', 300);
          // A camera that is off shows "Turn on camera". If it does not show, the click may have missed: try once more.
          // A box without a camera shows neither.
          if (!(await isVisible(page, '[aria-label*="Turn on camera"]', 300))) {
            await clickIfPresent(page, '[aria-label*="Turn off camera"]', 300);
          }
          // Fail closed: with no virtual camera, a camera that is still on blocks the join this tick. If that never
          // clears we time out rather than broadcast a webcam.
          cameraSafe = !(await isVisible(page, '[aria-label*="Turn off camera"]', 200));
        }

        const joinBtn = page.locator(JOIN_SELECTOR).first();
        const joinReady =
          cameraSafe &&
          (await joinBtn.isVisible().catch(() => false)) &&
          (await joinBtn.isEnabled().catch(() => false));
        if (joinReady) {
          // A ready join button with no name field means signed in: a guest's stays disabled until a name is typed.
          if (!sessionVerdictRecorded && !guestNameSeen) {
            sessionVerdictRecorded = true;
            recordMeetSessionVerdict(true);
          }
          // Only a click that landed counts: a disabled or detached button throws, and the loop must not believe it
          // knocked.
          try {
            await joinBtn.click({ timeout: 3000 });
            joinClicked = true;
          } catch {
            // The button went stale mid-attempt: retry next tick.
          }
        }
      } else if (!waitingSignaled) {
        // Tell the app once, so it can ask the person to admit the bot. Awaited, so it never lands after the in_call
        // status.
        waitingSignaled = true;
        await onProgress?.("waiting_admission");
      }

      // Not page.waitForTimeout: an abort must land at once, and that page is what is being torn down.
      await sleep(1000, signal);
    }

    // The bot was never judged on its identity, so do not point at Connect.
    throw new Error(
      joinClicked
        ? "Timed out in the Meet waiting room: the host never admitted the bot."
        : "Timed out before a Meet join control appeared: the green room never " +
          "rendered. See the join screenshot in the debug directory."
    );
  },

  async participantCount(page: Page): Promise<number | null> {
    // Null when it cannot be read: a missing count must never read as "the bot is alone", which would end a full
    // meeting.
    const n = await page
      .evaluate<number | null>(meetParticipantCountEvaluationSource())
      .catch(() => null);
    return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : null;
  },

  async enableCaptions(page: Page): Promise<void> {
    // Captions carry each speaker's real name, which `activeSpeaker` reads. Never throws. Every step is a toggle
    // and the strip mounts a moment after the click, so wait for it before the next step: a second toggle would
    // turn captions back off.
    const isOn = () => meetCaptionsOn(page);
    const waitOn = async (): Promise<boolean> => {
      for (let waited = 0; waited < CAPTIONS_SETTLE_MS; waited += 250) {
        if (await isOn()) return true;
        await sleep(250);
      }
      return isOn();
    };
    try {
      if (await isOn()) return;
      await wakeToolbar(page);

      // Its label has changed more than once, so match aria-pressed as well.
      const onBtn = page
        .getByRole("button", { name: MEET_CAPTIONS_ON_NAME })
        .or(page.locator('button[aria-label*="caption" i][aria-pressed="false"]'))
        .first();
      if (await onBtn.isVisible({ timeout: 800 }).catch(() => false)) {
        await onBtn.click({ timeout: 3000 }).catch(() => {});
        if (await waitOn()) return void dbg("captions on (toolbar button)");
      }

      // Meet moves the button there when the toolbar is narrow, as when the chat panel is open.
      const more = page.getByRole("button", { name: /^\s*more options\s*$/i }).first();
      if (await more.isVisible({ timeout: 800 }).catch(() => false)) {
        await more.click({ timeout: 2000 }).catch(() => {});
        const item = page.getByRole("menuitem", { name: MEET_CAPTIONS_ON_NAME }).first();
        if (await item.isVisible({ timeout: 1500 }).catch(() => false)) {
          await item.click({ timeout: 2000 }).catch(() => {});
          if (await waitOn()) return void dbg("captions on (More options)");
        } else {
          await page.keyboard.press("Escape").catch(() => {});
        }
      }

      // The `c` key, once per settle window: a second press would turn captions off again. Focus the body first, or
      // the chat box gets a "c".
      const last = captionKeyAt.get(page) ?? 0;
      if (Date.now() - last >= CAPTIONS_KEY_GAP_MS) {
        captionKeyAt.set(page, Date.now());
        await page.locator("body").click({ timeout: 500, position: { x: 5, y: 5 } }).catch(() => {});
        await page.keyboard.press("c").catch(() => {});
        if (await waitOn()) return void dbg("captions on (c shortcut)");
      }

      const labels = await page
        .locator('button[aria-label*="caption" i]')
        .evaluateAll((els) => els.map((e) => `${e.getAttribute("aria-label")}|${e.getAttribute("aria-pressed")}`))
        .catch(() => [] as string[]);
      dbg(`captions still off; caption buttons seen: ${labels.length ? labels.join(", ") : "none"}`);
    } catch {
      /* Best effort: activeSpeaker still has its tile fallback. */
    }
  },

  async setReceiveVideo(page: Page, mode: ReceiveVideoMode): Promise<ReceiveVideoResult> {
    return setMeetReceiveVideo(page, mode);
  },

  async activeSpeaker(page: Page): Promise<string | null> {
    const read = await readMeetSpeakerObservation(page);
    return read?.speaker ?? null;
  },

  async activeSpeakerObservation(page: Page): Promise<SpeakerRead | null> {
    return readMeetSpeakerObservation(page);
  },

  async speakerDiagnostics(page: Page): Promise<SpeakerRead | null> {
    return readMeetSpeakerObservation(page);
  },

  async readCaptions(page: Page): Promise<CaptionRead | null> {
    return page.evaluate<CaptionRead>(meetCaptionsEvaluationSource()).catch(() => null);
  },

  async leave(page: Page): Promise<void> {
    await clickIfPresent(page, LEAVE_SELECTOR, 3000);
  },

  async enumerateParticipants(page: Page): Promise<string[]> {
    return enumerateMeetParticipants(page);
  },

  async callEnded(page: Page): Promise<boolean> {
    if (page.isClosed()) return true;
    return page
      .evaluate((phrases) => {
        const text = document.body?.innerText || "";
        return phrases.some((p) => text.includes(p));
      }, END_SCREEN_PHRASES)
      .catch(() => false);
  },

  async readChat(page: Page): Promise<ChatMessage[]> {
    // Disabled chat is still readable, so commands still arrive.
    const opened = await openChatPanel(page);
    if (opened === "unavailable") {
      dbg("readChat: openChatPanel=unavailable, returning []");
      return [];
    }
    const text = await panelText(page);
    if (text === null) {
      dbg("readChat: panelText=null (couldn't find [role=log] etc.)");
      // One screenshot per meeting (panelSnapDone).
      const state = chatStateFor(page);
      if (!state.panelSnapDone) {
        state.panelSnapDone = true;
        await page
          .screenshot({ path: "/app/debug/readchat-no-panel.png", fullPage: true })
          .catch(() => {});
        dbg("readChat: saved debug screenshot to /app/debug/readchat-no-panel.png");
      }
      return [];
    }

    const state = chatStateFor(page);
    const delta = takeNewMeetChatLines(state, text);
    if (delta.grewBy !== 0 || delta.candidateCount > 0) {
      dbg(
        `readChat: panelText len=${text.length} (grewBy=${delta.grewBy}), snapshotLines=${delta.candidateCount}, ` +
          `new=${delta.lines.length}`
      );
    }

    // Walks the full snapshot, not the new lines: a repeated author header is deduplicated out of those.
    const attribution = attributeMeetChatLines(meetChatLines(text), state.roster);
    const at = new Date().toISOString();
    const out: ChatMessage[] = [];
    let filteredBot = 0;
    let filteredChrome = 0;
    for (const line of delta.lines) {
      // Without this the greeting's own help text would trigger the parser and the bot would answer itself.
      if (state.sentByBot.has(line.text)) {
        filteredBot++;
        continue;
      }
      const att = attribution.get(line.id);
      if (!att) {
        filteredChrome++;
        continue;
      }
      out.push({ id: line.id, sender: att.sender ?? "participant", text: line.text, at });
    }
    if (delta.candidateCount > 0) {
      dbg(
        `readChat: passed filters: ${out.length} (filteredSeen=${delta.filteredSeen}, filteredBot=${filteredBot}, filteredChrome=${filteredChrome})`
      );
    }
    return out;
  },

  noteRoster(page: Page, names: string[]): void {
    const roster = chatStateFor(page).roster;
    for (const raw of names) {
      const name = raw.trim();
      if (name) roster.add(name);
    }
  },

  async sendChat(page: Page, text: string): Promise<boolean> {
    const opened = await openChatPanel(page);
    if (opened === "unavailable") {
      console.warn("[meet] sendChat: could not open the chat panel: skipping message");
      return false;
    }
    if (opened === "disabled") {
      // Do not type anyway: Meet drops it, or shows a toast the participants cannot act on.
      console.warn("[meet] sendChat: Meet reports chat is disabled for this meeting: skipping message");
      return false;
    }
    const input = chatInputLocator(page);
    if (!(await input.isVisible({ timeout: 2000 }).catch(() => false))) {
      console.warn("[meet] sendChat: chat panel opened but the input field never appeared");
      return false;
    }
    await input.click({ timeout: 2000 }).catch(() => {});
    await input.focus().catch(() => {});

    // Before typing, so a readChat poll during the send does not take the bot's own message for a command.
    const state = chatStateFor(page);
    const lines = text.split("\n");
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed) state.sentByBot.add(trimmed);
    }

    // Shift+Enter for a newline: a plain Enter sends.
    for (let i = 0; i < lines.length; i++) {
      await page.keyboard.type(lines[i], { delay: 10 }).catch(() => {});
      if (i < lines.length - 1) {
        await page.keyboard.down("Shift").catch(() => {});
        await page.keyboard.press("Enter").catch(() => {});
        await page.keyboard.up("Shift").catch(() => {});
      }
    }
    await page.keyboard.press("Enter").catch(() => {});
    // Some Meet builds do not send on Enter.
    const sendBtn = page.getByRole("button", { name: /send.*message/i }).first();
    if (await sendBtn.isVisible({ timeout: 300 }).catch(() => false)) {
      await sendBtn.click({ timeout: 500 }).catch(() => {});
    }
    return true;
  },
};

// Meet has no roster API, so this opens the People panel. Keyed on `[data-participant-id]`, with several
// fallbacks for the name. Never throws: on any failure it returns [].

const PEOPLE_BUTTON_SELECTOR =
  '[aria-label*="People" i], [aria-label*="Show everyone" i], [aria-label*="participants" i]';

const PARTICIPANT_PANEL_MOUNT_MS = 3000;

const PANEL_READY_SELECTOR =
  '[role="dialog"][aria-label*="People" i], ' +
  '[role="dialog"][aria-label*="participants" i], ' +
  'div[data-participant-count]';

/**
 * Falls back to the video grid's tiles when the panel does not open, and closes the panel afterwards. Never
 * throws. Logs a count only: names are never logged.
 */
export async function enumerateMeetParticipants(page: Page): Promise<string[]> {
  try {
    if (page.isClosed()) return [];

    // The button, not Ctrl+Alt+P, which is inconsistent across Meet builds.
    await wakeToolbar(page);
    const peopleBtn = page.locator(PEOPLE_BUTTON_SELECTOR).first();
    const opened = await peopleBtn
      .isVisible({ timeout: 500 })
      .catch(() => false);
    if (opened) {
      await peopleBtn.click({ timeout: 1000 }).catch(() => {});
    }

    const panelReady = await page
      .locator(PANEL_READY_SELECTOR)
      .first()
      .waitFor({ state: "visible", timeout: PARTICIPANT_PANEL_MOUNT_MS })
      .then(() => true)
      .catch(() => false);

    // The video tiles carry `[data-participant-id]` too, so this still reads whoever is on screen.
    const raw = await readParticipantNamesFromDom(page, SPEAKER_SELECTORS.badgeSel);

    // Escape first, because it is safe to repeat; then the toggle.
    try {
      if (panelReady) {
        await page.keyboard.press("Escape").catch(() => {});
      }
    } catch {
      /* The caller does not need the panel to close. */
    }

    // Drop every label this bot can appear under: signed in, Meet shows the Google account's name, not BOT_NAME.
    const selfNames = SELF_NAMES.map((n) =>
      n
        .toLowerCase()
        .replace(/\([^)]*\)/g, " ")
        .replace(/\s+/g, " ")
        .trim(),
    ).filter(Boolean);
    const seen = new Set<string>();
    const out: string[] = [];
    for (const nameRaw of raw) {
      const trimmed = nameRaw.trim();
      if (!trimmed) continue;
      const lower = trimmed.toLowerCase();
      if (seen.has(lower)) continue;
      // Meet can add "(You)" to the name; compare without it.
      const comparable = lower
        .replace(/\([^)]*\)/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      if (selfNames.includes(comparable)) continue;
      seen.add(lower);
      out.push(trimmed);
    }

    // "Seen", not "present": caption badges outlive their speaker. Presence is participantCount's question.
    dbg(`roster: ${out.length} name(s) seen (tiles + caption badges, cumulative)`);
    return out;
  } catch {
    // Expected on a page mid-navigation, so no stack in the log.
    return [];
  }
}

/** Runs in the page. Exported so a test can run the exact function. */
function readMeetParticipantNames(badge: string): string[] {
  const out: string[] = [];
  const push = (s: string | null | undefined): void => {
    const t = (s || "").trim();
    if (t) out.push(t);
  };
  const tiles = Array.from(document.querySelectorAll("[data-participant-id]"));
  for (const tile of tiles) {
    // Meet renames the class every few months, so try several.
    const nameEl =
      tile.querySelector("[data-self-name]") ||
      tile.querySelector("[data-name]") ||
      tile.querySelector('[class*="name" i]');
    if (nameEl?.textContent?.trim()) {
      push(nameEl.textContent);
      continue;
    }
    const tip = tile.querySelector("[data-tooltip]");
    if (tip) push(tip.getAttribute("data-tooltip"));
  }
  // Anyone captioned was there, so add those names when the tiles gave none. The caller removes duplicates.
  for (const b of Array.from(document.querySelectorAll(badge))) push(b.textContent);
  return out;
}

/**
 * How many people Meet says are in the call now. Never count what the page left behind: leave-when-alone uses
 * this. Tries Meet's own `data-participant-count`, then any aria-label about people that has a digit, skipping
 * those without one. Null means unknown, never "alone".
 */
export function readMeetParticipantCount(_: null): number | null {
  // Always the largest candidate: reading too high keeps the bot in the call, reading too low ends a live
  // meeting. "1 of 5 people" must never read as 1.
  let best = 0;
  for (const el of Array.from(
    document.querySelectorAll("[data-participant-count]")
  )) {
    const v = Number(el.getAttribute("data-participant-count"));
    if (Number.isFinite(v) && v > best) best = v;
  }
  if (best > 0) return best;
  for (const el of Array.from(
    document.querySelectorAll('[aria-label*="participant" i], [aria-label*="people" i]')
  )) {
    for (const run of el.getAttribute("aria-label")?.match(/\d+/g) ?? []) {
      const v = Number(run);
      if (v > best) best = v;
    }
  }
  if (best > 0) return best;
  // Newer Meet names the People button by aria-labelledby and shows the count as a bare digit beside it, so
  // neither source above has it.
  for (const el of Array.from(document.querySelectorAll("[aria-labelledby]"))) {
    const label = (el.getAttribute("aria-labelledby") ?? "")
      .split(/\s+/)
      .map((id) => (id ? document.getElementById(id)?.textContent ?? "" : ""))
      .join(" ");
    if (!/participant|people/i.test(label)) continue;
    for (const run of el.textContent?.match(/\d+/g) ?? []) {
      const v = Number(run);
      if (v > best) best = v;
    }
  }
  return best > 0 ? best : null;
}

export function meetParticipantCountEvaluationSource(): string {
  return serializedPageCall(readMeetParticipantCount, null);
}

export function meetParticipantNamesEvaluationSource(
  badgeSel: string
): string {
  return serializedPageCall(readMeetParticipantNames, badgeSel);
}

function readParticipantNamesFromDom(page: Page, badgeSel: string): Promise<string[]> {
  return page
    .evaluate<string[]>(meetParticipantNamesEvaluationSource(badgeSel))
    .catch(() => [] as string[]);
}

// "Audio only" stops Meet sending video nobody watches. There is no API, so this clicks through Settings. The
// names it looks for live in meetReceiveVideo.ts.

const RECEIVE_VIDEO_BUDGET_MS = 8_000;
/** A step never waits past what is left of the budget. */
const RV_FIND_MS = 1_500;
const RV_DIALOG_MS = 2_500;
const RV_CLICK_MS = 1_500;
const RV_READ_MS = 500;
const RV_VERIFY_READS = 4;
const RV_VERIFY_POLL_MS = 250;
const RV_CLOSE_WAIT_MS = 500;

/**
 * Audio only, or back to Auto. Never throws: any exception reads as "error". Worst case about 14 s. `now` is
 * for tests.
 */
export async function setMeetReceiveVideo(
  page: Page,
  mode: ReceiveVideoMode,
  opts: { now?: () => number } = {},
): Promise<ReceiveVideoResult> {
  const now = opts.now ?? Date.now;
  const start = now();
  const deadline = start + RECEIVE_VIDEO_BUDGET_MS;
  const opened = { menu: false, settings: false };
  let outcome: ReceiveVideoOutcome = "error";
  try {
    outcome = await walkToReceiveResolution(
      page,
      mode,
      (want) => Math.min(want, deadline - now()),
      opened,
    );
  } catch {
    outcome = "error";
  } finally {
    await closeMeetSettings(page, opened);
  }
  return { mode, outcome, ms: Math.max(0, Math.round(now() - start)) };
}

async function walkToReceiveResolution(
  page: Page,
  mode: ReceiveVideoMode,
  left: (want: number) => number,
  opened: { menu: boolean; settings: boolean },
): Promise<ReceiveVideoOutcome> {
  const names = MEET_RECEIVE_VIDEO_NAMES;
  // Not isVisible: its timeout is ignored, and every control here mounts a moment after the click. A spent
  // budget is "not found".
  const appears = (loc: Locator, want: number): Promise<boolean> => {
    const ms = left(want);
    if (ms <= 0) return Promise.resolve(false);
    return loc.waitFor({ state: "visible", timeout: ms }).then(() => true, () => false);
  };
  // No budget left: false, not attempted. An attempt that fails throws, and the caller reports "error".
  const click = async (loc: Locator): Promise<boolean> => {
    const ms = left(RV_CLICK_MS);
    if (ms <= 0) return false;
    await loc.click({ timeout: ms });
    return true;
  };

  await wakeToolbar(page);
  const more = page.getByRole("button", { name: names.moreOptions }).first();
  if (!(await appears(more, RV_FIND_MS))) return "no-menu";
  opened.menu = true;
  if (!(await click(more))) return "no-menu";

  const item = page.getByRole("menuitem", { name: names.settingsItem }).first();
  if (!(await appears(item, RV_FIND_MS)) || !(await click(item))) return "no-settings";
  opened.settings = true;
  const dialog = meetSettingsDialog(page);
  if (!(await appears(dialog, RV_DIALOG_MS))) return "no-settings";

  const tab = dialog
    .getByRole("tab", { name: names.videoTab })
    .or(dialog.getByRole("button", { name: names.videoTab }))
    .first();
  if (!(await appears(tab, RV_FIND_MS)) || !(await click(tab))) return "no-video-tab";

  // A Material select names itself by aria-labelledby on some builds and only by a <label> on others.
  const control = dialog
    .getByRole("combobox", { name: names.receiveControl })
    .or(dialog.getByRole("button", { name: names.receiveControl }))
    .or(dialog.getByLabel(names.receiveControl))
    .first();
  if (!(await appears(control, RV_FIND_MS))) return "no-control";
  const before = classifyResolutionLabel(await receiveControlText(control));
  if (before?.kind === mode) return "already";

  if (!(await click(control))) return "no-option";
  // Page-wide: a Material listbox can mount outside the dialog.
  const options = page.getByRole("option");
  if (!(await appears(options.first(), RV_FIND_MS))) return "no-option";
  const labels = await options.allInnerTexts();
  const pick = pickReceiveOption(labels, mode);
  if (pick < 0) return "no-option";
  const chosen = classifyResolutionLabel(labels[pick]);
  // With no Auto, restoring picks the most video on offer, which may already be set.
  if (sameResolutionChoice(before, chosen)) return "already";
  if (!(await click(options.nth(pick)))) return "no-option";

  for (let i = 0; i < RV_VERIFY_READS; i++) {
    if (i > 0) await sleep(RV_VERIFY_POLL_MS);
    const after = classifyResolutionLabel(await receiveControlText(control));
    if (sameResolutionChoice(after, chosen)) return "applied";
    if (left(RV_VERIFY_POLL_MS) <= 0) break;
  }
  return "not-verified";
}

/** By name, else by content for a build that leaves it unnamed. */
function meetSettingsDialog(page: Page): Locator {
  const names = MEET_RECEIVE_VIDEO_NAMES;
  return page
    .getByRole("dialog", { name: names.settingsDialog })
    .or(
      page
        .getByRole("dialog")
        .filter({ has: page.getByRole("tab", { name: names.videoTab }) }),
    )
    .first();
}

async function receiveControlText(control: Locator): Promise<string> {
  const text = await control.innerText({ timeout: RV_READ_MS }).catch(() => "");
  const aria = await control
    .getAttribute("aria-label", { timeout: RV_READ_MS })
    .catch(() => null);
  return `${text}\n${aria ?? ""}`;
}

/**
 * Escape closes one layer per press, so repeat only while the Settings dialog is up, then use its Close
 * button. With nothing opened press nothing: Escape in a call can close a side panel. The dialog loads late,
 * so once Settings was clicked wait for it before calling it closed. Never throws.
 */
async function closeMeetSettings(
  page: Page,
  opened: { menu: boolean; settings: boolean },
): Promise<void> {
  try {
    const dialog = meetSettingsDialog(page);
    const gone = (): Promise<boolean> =>
      dialog
        .waitFor({ state: "hidden", timeout: RV_CLOSE_WAIT_MS })
        .then(() => true, () => false);
    if (opened.settings) {
      await dialog.waitFor({ state: "visible", timeout: RV_DIALOG_MS }).catch(() => {});
    }
    if (opened.menu) await page.keyboard.press("Escape").catch(() => {});
    for (let i = 0; i < 2 && !(await gone()); i++) {
      await page.keyboard.press("Escape").catch(() => {});
    }
    if (!(await gone())) {
      await dialog
        .getByRole("button", { name: /^\s*close\b/i })
        .first()
        .click({ timeout: RV_CLICK_MS })
        .catch(() => {});
    }
  } catch {
    /* best-effort, like the click-through itself */
  }
}

// Meet has no chat API, so this drives the panel. When the role-based locators miss, dumpToolbarButtons prints
// the names on the page.

interface MeetChatCursor {
  lastText: string;
  seenCounts: Map<string, number>;
}

interface ChatState extends MeetChatCursor {
  /** So readChat skips the bot's own messages, or it would answer its own commands. */
  sentByBot: Set<string>;
  /**
   * Every name seen in this call, kept after somebody leaves: they still wrote their lines. Tells an author
   * header from a message. Empty until the first scrape.
   */
  roster: Set<string>;
  /** One debug screenshot per meeting, not one per poll. */
  panelSnapDone: boolean;
  /** One button dump per meeting, not one per poll. */
  rosterDumped: boolean;
}
// Per page: the module is shared by concurrent meetings.
const chatStateByPage = new WeakMap<Page, ChatState>();

function chatStateFor(page: Page): ChatState {
  let s = chatStateByPage.get(page);
  if (!s) {
    s = {
      lastText: "",
      seenCounts: new Map(),
      sentByBot: new Set(),
      roster: new Set(),
      panelSnapDone: false,
      rosterDumped: false,
    };
    chatStateByPage.set(page, s);
  }
  return s;
}

interface MeetChatDelta {
  /** A distinct id for repeated text. */
  lines: Array<{ id: string; text: string }>;
  candidateCount: number;
  filteredSeen: number;
  grewBy: number;
}

const meetChatLines = (text: string): string[] =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

/**
 * The panel has no message ids. Lines are numbered per exact text, so a repeated `beat` counts again; every
 * other exact line counts once, because a duplicate in Meet's DOM must never replay an old `leave` or
 * recording command.
 */
function takeNewMeetChatLines(cursor: MeetChatCursor, text: string): MeetChatDelta {
  const grewBy = text.length - cursor.lastText.length;
  if (text === cursor.lastText) {
    return { lines: [], candidateCount: 0, filteredSeen: 0, grewBy };
  }
  cursor.lastText = text;

  const candidates = meetChatLines(text);
  const snapshotCounts = new Map<string, number>();
  const lines: Array<{ id: string; text: string }> = [];
  let filteredSeen = 0;
  for (const line of candidates) {
    const occurrence = (snapshotCounts.get(line) ?? 0) + 1;
    snapshotCounts.set(line, occurrence);
    const seen = cursor.seenCounts.get(line) ?? 0;
    const repeatable = parseArcticCommand(line)?.command === "beat";
    if (seen > 0 && (!repeatable || occurrence <= seen)) {
      filteredSeen++;
      continue;
    }
    cursor.seenCounts.set(line, repeatable ? occurrence : 1);
    lines.push({ id: JSON.stringify([line, occurrence]), text: line });
  }

  return {
    lines,
    candidateCount: candidates.length,
    filteredSeen,
    grewBy,
  };
}

const MEET_TIME_LABEL = /^\d{1,2}:\d{2}(\s?[ap]\.?m\.?)?$/i;

/**
 * One known phrase, not a list: chrome that slips through is a cosmetic bug, while an eager filter silently
 * loses real chat.
 */
const MEET_PANEL_NOISE = /^messages can only be seen/i;

interface MeetChatAttribution {
  /** Absent when the header was "You", unknown, or not drawn yet. */
  sender?: string;
}

/**
 * Tells messages from author headers and time labels. It must walk the whole snapshot, since a repeated header
 * is missing from the new lines; keys are the same `[line, occurrence]` ids.
 * A line that parses as a command is always a message, so nobody's name can make the bot drop one. A message
 * that equals another person's name reads as a header: accepted, it costs one line.
 */
function attributeMeetChatLines(
  candidates: string[],
  roster: ReadonlySet<string>,
): Map<string, MeetChatAttribution> {
  const out = new Map<string, MeetChatAttribution>();
  const counts = new Map<string, number>();
  let sender: string | undefined;
  for (const line of candidates) {
    const occurrence = (counts.get(line) ?? 0) + 1;
    counts.set(line, occurrence);
    if (!parseArcticCommand(line)) {
      if (line === "You") {
        // The bot's own header. Clear the sender rather than skip the lines: anything the sentByBot filter leaves is a
        // participant's, kept without a name.
        sender = undefined;
        continue;
      }
      if (roster.has(line)) {
        sender = line;
        continue;
      }
      if (MEET_TIME_LABEL.test(line)) continue;
      if (MEET_PANEL_NOISE.test(line)) continue;
    }
    out.set(JSON.stringify([line, occurrence]), sender ? { sender } : {});
  }
  return out;
}

/** Broad on purpose: a wrong textbox is harmless, because sendChat stops when what it typed did not land. */
function chatInputLocator(page: Page) {
  return page
    .getByRole("textbox", { name: /send.*message|message everyone|to everyone/i })
    .or(page.locator('textarea[placeholder*="Send a message" i]'))
    .or(page.locator('div[contenteditable="true"][aria-label*="message" i]'))
    .first();
}

function chatToggleLocator(page: Page) {
  return page
    .getByRole("button", { name: /^chat( with everyone)?$|show chat|in.call messages|open chat/i })
    .first();
}

const CHAT_PANEL_MOUNT_MS = 3000;

/**
 * Opens the chat panel only when it is not already showing, since the toggle would close it. "disabled": the
 * panel is there but Meet says chat is not available. "unavailable": no chat to reach. The panel mounts late,
 * so a second click on the same toggle must be avoided.
 */
type OpenChatResult = "opened" | "disabled" | "unavailable";

async function openChatPanel(page: Page): Promise<OpenChatResult> {
  const inputReady = async (timeoutMs: number) =>
    chatInputLocator(page)
      .waitFor({ state: "visible", timeout: timeoutMs })
      .then(() => true)
      .catch(() => false);

  if (await inputReady(200)) {
    return (await chatIsDisabled(page)) ? "disabled" : "opened";
  }

  // A mouse move resets Meet's idle timer.
  await wakeToolbar(page);

  // Focus the body first: a shortcut sent while an off-screen element has focus is lost.
  await page.locator("body").click({ timeout: 500, position: { x: 5, y: 5 } }).catch(() => {});
  await page.keyboard.press("Control+Alt+KeyC").catch(() => {});
  if (await inputReady(CHAT_PANEL_MOUNT_MS)) {
    console.log("[meet] openChatPanel: opened via Ctrl+Alt+C");
    return (await chatIsDisabled(page)) ? "disabled" : "opened";
  }

  // A shortcut that took focus can restart the idle timer.
  await wakeToolbar(page);
  const toggle = chatToggleLocator(page);
  const toggleClicked = await tryClick(toggle, "named toggle");
  if (toggleClicked && (await inputReady(CHAT_PANEL_MOUNT_MS))) {
    console.log("[meet] openChatPanel: opened via named toggle");
    return (await chatIsDisabled(page)) ? "disabled" : "opened";
  }

  // If the named toggle was just clicked, do not click again: this locator matches the same button and would
  // close the panel. Wait one more mount instead.
  if (toggleClicked) {
    if (await inputReady(CHAT_PANEL_MOUNT_MS)) {
      console.log("[meet] openChatPanel: opened via named toggle (delayed mount)");
      return (await chatIsDisabled(page)) ? "disabled" : "opened";
    }
  } else {
    await wakeToolbar(page);
    const anyChatBtn = page.getByRole("button", { name: /chat|message/i }).first();
    if (await tryClick(anyChatBtn, "broad sweep")) {
      if (await inputReady(CHAT_PANEL_MOUNT_MS)) {
        console.log("[meet] openChatPanel: opened via broad sweep");
        return (await chatIsDisabled(page)) ? "disabled" : "opened";
      }
    }
  }

  // Once per meeting: on the end screen there is no chat, and readChat asks every 2s.
  const state = chatStateFor(page);
  if (!state.rosterDumped) {
    state.rosterDumped = true;
    await dumpToolbarButtons(page);
  }
  return "unavailable";
}

/** A message sent into either state is silently dropped, so tell the caller instead. */
async function chatIsDisabled(page: Page): Promise<boolean> {
  const disabledSend = await page
    .getByRole("button", { name: /chat isn.t available/i })
    .first()
    .isVisible({ timeout: 200 })
    .catch(() => false);
  if (disabledSend) return true;
  const inputDisabled = await chatInputLocator(page)
    .isEditable({ timeout: 200 })
    .then((editable) => !editable)
    .catch(() => false);
  return inputDisabled;
}

/** "Visible and the click did not throw" counts as clicked; inputReady is the real test. */
async function tryClick(loc: Locator, label: string): Promise<boolean> {
  if (!(await loc.isVisible({ timeout: 1000 }).catch(() => false))) {
    console.warn(`[meet] openChatPanel: ${label} not visible`);
    return false;
  }
  try {
    await loc.click({ timeout: 1500 });
    return true;
  } catch (err) {
    console.warn(
      `[meet] openChatPanel: ${label} click failed:`,
      err instanceof Error ? err.message : err
    );
    return false;
  }
}

const CAPTIONS_SETTLE_MS = 4000;
/** A toggle: never press it twice inside this window. */
const CAPTIONS_KEY_GAP_MS = 15_000;
/** Never one that turns them off. */
const MEET_CAPTIONS_ON_NAME = /^\s*(turn on|show|start) captions|^\s*captions\s*$/i;
const captionKeyAt = new WeakMap<Page, number>();

/** Any of: Meet offers to turn them off, the toggle reads pressed, or the strip is mounted. */
async function meetCaptionsOn(page: Page): Promise<boolean> {
  const count = (loc: Locator) => loc.count().catch(() => 0);
  if ((await count(page.getByRole("button", { name: /turn off captions|stop captions|hide captions/i }))) > 0) return true;
  if ((await count(page.locator('button[aria-label*="caption" i][aria-pressed="true"]'))) > 0) return true;
  for (const sel of SPEAKER_SELECTORS.regionSelectors) {
    if ((await count(page.locator(sel))) > 0) return true;
  }
  return false;
}

async function wakeToolbar(page: Page): Promise<void> {
  await page.mouse.move(400, 300).catch(() => {});
  await page.mouse.move(600, 400).catch(() => {});
  await page.mouse.move(400, 500).catch(() => {});
}

/** Must never fail the caller. */
async function dumpToolbarButtons(page: Page): Promise<void> {
  try {
    const buttons = await page.evaluate(() => {
      const out: Array<{ name: string; label: string; tooltip: string }> = [];
      for (const el of Array.from(document.querySelectorAll("button, [role='button']"))) {
        const rect = (el as HTMLElement).getBoundingClientRect();
        if (rect.width < 8 || rect.height < 8) continue;
        const label = el.getAttribute("aria-label") || "";
        const tooltip = el.getAttribute("data-tooltip") || "";
        const text = (el.textContent || "").trim().slice(0, 40);
        if (!label && !tooltip && !text) continue;
        out.push({ name: text, label, tooltip });
      }
      return out;
    });
    console.warn(
      "[meet] openChatPanel FAILED. Visible button roster (name / aria-label / data-tooltip):\n" +
        buttons
          .map((b) => `  - text="${b.name}" aria="${b.label}" tooltip="${b.tooltip}"`)
          .join("\n")
    );
    // `-openchat`, so it does not overwrite the join-failure shot.
    await page
      .screenshot({ path: "/app/debug/openchat-failure.png", fullPage: true })
      .catch(() => {});
  } catch {
    /* Diagnostic only: never let this hide the real failure. */
  }
}

async function panelText(page: Page): Promise<string | null> {
  // Some Meet builds have no log role, only aria-live.
  const panel = page
    .locator('[role="log"]')
    .or(page.locator('[aria-live="polite"][role="region"]'))
    .or(page.locator('[aria-live="polite"]'))
    .first();
  return panel.innerText({ timeout: 500 }).catch(() => null);
}

function dbg(msg: string): void {
  console.log(`[meet] ${msg}`);
}

/**
 * Consent banners, device prompts and the account chooser. A missing element is a no-op, so this is safe on
 * every tick.
 */
async function dismissInterstitials(page: Page): Promise<void> {
  for (const sel of [
    'button:has-text("Got it")',
    'button:has-text("Accept all")',
    'button:has-text("I agree")',
    'button:has-text("Dismiss")',
    'button:has-text("Continue without microphone")',
    'button:has-text("Continue without camera")',
    'button:has-text("Continue")',
    'button:has-text("Join anyway")',
  ]) {
    await clickIfPresent(page, sel, 150);
  }
  // Only when that screen's heading is up, so it never fires on the green room. The profile holds one signed-in
  // account.
  const chooser = page.locator('text=/Choose an account/i').first();
  if (await chooser.isVisible({ timeout: 150 }).catch(() => false)) {
    await clickIfPresent(page, '[data-identifier], [data-email], li[role="link"], div[role="link"]', 150);
  }
}

async function pageText(page: Page): Promise<string> {
  return page.evaluate(() => document.body?.innerText || "").catch(() => "");
}

/** Return the refusal phrase Meet is showing, or null if none. */
async function blockReason(page: Page): Promise<string | null> {
  return page
    .evaluate((phrases) => {
      const text = document.body?.innerText || "";
      return phrases.find((p) => text.includes(p)) || null;
    }, BLOCK_PHRASES)
    .catch(() => null);
}

async function isVisible(page: Page, selector: string, timeout: number): Promise<boolean> {
  return page
    .locator(selector)
    .first()
    .isVisible({ timeout })
    .catch(() => false);
}

async function clickIfPresent(page: Page, selector: string, timeout: number): Promise<void> {
  const el = page.locator(selector).first();
  if (await el.isVisible({ timeout }).catch(() => false)) {
    await el.click().catch(() => {});
  }
}
