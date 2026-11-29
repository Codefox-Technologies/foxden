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
 * Google Meet join flow. Meet has no official media API, so we drive the web UI.
 *
 * Two join paths. With a Google session loaded (see real.ts) the
 * bot joins as that identity — the supported path, and the one exercised
 * against real calls. With an empty profile it tries a guest join: type a name
 * in the green room, knock, wait for a host to admit. Whether that is refused
 * is the host org's setting (Meet safety settings → Domain), which defaults to
 * allowing participants who aren't signed in on non-Education Workspace — so it
 * is plausible, but we have not confirmed it end-to-end on a live call and the
 * signed-in path is what production relies on. The flow is a small state
 * machine: each tick we check for the
 * in-call toolbar (admitted), a hard refusal (bail with a clear message), or the
 * green room (fill name, mute, click join) — looping until admitted, refused, or
 * timed out. This tolerates the waiting room (host admits later) and the
 * signed-in path (no name field).
 */

const LEAVE_SELECTOR = '[aria-label*="Leave call"], button[aria-label*="Leave call"]';
const JOIN_SELECTOR =
  'button:has-text("Join now"), button:has-text("Ask to join"), ' +
  '[aria-label="Join now"], [aria-label="Ask to join"]';

/**
 * Text Meet renders in the waiting room. Presence of this string means the bot
 * is NOT admitted yet, no matter what buttons are visible in the toolbar — the
 * waiting room also has a Leave button and a mic control (which used to be
 * enough to trip our previous "admitted" check into a false positive that then
 * blew up sendChat with "Chat isn't available", since only host-messages chat
 * exists pre-admission).
 */
const WAITING_ROOM_PHRASE = "Please wait until a meeting host";

/**
 * In-call-only markers. Any ONE of these being present is proof the bot has
 * been admitted: none of them exist in the waiting room, which strips the
 * toolbar down to mic/camera/more/leave (see the openchat-failure debug shot
 * that caught this). Broad enough to survive Meet renaming any single label.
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
 * Phrases that end the attempt — whatever they mean, waiting longer can't clear
 * them. They do NOT all mean the same thing: "You can't join this video call" is
 * what Meet renders for a call that has already ENDED as well as for one that
 * turned the bot away, and the page exposes nothing else to separate the two, so
 * we don't guess. (Diagnosing a failure means the debug screenshot, not this list.)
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
 * Post-call end-screen markers — shown once the bot is no longer in the call
 * (everyone left, or the bot was removed). Meet swaps the in-call UI for a
 * "Return to home screen" / "Rejoin" / star-rating screen where the people-count
 * pill is gone, so `participantCount` reads UNKNOWN forever and auto-leave never
 * fires. `callEnded` keys off these to tear down promptly instead. Deliberately
 * narrow: every phrase here appears ONLY on the end screen, never mid-call, so a
 * match can safely end the meeting on the first read.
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
 * The subset Meet is unambiguous about: the link/code itself is wrong. These get
 * their own message and must NOT carry the refusal causes below, or the app
 * points the user at admission and Connect for what is really a bad link.
 */
const BAD_LINK_PHRASES = [
  "You can't create a meeting yourself",
  "Check your meeting code",
  "Your meeting code isn't valid",
];

/**
 * Causes of a refusal, since the page can't tell us which one it is — an ended
 * call and a turned-away bot render the same string. Ordering them by likelihood
 * is a judgement, not something Meet reports: read the debug screenshot before
 * trusting it.
 *
 * Keep the "Connect bot account" wording — components/MeetingView.tsx matches it
 * to decide whether to offer the sign-in link on a failed meeting.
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
 * The message for a page that ended the attempt (see BLOCK_PHRASES). A non-zero
 * device flag (meetDeviceSignal.ts) goes inside the parenthesis, so it survives
 * the worker's 300-character clamp and leaves the head that the app and the
 * failure classifier match on untouched.
 *
 * `signedOut` is the green room's verdict (Meet asked for a guest name, see
 * recordMeetSessionVerdict). Then the cause is known, and the ended-call
 * wording is what hid it. lib/meeting-connection-ui.ts
 * keys on "Google account is signed out".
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

/**
 * Someone in the call said no to the knock. Unlike the refusal above this is
 * unambiguous, and it is not a sign-in problem: no Connect wording, so the app
 * does not offer a sign-in that would not have helped.
 */
export const MEET_DENIED_CAUSE =
  "Someone in the Google Meet call denied the bot's request to join. If that was " +
  "a mistake, wait a couple of minutes, send it once more and admit it when it knocks.";

/** Meet withdrew the knock itself because nobody answered it. */
export const MEET_REQUEST_TIMEOUT_CAUSE =
  "Timed out in the Meet waiting room: nobody answered the bot's request to join, " +
  "so Meet withdrew it.";

/**
 * How the page answered a knock with a no: a person said no ("denied") or Meet
 * gave up waiting for one ("request_timeout"). Null for anything else. Keyed on
 * the request wording alone: the denial page also carries "Return to home
 * screen", and a bare "You can't join" or "Access denied" says nothing about a
 * knock.
 */
export function meetAdmissionRefusal(text: string): "denied" | "request_timeout" | null {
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
    // Before the first navigation: the registration it reads happens while the
    // green room loads.
    const device = watchMeetDevice(page, ({ status, flag }) =>
      console.log(`[${spec.botId}] [join] meet-device status=${status} flag=${flag ?? "unreadable"}`)
    );
    await page.goto(meetUrlForAccount(spec.meetingUrl, connectedEmail("google")), {
      waitUntil: "domcontentloaded",
      timeout: 60_000,
    });
    await dismissInterstitials(page);

    // Generous deadline: covers the host admitting the bot from the waiting room.
    const deadline = Date.now() + 6 * 60_000;
    let joinClicked = false;
    let nameFilled = false;
    let waitingSignaled = false;
    let signInWallAttempted = false;
    // Meet's own answer to "is the bot signed in?", recorded once per join —
    // see recordMeetSessionVerdict for why the cookie check can't be trusted.
    let guestNameSeen = false;
    let sessionVerdictRecorded = false;

    while (Date.now() < deadline) {
      // Cancelled (DELETE /bots/:id, or the meeting hard-cap): the worker is
      // already closing this page out from under us. Every check below swallows
      // its own errors, so without this the loop would happily poll a dead page
      // to the 6-min deadline and hold the concurrency slot for that long.
      if (signal?.aborted) return;

      // Admitted — but ONLY if a genuinely in-call-only marker is present.
      // The waiting room also has a Leave button, so `LEAVE_SELECTOR` alone
      // used to false-match and return here while the bot was still waiting
      // to be admitted (caught by the openchat-failure debug shot: the bot
      // was tripping into the "in_call → send greeting" path in the waiting
      // room, where the chat panel is host-messages-only and rejects sends).
      if (await isVisible(page, LEAVE_SELECTOR, 500)) {
        const stillWaiting = await page
          .evaluate((phrase) => (document.body?.innerText || "").includes(phrase), WAITING_ROOM_PHRASE)
          .catch(() => false);
        if (!stillWaiting && (await isVisible(page, IN_CALL_SELECTOR, 500))) return;
      }

      // Best-effort: clear any interstitial that would otherwise stall the state
      // machine until the 6-min timeout (consent banner, device prompt, account
      // chooser). Each handler is a no-op when its element is absent.
      await dismissInterstitials(page);

      // Google security re-verification ("Verify it's you") — the page is on
      // accounts.google.com, so no Meet selector below can ever match. With
      // the break-glass password configured, clear it in place (ONCE — a
      // wrong password must never retry toward a lockout) and resume;
      // otherwise fail fast with the actionable cause instead of burning the
      // deadline on a page that isn't Meet.
      const wall = signInWallReason(page.url());
      if (wall) {
        // A password clears the confirm/password steps; a 2FA key clears an
        // authenticator step. Either alone is worth an attempt: an account
        // re-challenged for only its second factor needs just the key.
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

      // The knock was answered with a no. Checked before blockReason, whose
      // "Return to home screen" is on the denial page too and would file it as
      // a refusal we can't attribute.
      if (joinClicked) {
        const answer = meetAdmissionRefusal(await pageText(page));
        if (answer === "denied") throw new Error(MEET_DENIED_CAUSE);
        if (answer === "request_timeout") throw new Error(MEET_REQUEST_TIMEOUT_CAUSE);
      }

      // Terminal for this attempt — a bad link, or a refusal we can't attribute.
      const blocked = await blockReason(page);
      if (blocked) throw new Error(meetBlockedMessage(blocked, device.flag(), guestNameSeen));

      // Green room — set name (signed-out only), mute, and click join once.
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
            // A caught fill error must not read as success — verify the value
            // actually landed, or the state machine "forgets" to retry and the
            // join button (which Meet disables until the name is non-empty)
            // never becomes clickable.
            const value = await nameInput.inputValue().catch(() => "");
            nameFilled = value.trim().length > 0;
          }
        }
        await clickIfPresent(page, '[aria-label*="Turn off microphone"]', 300);
        // Camera gate, per-page ground truth: only click "Turn on camera" when
        // the virtual-camera script is verifiably LIVE in this page. An
        // unpatched page's camera toggle drives the REAL getUserMedia — and a
        // box with a physical webcam must never broadcast it, so on any doubt
        // the camera is driven (and verified) OFF instead. Meet remembers the
        // toggle per profile, hence the explicit click each way.
        let cameraSafe = true;
        if (config.cameraEnabled && (await pageHasVirtualCamera(page))) {
          await clickIfPresent(page, '[aria-label*="Turn on camera"]', 300);
        } else {
          await clickIfPresent(page, '[aria-label*="Turn off camera"]', 300);
          // Verify: a camera that is actually off exposes a "Turn on camera"
          // toggle. If we can't see it, the off-click may have missed — try
          // once more. (Camera-less boxes render neither button; both clicks
          // no-op and the join proceeds as always.)
          if (!(await isVisible(page, '[aria-label*="Turn on camera"]', 300))) {
            await clickIfPresent(page, '[aria-label*="Turn off camera"]', 300);
          }
          // Fail CLOSED: with no virtual camera in the page, a camera that is
          // still verifiably ON (its off-toggle showing) must block the join
          // click — this tick. The loop retries every second; if it never
          // clears we time out rather than broadcast a real webcam.
          cameraSafe = !(await isVisible(page, '[aria-label*="Turn off camera"]', 200));
        }

        const joinBtn = page.locator(JOIN_SELECTOR).first();
        const joinReady =
          cameraSafe &&
          (await joinBtn.isVisible().catch(() => false)) &&
          (await joinBtn.isEnabled().catch(() => false));
        if (joinReady) {
          // A ready join button with no name field ever drawn is a signed-in
          // green room: a guest's button stays disabled until a name is typed.
          if (!sessionVerdictRecorded && !guestNameSeen) {
            sessionVerdictRecorded = true;
            recordMeetSessionVerdict(true);
          }
          // Only mark clicked on a click that actually landed — a disabled or
          // detached button throws inside Playwright's actionability wait, and
          // swallowing that unconditionally (as before) let the loop believe it
          // had knocked when the green room was still showing untouched.
          try {
            await joinBtn.click({ timeout: 3000 });
            joinClicked = true; // now we wait (possibly in the waiting room) for admit
          } catch {
            // Button became disabled/detached mid-attempt — retry next tick.
          }
        }
      } else if (!waitingSignaled) {
        // Clicked join but not yet admitted on this tick → we're waiting for the
        // host. Tell the app once so it can prompt the user to admit the bot.
        // Awaited so it can never land after the later in_call/recording status.
        waitingSignaled = true;
        await onProgress?.("waiting_admission");
      }

      // Not page.waitForTimeout: an abort has to land in milliseconds, and the
      // page it would reach into is the very thing being torn down.
      await sleep(1000, signal);
    }

    // Neither branch is a sign-in problem: the bot never got far enough to be
    // judged on its identity, so pointing at Connect here would be a guess.
    throw new Error(
      joinClicked
        ? "Timed out in the Meet waiting room: the host never admitted the bot."
        : "Timed out before a Meet join control appeared: the green room never " +
          "rendered. See the join screenshot in the debug directory."
    );
  },

  async participantCount(page: Page): Promise<number | null> {
    // Page-realm read (readMeetParticipantCount below). Return null when it
    // can't be read — a missing/renamed pill must NOT be read as "the bot is
    // alone", which silently ended fully-attended meetings.
    const n = await page
      .evaluate<number | null>(meetParticipantCountEvaluationSource())
      .catch(() => null);
    return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : null;
  },

  async enableCaptions(page: Page): Promise<void> {
    // Turn on Meet's live captions — they label each line with the speaker's
    // REAL name (Google's own diarization), which `activeSpeaker` reads off the
    // caption badge. Best-effort — never throws; on failure activeSpeaker falls
    // back to the speaking-tile highlight, and the tracker's stuck-diagnostic
    // re-calls this to recover if captions were never enabled.
    //
    // Every step is a toggle (the button, the menu item, the `c` shortcut), and
    // Meet mounts the caption strip a beat after the click. So each step waits
    // for the strip before the next one runs: checking at once and moving on
    // pressed a second toggle into captions that were just coming up, and left
    // them off for the whole call.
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
      // Wake the auto-hiding kiosk toolbar so the captions control is clickable.
      await wakeToolbar(page);

      // 1) The toolbar button. Meet's captions toggle carries aria-pressed, and
      //    its label has changed more than once ("Turn on captions", "Captions",
      //    the translate icon since late 2026), so match both.
      const onBtn = page
        .getByRole("button", { name: MEET_CAPTIONS_ON_NAME })
        .or(page.locator('button[aria-label*="caption" i][aria-pressed="false"]'))
        .first();
      if (await onBtn.isVisible({ timeout: 800 }).catch(() => false)) {
        await onBtn.click({ timeout: 3000 }).catch(() => {});
        if (await waitOn()) return void dbg("captions on (toolbar button)");
      }

      // 2) More options, where Meet moves the button when the toolbar is narrow
      //    (the chat panel the bot opens takes a third of the window).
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

      // 3) Keyboard `c`, once per settle window per page: a second press while
      //    the first is still mounting the strip turns captions back off. Focus
      //    the body first (a shortcut sent while the chat box holds focus types
      //    a "c" into it instead).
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
      /* best-effort — activeSpeaker still has its tile fallback */
    }
  },

  async setReceiveVideo(page: Page, mode: ReceiveVideoMode): Promise<ReceiveVideoResult> {
    return setMeetReceiveVideo(page, mode);
  },

  async activeSpeaker(page: Page): Promise<string | null> {
    // Read who is speaking off the live-caption strip (see meetSpeaker.ts). The
    // reader is passed to page.evaluate as a self-contained function and returns
    // both the speaker and count-only diagnostics; here we only need the name.
    // Sampled ~1×/sec by the tracker, so a single miss is harmless (→ "Speaker").
    const read = await readMeetSpeakerObservation(page);
    return read?.speaker ?? null;
  },

  async activeSpeakerObservation(page: Page): Promise<SpeakerRead | null> {
    return readMeetSpeakerObservation(page);
  },

  async speakerDiagnostics(page: Page): Promise<SpeakerRead | null> {
    // Same read as activeSpeaker, but returns the full struct so the worker can
    // log WHY attribution is stuck (region found? badges? tiles? roster names?)
    // instead of a mute "Speaker" — turns the next Meet-DOM churn into a targeted
    // fix rather than another round of blind selector guessing.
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
    // A closed page is the unambiguous case — crashed or navigated away.
    if (page.isClosed()) return true;
    return page
      .evaluate((phrases) => {
        const text = document.body?.innerText || "";
        return phrases.some((p) => text.includes(p));
      }, END_SCREEN_PHRASES)
      .catch(() => false);
  },

  async readChat(page: Page): Promise<ChatMessage[]> {
    // "disabled" chat is still readable — Meet renders the message log even
    // when send is off, so we keep polling it for incoming Arctic commands.
    const opened = await openChatPanel(page);
    if (opened === "unavailable") {
      dbg("readChat: openChatPanel=unavailable, returning []");
      return [];
    }
    const text = await panelText(page);
    if (text === null) {
      dbg("readChat: panelText=null (couldn't find [role=log] etc.)");
      // First time we hit this state per meeting, save a screenshot so we can
      // see what the bot is actually looking at (rate-limited via panelSnapDone
      // so a stuck panel doesn't spam the disk).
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

    // Attribution walks the FULL snapshot (not the delta): a repeated author
    // header is deduped out of the delta, so only the snapshot still carries
    // which burst each new line belongs to. Keyed by the delta's own line ids.
    const attribution = attributeMeetChatLines(meetChatLines(text), state.roster);
    const at = new Date().toISOString();
    const out: ChatMessage[] = [];
    let filteredBot = 0;
    let filteredChrome = 0;
    for (const line of delta.lines) {
      // Skip lines the bot itself posted. Without this, the greeting's own
      // help text would trigger the parser and the bot would respond to its
      // own messages (self-loop). See ChatState.sentByBot for the rationale.
      if (state.sentByBot.has(line.text)) {
        filteredBot++;
        continue;
      }
      const att = attribution.get(line.id);
      if (!att) {
        // Panel chrome — an author header or time label, not a message.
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
      // Meet mounted the panel but sending is blocked (workspace policy or a
      // host chat restriction). Trying to type/send anyway either no-ops or
      // gets rejected with a Meet-side toast the participants can't act on;
      // don't do that. Log so it's visible in the container without dumping
      // a whole button roster on every future greeting.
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

    // Record each line BEFORE typing so a fast readChat poll during send
    // can't race the state update and process the bot's own message.
    const state = chatStateFor(page);
    const lines = text.split("\n");
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed) state.sentByBot.add(trimmed);
    }

    // Shift+Enter for an embedded newline (plain Enter submits early); a final
    // plain Enter sends the whole message. Then a fallback click on the send
    // button — some Meet builds route Enter to insertion, not send.
    for (let i = 0; i < lines.length; i++) {
      await page.keyboard.type(lines[i], { delay: 10 }).catch(() => {});
      if (i < lines.length - 1) {
        await page.keyboard.down("Shift").catch(() => {});
        await page.keyboard.press("Enter").catch(() => {});
        await page.keyboard.up("Shift").catch(() => {});
      }
    }
    await page.keyboard.press("Enter").catch(() => {});
    // Fallback: click a "Send message" button if Enter doesn't send in this Meet build.
    const sendBtn = page.getByRole("button", { name: /send.*message/i }).first();
    if (await sendBtn.isVisible({ timeout: 300 }).catch(() => false)) {
      await sendBtn.click({ timeout: 500 }).catch(() => {});
    }
    return true;
  },
};

// ---- Participant roster -------------------------------------------------------
//
// Same story as the chat panel: Meet has no roster API, so we drive the People
// panel a human would. Every selector below is a maintenance
// hot-spot; the readNamesFromDom evaluate is deliberately broad —
// keying off `[data-participant-id]` (stable across every Meet build we've
// tested) with a per-tile name-span fallback ladder.
//
// Never throws. On any failure (panel didn't mount, DOM mutation raced the
// evaluate, page went away) we return [] so the worker loop keeps going.

const PEOPLE_BUTTON_SELECTOR =
  '[aria-label*="People" i], [aria-label*="Show everyone" i], [aria-label*="participants" i]';

/** How long to wait for the People panel to mount after clicking the toggle. */
const PARTICIPANT_PANEL_MOUNT_MS = 3000;

/** Meet-side aria markers on the roster container; used as a "panel is up" signal. */
const PANEL_READY_SELECTOR =
  '[role="dialog"][aria-label*="People" i], ' +
  '[role="dialog"][aria-label*="participants" i], ' +
  'div[data-participant-count]';

/**
 * Read the participant panel (roster) and return every visible attendee name.
 * Best-effort: opens the panel if closed, reads names, closes it back. Runs
 * during the call; may be called many times. Never throws.
 *
 * Cascade — each step falls through to the next on failure:
 *   1) Click the "People" / "Show everyone" toolbar button.
 *   2) Wait up to 3s for a roster container to mount.
 *   3) Read names from tile-like children keyed on `[data-participant-id]`.
 *   4) If (2) timed out, fall back to the SAME per-tile query against the
 *      main video grid — those tiles carry `data-participant-id` too, so we
 *      get whoever is currently on-screen even without the panel.
 *   5) Deduplicate / trim / drop empty / drop the bot's own name.
 *   6) Close the panel (click the toggle back or press Escape) so the video
 *      grid isn't obscured. Panel-close failures are swallowed.
 *
 * Log line reports COUNT only. Names are never logged.
 */
export async function enumerateMeetParticipants(page: Page): Promise<string[]> {
  try {
    if (page.isClosed()) return [];

    // 1) Wake the toolbar (auto-hides after ~3s of no input) and click People.
    //    A shortcut alternative exists (Ctrl+Alt+P) but is inconsistent across
    //    Meet builds; the button click is what we've seen work reliably.
    await wakeToolbar(page);
    const peopleBtn = page.locator(PEOPLE_BUTTON_SELECTOR).first();
    const opened = await peopleBtn
      .isVisible({ timeout: 500 })
      .catch(() => false);
    if (opened) {
      await peopleBtn.click({ timeout: 1000 }).catch(() => {});
    }

    // 2) Wait for either the roster dialog OR the [data-participant-count]
    //    signal to appear. When it doesn't, we still try the tile fallback.
    const panelReady = await page
      .locator(PANEL_READY_SELECTOR)
      .first()
      .waitFor({ state: "visible", timeout: PARTICIPANT_PANEL_MOUNT_MS })
      .then(() => true)
      .catch(() => false);

    // 3 + 4) Read names. The same query serves both paths — Meet uses
    //        `[data-participant-id]` on roster tiles AND on the main video
    //        grid tiles, so if the panel didn't come up we still collect
    //        whoever's on screen right now.
    const raw = await readParticipantNamesFromDom(page, SPEAKER_SELECTORS.badgeSel);

    // 6) Close the panel if we opened it. Best-effort — a click that fails
    //    or leaves the panel open must not throw out of the caller. Escape
    //    is our first choice (idempotent, works on any dialog), a re-click
    //    of the People toggle is the fallback.
    try {
      if (panelReady) {
        await page.keyboard.press("Escape").catch(() => {});
      }
    } catch {
      /* panel-close is decorative — the caller doesn't need it to succeed */
    }

    // 5) Dedup + trim + drop empty + drop the bot's own name.
    // Every label this bot can appear under. On the signed-in path — the one
    // production uses — Meet shows the GOOGLE ACCOUNT's name, not BOT_NAME,
    // which is never typed because the green room has no name field. Comparing
    // against BOT_NAME alone leaves the bot in its own roster.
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
      // Drop the bot itself. Meet can decorate the name with "(You)"; compare
      // the same undecorated form used by the worker's cross-platform belt.
      const comparable = lower
        .replace(/\([^)]*\)/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      if (selfNames.includes(comparable)) continue;
      seen.add(lower);
      out.push(trimmed);
    }

    // "seen", not "present": the union above includes caption badges, which
    // outlive their speaker — a departed participant stays in this count until
    // the call UI unmounts. Presence questions belong to participantCount.
    // (The old "participants: N found" wording sent a live incident diagnosis
    // down the wrong path for a day.)
    dbg(`roster: ${out.length} name(s) seen (tiles + caption badges, cumulative)`);
    return out;
  } catch {
    // Ambient failure (page torn down, evaluate rejected) — return [] so the
    // caller's interval keeps ticking. No stack in the log; scraper failures
    // are expected on a page in the middle of navigation.
    return [];
  }
}

/**
 * Page-realm half of the roster scrape. Exported so the serialization regression
 * test can execute the exact production function under tsx. Isolated so both the
 * panel and main-grid fallback share the same query; the named-span cascade tries
 * Meet's newest markup first and then older variants.
 */
export function readMeetParticipantNames(badge: string): string[] {
  const out: string[] = [];
  const push = (s: string | null | undefined): void => {
    const t = (s || "").trim();
    if (t) out.push(t);
  };
  const tiles = Array.from(document.querySelectorAll("[data-participant-id]"));
  for (const tile of tiles) {
    // Cascade of name selectors — Meet ships a new class name every few
    // months, but at least one of these matches on any given build.
    const nameEl =
      tile.querySelector("[data-self-name]") ||
      tile.querySelector("[data-name]") ||
      tile.querySelector('[class*="name" i]');
    if (nameEl?.textContent?.trim()) {
      push(nameEl.textContent);
      continue;
    }
    // All name spans churned — Meet keeps the name in a tile tooltip too.
    const tip = tile.querySelector("[data-tooltip]");
    if (tip) push(tip.getAttribute("data-tooltip"));
  }
  // Anyone Meet has CAPTIONED is unambiguously present, and the caption badge
  // carries their real name — union those in so a speaker still lands in the
  // roster even when tile scraping came up empty (the failure that left the
  // "In this meeting" panel blank). Dedup/trim happens in the caller.
  for (const b of Array.from(document.querySelectorAll(badge))) push(b.textContent);
  return out;
}

/**
 * Page-realm half of `participantCount` — how many people Meet itself says are
 * in the call right now. Presence-only: the roster scrape above answers "who
 * has been here" (it unions caption badges, which OUTLIVE their speaker); this
 * must never count DOM residue, because leave-when-alone keys off it.
 *
 * Sources, most- to least-trusted:
 *   1) Meet's own numeric `data-participant-count` attribute (the same marker
 *      PANEL_READY_SELECTOR trusts as the roster container).
 *   2) Any aria-label mentioning participants/people that carries a digit.
 *      Case-INSENSITIVE, and scans past digit-less matches: the old read took
 *      the FIRST case-sensitive match, so a "Participants (2)"-style label (or
 *      a digit-less "People" toggle in front of the pill) read as UNKNOWN
 *      forever, the alone timer never armed, and a bot left alone on a live
 *      call sat for 12 minutes until Google's lone-participant ejection
 *      (m_91225785f3a1, 2026-08-14).
 *
 * Returns null — UNKNOWN, never "alone" — when neither source yields a count.
 */
export function readMeetParticipantCount(_: null): number | null {
  // Every ambiguity resolves toward the LARGEST candidate: a false HIGH read
  // just keeps the bot in the call (the end-screen net still applies), while a
  // false LOW read <=1 arms the leave timer and ends a live meeting — e.g. a
  // "1 of 5 people" label must never read as 1.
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
  // 3) The toolbar's People button as Meet draws it: a
  //    role=button named by aria-labelledby (a span reading "People"), with
  //    the count as a bare digit beside that span. No aria-label carries it,
  //    so sources 1 and 2 read UNKNOWN and the bot never left an empty call
  //    (m_eca97246ed09, 2026-11-23).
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

/** Exact self-contained expression used by the production page.evaluate call. */
export function meetParticipantCountEvaluationSource(): string {
  return serializedPageCall(readMeetParticipantCount, null);
}

/** Exact self-contained expression used by the production page.evaluate call. */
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

// ---- Receive resolution (#1463) -----------------------------------------------
//
// Meet streams every visible tile to the bot and Chromium decodes all of them
// for a page nobody watches. Settings > Video > "Receive resolution (maximum)"
// > "Audio only" stops that at the source. There is no API for it, so this is
// the click-through a human does; the names it looks for, and how it reads
// what it finds, live in meetReceiveVideo.ts, unit-tested, because none of it
// has been exercised against a live call yet.

/** The click-through gets this long before it gives up; closing comes after. */
const RECEIVE_VIDEO_BUDGET_MS = 8_000;
/** Per-step ceilings. A step never waits past what is left of the budget. */
const RV_FIND_MS = 1_500;
const RV_DIALOG_MS = 2_500;
const RV_CLICK_MS = 1_500;
const RV_READ_MS = 500;
const RV_VERIFY_READS = 4;
const RV_VERIFY_POLL_MS = 250;
const RV_CLOSE_WAIT_MS = 500;

/**
 * Set Meet's receive resolution to Audio only, or back to Auto. Never throws:
 * any exception reads as "error". Worst case is the budget plus one read and
 * the close (roughly 14 s); a call where every control is where Google
 * documents it takes well under two. `now` is for tests.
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
  // Not isVisible: its timeout is ignored, and every control here mounts a
  // beat after the click that reveals it. A spent budget is "not found".
  const appears = (loc: Locator, want: number): Promise<boolean> => {
    const ms = left(want);
    if (ms <= 0) return Promise.resolve(false);
    return loc.waitFor({ state: "visible", timeout: ms }).then(() => true, () => false);
  };
  // A click with no budget left is not attempted (false); one that is
  // attempted and fails throws, which the caller reports as "error".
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

  // Role name first, label second: a Material select names itself through
  // aria-labelledby on some builds and only through a <label> on others.
  const control = dialog
    .getByRole("combobox", { name: names.receiveControl })
    .or(dialog.getByRole("button", { name: names.receiveControl }))
    .or(dialog.getByLabel(names.receiveControl))
    .first();
  if (!(await appears(control, RV_FIND_MS))) return "no-control";
  const before = classifyResolutionLabel(await receiveControlText(control));
  if (before?.kind === mode) return "already";

  if (!(await click(control))) return "no-option";
  // Page-wide, not in the dialog: a Material listbox can mount outside it.
  // Hidden listboxes (the send control's, the camera's) are not matched.
  const options = page.getByRole("option");
  if (!(await appears(options.first(), RV_FIND_MS))) return "no-option";
  const labels = await options.allInnerTexts();
  const pick = pickReceiveOption(labels, mode);
  if (pick < 0) return "no-option";
  const chosen = classifyResolutionLabel(labels[pick]);
  // Restoring on a build with no Auto picks the most video on offer, which
  // may be what is already set.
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

/** The Settings dialog: by name, else by content for a build that leaves it unnamed. */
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

/** What the control shows: its text and, for a build that keeps it there, its aria-label. */
async function receiveControlText(control: Locator): Promise<string> {
  const text = await control.innerText({ timeout: RV_READ_MS }).catch(() => "");
  const aria = await control
    .getAttribute("aria-label", { timeout: RV_READ_MS })
    .catch(() => null);
  return `${text}\n${aria ?? ""}`;
}

/**
 * Leave nothing of the click-through on screen. Escape unwinds one layer per
 * press (an open dropdown, then the dialog, or the More menu when Settings
 * never opened), so after the first press it repeats only while a Settings
 * dialog is still up, then falls back to the dialog's own Close button. With
 * nothing opened it presses nothing, since Escape in a call can also close a
 * side panel; it still looks, so a dialog an earlier attempt left behind is
 * closed too. Meet lazy-loads the dialog, so once Settings was clicked it can
 * mount after the walk stopped waiting for it (a loaded box, or a budget spent
 * on the click); a dialog that is not there yet reads as already hidden, so
 * this first gives it the walk's own wait to show up. Never throws.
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

// ---- In-call chat (read/send) -------------------------------------------------
//
// Meet has no chat API either, so this drives the same panel a human uses.
// Selectors here are best-effort and, like the join flow above, a maintenance
// hot-spot. The locators below are role-based (which
// handles every aria-label mechanism Meet uses); if they still miss,
// dumpToolbarButtons prints the exact accessible names present on the page so
// the next iteration is a targeted fix, not another round of guessing.

export interface MeetChatCursor {
  lastText: string;
  /** Highest occurrence count observed for each exact line in a full snapshot. */
  seenCounts: Map<string, number>;
}

interface ChatState extends MeetChatCursor {
  /**
   * Every line the bot itself has posted (each split by newline and trimmed),
   * so readChat can skip its own messages. Without this filter, the bot reads
   * its greeting back and — because an old greeting began with a command
   * trigger — responds to its own message
   * commands. The greeting text was rewritten to drop the @-prefix (belt),
   * this set is the suspenders that catches ANY future self-echo.
   */
  sentByBot: Set<string>;
  /**
   * Every participant name the roster scrape has ever reported for this call
   * (accumulated, not replaced — someone who left still authored their lines).
   * Fed via `noteRoster`; lets readChat tell an author-header line ("Alice")
   * apart from a message. Empty until the first scrape lands (~5s in), during
   * which messages fall back to the generic "participant" sender.
   */
  roster: Set<string>;
  /**
   * One-shot flag: has readChat already saved its "no panel" debug screenshot
   * for this meeting? Rate-limits the diagnostic so a persistently-stuck panel
   * doesn't fill the disk with identical screenshots on every 2s poll.
   */
  panelSnapDone: boolean;
  /**
   * One-shot flag: has openChatPanel already dumped its full button roster for
   * this meeting? The roster is a multi-line diagnostic; without this gate a
   * panel that stays unreachable (most often the post-call screen, where there
   * IS no chat) prints the whole roster on every 2s poll — hundreds of identical
   * dumps per meeting. One dump captures the same information.
   */
  rosterDumped: boolean;
}
// Keyed by page, not module-level — the module is a shared singleton across
// concurrent meetings, so per-meeting read state must live off the page itself
// (a WeakMap also means it's dropped automatically once the page closes).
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

export interface MeetChatDelta {
  /** New message occurrences, with a stable distinct id for repeated text. */
  lines: Array<{ id: string; text: string }>;
  /** Number of lines in a changed full-panel snapshot. */
  candidateCount: number;
  /** Occurrences suppressed because this or an earlier snapshot exposed them. */
  filteredSeen: number;
  grewBy: number;
}

const meetChatLines = (text: string): string[] =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

/**
 * Read the new lines from Meet's accumulated panel text.
 *
 * Meet does not expose stable message ids through this generic fallback, so an
 * exact-text Set is unsafe in both directions: it permanently bans a repeated
 * command, while dropping de-duplication can replay an old `leave` after a
 * rerender. Numbering each exact line within the full accumulated snapshot
 * gives the harmless `beat` verb stable identities (#1, #2, …) across append,
 * reorder, and reset without guessing from wall-clock time. Every other exact
 * line stays once-only: a transient duplicate in Meet's DOM must never replay
 * an old `leave` or recording command.
 */
export function takeNewMeetChatLines(cursor: MeetChatCursor, text: string): MeetChatDelta {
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

/** The standalone time label Meet renders above each message burst ("14:02", "2:05 PM"). */
const MEET_TIME_LABEL = /^\d{1,2}:\d{2}(\s?[ap]\.?m\.?)?$/i;

/**
 * Panel chrome that can leak into the flat innerText read on some Meet builds.
 * Deliberately a single well-known phrase, not a growing denylist: unmatched
 * chrome is persisted as an unattributed message (a cosmetic bug someone can
 * report), while an over-eager filter silently eats real chat (a data loss
 * nobody can see).
 */
const MEET_PANEL_NOISE = /^messages can only be seen/i;

/** Who a Meet chat line belongs to, when its burst had a recognisable header. */
export interface MeetChatAttribution {
  /** The burst author's display name; absent when the burst header was "You"
   * (the bot's own view of itself), unrecognised, or not yet rendered. */
  sender?: string;
}

/**
 * Classify one FULL panel snapshot: which line occurrences are chat messages
 * (and from whom), and which are panel chrome (author headers, time labels).
 *
 * Meet's chat log renders each burst as its own lines — author name, sometimes
 * a time label, then the messages — and the flat innerText read flattens all
 * of that into one line stream. Attribution therefore has to walk the whole
 * snapshot (an author line repeated for a later burst is deduped out of
 * `takeNewMeetChatLines`' delta, so the delta alone cannot carry sender
 * context). Keys are the same `[line, occurrence]` ids the delta emits, so
 * readChat can join the two.
 *
 * Trust boundary: a line that parses as a command is ALWAYS a message —
 * a participant named like a command cannot make the bot drop one. The
 * reverse misfire (a participant whose typed message exactly equals another
 * attendee's roster name reads as a header) is accepted: it costs one chat
 * line and misattributes the burst, never a command.
 */
export function attributeMeetChatLines(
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
        // The bot's own burst header. Its message lines are dropped by the
        // sentByBot filter; clearing the sender (rather than skipping the
        // burst) means anything that SURVIVES that filter — a participant
        // whose header we failed to recognise — still gets persisted, just
        // unattributed.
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

/**
 * Locator for Meet's chat message input, in any of the shapes Meet has shipped.
 * Uses Playwright's role query (handles aria-label, aria-labelledby, and label
 * elements alike) plus placeholder-based fallbacks for older builds. Broad on
 * purpose: false-matching a non-chat textbox is harmless because sendChat aborts
 * cleanly if what it typed didn't land — missing the real one because Meet
 * renamed the aria-label is what actually breaks the feature.
 */
function chatInputLocator(page: Page) {
  return page
    .getByRole("textbox", { name: /send.*message|message everyone|to everyone/i })
    .or(page.locator('textarea[placeholder*="Send a message" i]'))
    .or(page.locator('div[contenteditable="true"][aria-label*="message" i]'))
    .first();
}

/** Locator for the button that toggles the chat/in-call-messages panel. */
function chatToggleLocator(page: Page) {
  return page
    .getByRole("button", { name: /^chat( with everyone)?$|show chat|in.call messages|open chat/i })
    .first();
}

/** How long to wait after clicking a toggle for the message input to mount. */
const CHAT_PANEL_MOUNT_MS = 3000;

/**
 * Idempotent: opens Meet's chat panel only if it isn't already showing.
 * Returns "opened" (input reachable + not disabled), "disabled" (Meet ships
 * a chat panel whose input reads "Chat isn't available" — usually a workspace
 * policy or a host restriction we can't work around), or "unavailable" (no
 * chat surface reachable at all — locked-down meeting or Meet UI churn).
 *
 * Handles the cases live-testing surfaced:
 *  - panel already open (skip the toggle so we don't close it)
 *  - toolbar auto-hidden after 3s of no mouse input (wake it first)
 *  - toggle click races Meet's async panel mount (poll input for 3s)
 *  - the panel opens but sending is blocked ("Chat isn't available")
 *  - a broad-sweep fallback re-clicks the same toggle → closes the panel
 *    (guarded by a same-locator memo so we don't click twice)
 */
type OpenChatResult = "opened" | "disabled" | "unavailable";

async function openChatPanel(page: Page): Promise<OpenChatResult> {
  const inputReady = async (timeoutMs: number) =>
    chatInputLocator(page)
      .waitFor({ state: "visible", timeout: timeoutMs })
      .then(() => true)
      .catch(() => false);

  // Case 3: chat panel is already open (rejoin, or someone opened it before
  // the bot arrived). Don't re-toggle — that would close what's already open.
  if (await inputReady(200)) {
    return (await chatIsDisabled(page)) ? "disabled" : "opened";
  }

  // 1) Wake the toolbar. .mouse.move alone is enough — Meet uses pointermove
  // to reset its idle-hide timer.
  await wakeToolbar(page);

  // 2) Meet's built-in shortcut. Focus the body first — a shortcut sent while
  // an off-screen element holds focus is silently discarded.
  await page.locator("body").click({ timeout: 500, position: { x: 5, y: 5 } }).catch(() => {});
  await page.keyboard.press("Control+Alt+KeyC").catch(() => {});
  if (await inputReady(CHAT_PANEL_MOUNT_MS)) {
    console.log("[meet] openChatPanel: opened via Ctrl+Alt+C");
    return (await chatIsDisabled(page)) ? "disabled" : "opened";
  }

  // 3) Sidebar chat toggle by role/name. Wake the toolbar again — a shortcut
  // that stole focus can restart the idle-hide timer.
  await wakeToolbar(page);
  const toggle = chatToggleLocator(page);
  const toggleClicked = await tryClick(toggle, "named toggle");
  if (toggleClicked && (await inputReady(CHAT_PANEL_MOUNT_MS))) {
    console.log("[meet] openChatPanel: opened via named toggle");
    return (await chatIsDisabled(page)) ? "disabled" : "opened";
  }

  // 4) Broad sweep for Meet variants with a differently-named sidebar icon.
  // Case 7 guard: if the named-toggle click just landed above, don't click
  // again — the broad-sweep locator will match the same button we just opened
  // and toggle it back closed. Wait one more mount cycle instead.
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

  // Dump the roster once per meeting, not on every failed poll. The common
  // reason the panel stays unreachable is the post-call end screen (no chat at
  // all), which readChat hits every 2s — without this gate that's hundreds of
  // identical multi-line dumps. autoLeaveWatcher's callEnded check tears the bot
  // down shortly after, but the gate keeps the log clean regardless of cause.
  const state = chatStateFor(page);
  if (!state.rosterDumped) {
    state.rosterDumped = true;
    await dumpToolbarButtons(page);
  }
  return "unavailable";
}

/**
 * True when Meet has mounted a chat panel but rendered it as read-only —
 * either the send button carries the "Chat isn't available" label (this is
 * Meet's exact wording for a host-disabled chat or a workspace restriction),
 * or the input itself is disabled. Sending into either state gets silently
 * dropped, so the greeting shouldn't try — callers surface the state so an
 * operator can see it in logs instead of chasing a phantom selector bug.
 */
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

/**
 * Click helper that reports whether the click actually landed. Playwright's
 * `.click()` can throw when the element becomes detached mid-attempt, and it
 * can also succeed on a hit-testing miss (e.g. an overlay in front of the
 * button eats the pointer event). We treat "visible + click didn't throw" as
 * "clicked" — good enough for the openChatPanel fallback chain, since
 * inputReady is the ultimate signal of success anyway.
 */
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

/**
 * Re-wake the auto-hiding toolbar. Called between fallbacks because a
 * Ctrl+Alt+C attempt or a click on a hidden element can reset the idle timer
 * to "just moved, hide again in 3s", leaving the next fallback with a hidden
 * toolbar.
 */
/** How long a caption toggle gets to mount the strip before the next step runs. */
export const CAPTIONS_SETTLE_MS = 4000;
/** The `c` shortcut is a toggle: never press it twice inside this window. */
export const CAPTIONS_KEY_GAP_MS = 15_000;
/** The accessible name of the control that turns captions ON (never one that turns them off). */
export const MEET_CAPTIONS_ON_NAME = /^\s*(turn on|show|start) captions|^\s*captions\s*$/i;
const captionKeyAt = new WeakMap<Page, number>();

/**
 * Captions are on when Meet offers to turn them off, the captions toggle reads
 * pressed, or the caption strip is mounted (the reader's own region selectors).
 */
export async function meetCaptionsOn(page: Page): Promise<boolean> {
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

/**
 * Dump every visible button's accessible name so we can see what Meet actually
 * exposes today, and save a debug screenshot of the current state. This turns
 * "next iteration is a fresh round of selector guessing" into "next iteration
 * knows the exact aria-label to target". Best-effort; a failure here must not
 * cascade into the caller.
 */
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
    // Screenshot lands in /app/debug per config.debugDir (see real.ts). Naming
    // with -openchat so it doesn't collide with the join-failure shot.
    await page
      .screenshot({ path: "/app/debug/openchat-failure.png", fullPage: true })
      .catch(() => {});
  } catch {
    /* diagnostic only — never let this shadow the real failure */
  }
}

async function panelText(page: Page): Promise<string | null> {
  // ARIA log region is the message list in every Meet chat variant. Fall back
  // to a live-region if the log role isn't present in a given build. Broaden
  // one more time to any live region — some Meet builds don't tag the log
  // element with role, only aria-live.
  const panel = page
    .locator('[role="log"]')
    .or(page.locator('[aria-live="polite"][role="region"]'))
    .or(page.locator('[aria-live="polite"]'))
    .first();
  return panel.innerText({ timeout: 500 }).catch(() => null);
}

/**
 * One-shot debug logger for the chat read path. Named `dbg` (not `console.log`)
 * so a future silence-the-noise sweep can locate every call in one grep.
 */
function dbg(msg: string): void {
  console.log(`[meet] ${msg}`);
}

/**
 * Clear the interstitials that sit between the URL and the green room and, left
 * unhandled, stall the join until the 6-min timeout. All best-effort: a missing
 * element is a no-op, so this is safe to call every tick.
 *
 *  - consent / cookie banners ("Got it", "Accept all", "I agree", "Dismiss")
 *  - device / permission prompts ("Continue without microphone", "Join anyway")
 *  - the account chooser — pick the (single) signed-in profile so an
 *    authenticated join doesn't hang on "Choose an account".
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
  // Account chooser: only fires when that screen is actually up (heading present),
  // so it never misfires on the green room. Pick the first listed account — the
  // bot's persistent profile carries exactly one signed-in identity.
  const chooser = page.locator('text=/Choose an account/i').first();
  if (await chooser.isVisible({ timeout: 150 }).catch(() => false)) {
    await clickIfPresent(page, '[data-identifier], [data-email], li[role="link"], div[role="link"]', 150);
  }
}

/** The page's visible text, or "" when it can't be read. */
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
