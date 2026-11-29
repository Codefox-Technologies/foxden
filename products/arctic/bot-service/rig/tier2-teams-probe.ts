/**
 * Privacy-safe Microsoft Teams topology probe.
 *
 * Real run:
 *   npm run rig:teams-probe
 *
 * The interactive prompt reads the URL without echo. `RIG_TEAMS_MEETING_URL`
 * is available for controlled automation; the URL is never accepted in argv
 * or logged.
 * A host admits the disclosed "Arctic Notetaker" guest, then two people take
 * solo turns and overlap for roughly five seconds during the 30-second RMS
 * window. The probe exits shortly after that window has completed.
 *
 * Offline verification:
 *   npm run rig:teams-probe -- --dry-run
 *
 * The dry-run intercepts a synthetic teams.live.com document in headless
 * Chromium. It uses no network or Xvfb and refuses to pass if a privacy canary
 * appears in any emitted value or numeric JSONL artifact.
 */
import { constants as fsConstants } from "node:fs";
import {
  appendFile,
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  chromium,
  type BrowserContext,
  type Page,
} from "playwright";
import { startXvfb, waitForDisplay } from "../src/display.js";
import {
  hasOnlyNumericBooleanValues,
  installTeamsTopologyProbe,
  type TeamsTopologyProbeHandle,
  type TeamsTopologyProbeSnapshot,
} from "../src/worker/join/teamsTopologyProbe.js";
import { normalizeTeamsJoinUrl } from "../src/worker/join/teamsUrl.js";

const DRY_RUN = process.argv.length === 3 && process.argv[2] === "--dry-run";
const MAX_TRACE_BYTES = 16 * 1024 * 1024;
const MAX_RUN_MS = 10 * 60_000;
const DISPLAY = ":101";
const SCREEN = "1280x800x24";
const PRIVACY_CANARY =
  "PRIVATE_NAME_caption_secret_meeting_path_ice_candidate_203.0.113.7";
const PREJOIN_CAMERA_TOGGLE = '[data-tid="toggle-video"]';
const PREJOIN_MICROPHONE_TOGGLE = '[data-tid="toggle-mute"]';
const PREJOIN_NAME_INPUT =
  'input[data-tid="prejoin-display-name-input"], input[placeholder="Type your name"], input[placeholder="Your name"]';
const PREJOIN_JOIN_BUTTON =
  '[data-tid="prejoin-join-button"], button:has-text("Join now"), button:has-text("Ask to join")';
const PREJOIN_JOIN_BUTTON_CSS = '[data-tid="prejoin-join-button"]';
const PREJOIN_JOIN_LABELS = ["join now", "ask to join"];
const CONTINUE_ON_WEB =
  'button[data-tid="joinOnWeb"], button[data-tid="joinOnWebButton"], ' +
  'button:has-text("Continue on this browser"), ' +
  'button:has-text("Join meeting from this browser"), ' +
  'button:has-text("Join on this browser"), ' +
  'button:has-text("Join on the web instead")';
const CONTINUE_ON_WEB_CSS =
  'button[data-tid="joinOnWeb"], button[data-tid="joinOnWebButton"]';
const CONTINUE_ON_WEB_LABELS = [
  "continue on this browser",
  "join meeting from this browser",
  "join on this browser",
  "join on the web instead",
];
const CONTINUE_WITHOUT_MEDIA =
  'button:has-text("Continue without audio or video"), ' +
  'button[aria-label="Continue without audio or video"], ' +
  'button[aria-label*="Continue without audio"]';
const CAPTIONS_MORE_BUTTON =
  '#callingButtons-showMoreBtn, [data-tid="callingButtons-showMoreBtn"], ' +
  'button[aria-label="More"], button[aria-label*="More actions" i]';
const CAPTIONS_MENU_ITEM =
  '#closed-captions-button, [data-tid="closed-captions-button"], ' +
  '[role="menuitem"][title*="captions" i]';
const IN_CALL_MARKERS =
  '#hangup-button, [data-tid="hangup-main-btn"], [data-tid="calling-toolbar"]';
const DISCLOSED_BOT_NAME = "Arctic Notetaker";

type SwitchState = "on" | "off" | "absent" | "unknown";

interface UiSnapshot {
  version: 1;
  atMs: number;
  teamsHost: number;
  state: number;
  nameInputs: number;
  joinButtonNodes: number;
  joinButtons: number;
  joinEnabledButtons: number;
  webJoinButtons: number;
  inCallMarkers: number;
  rosterButtons: number;
  chatButtons: number;
  captionButtons: number;
  lobbyPhrase: boolean;
  deniedPhrase: boolean;
  signInPhrase: boolean;
  badLinkPhrase: boolean;
  endedPhrase: boolean;
}

interface UiEvaluationInput {
  started: number;
  nameInput: string;
  joinButton: string;
  joinLabels: string[];
  webJoinButton: string;
  webJoinLabels: string[];
  inCall: string;
}

/** Closure-free: serialized into the Teams page realm below. */
function readProbeUi({
  started,
  nameInput,
  joinButton,
  joinLabels,
  webJoinButton,
  webJoinLabels,
  inCall,
}: UiEvaluationInput): UiSnapshot {
  const visibleElements = (selector: string): Element[] =>
    Array.from(document.querySelectorAll(selector)).filter((element) => {
      const style = getComputedStyle(element);
      return (
        style.display !== "none" &&
        style.visibility !== "hidden" &&
        element.getClientRects().length > 0
      );
    });
  const count = (selector: string): number =>
    Math.min(99, visibleElements(selector).length);
  const text = (document.body?.innerText || "").toLowerCase();
  const hasAny = (phrases: string[]): boolean =>
    phrases.some((phrase) => text.includes(phrase));
  const hostname = location.hostname.toLowerCase();
  const teamsHost =
    hostname === "teams.microsoft.com" || hostname.endsWith(".teams.microsoft.com")
      ? 1
      : hostname === "teams.live.com" || hostname.endsWith(".teams.live.com")
        ? 2
        : 0;
  const nameInputs = count(nameInput);
  const joinButtonElements = Array.from(document.querySelectorAll(joinButton));
  const visibleJoinButtons = new Set(visibleElements(joinButton));
  for (const button of visibleElements("button")) {
    const label = (button.textContent || "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
    if (joinLabels.some((candidate) => label.includes(candidate))) {
      visibleJoinButtons.add(button);
    }
  }
  const joinButtons = Math.min(99, visibleJoinButtons.size);
  const joinButtonNodes = Math.min(99, joinButtonElements.length);
  const joinEnabledButtons = Math.min(
    99,
    Array.from(visibleJoinButtons).filter(
      (element) =>
        element.getAttribute("aria-disabled") !== "true" &&
        (!(element instanceof HTMLButtonElement) || !element.disabled),
    ).length,
  );
  const visibleWebJoinButtons = new Set(visibleElements(webJoinButton));
  for (const button of visibleElements("button")) {
    const label = (button.textContent || "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
    if (webJoinLabels.some((candidate) => label.includes(candidate))) {
      visibleWebJoinButtons.add(button);
    }
  }
  const webJoinButtons = Math.min(99, visibleWebJoinButtons.size);
  const inCallMarkers = count(inCall);
  const lobbyPhrase = text.includes("let you in") || hasAny([
    "when the meeting starts, we'll let people know you're waiting",
    "we've let people in the meeting know you're waiting",
    "you're waiting",
    "you are waiting",
    "waiting in the lobby",
  ]);
  const deniedPhrase = hasAny([
    "your request to join was declined",
    "you weren't admitted",
    "you were denied access",
  ]);
  const signInPhrase = hasAny([
    "sign in to join this meeting",
    "only signed-in users can join",
  ]);
  const badLinkPhrase = hasAny([
    "we couldn't find this meeting",
    "this meeting link is invalid",
  ]);
  const endedPhrase = hasAny([
    "this meeting has ended",
    "you've been removed",
    "you were removed",
  ]);
  // Terminal/lobby/prejoin states are hard negatives. Teams can expose a
  // toolbar-looking shell before admission, so an in-call marker alone is
  // never allowed to outrank them.
  const state = endedPhrase
    ? 4
    : deniedPhrase || signInPhrase || badLinkPhrase
      ? 5
      : lobbyPhrase
        ? 2
        : nameInputs > 0 || joinButtons > 0
          ? 1
          : inCallMarkers > 0
            ? 3
            : 0;
  return {
    version: 1,
    atMs: Math.max(0, Date.now() - started),
    teamsHost,
    state,
    nameInputs,
    joinButtonNodes,
    joinButtons,
    joinEnabledButtons,
    webJoinButtons,
    inCallMarkers,
    rosterButtons: count('#roster-button, [data-tid="roster-button"]'),
    chatButtons: count('#chat-button, [data-tid="chat-button"]'),
    captionButtons: count("#closed-captions-button"),
    lobbyPhrase,
    deniedPhrase,
    signInPhrase,
    badLinkPhrase,
    endedPhrase,
  };
}

function probeUiEvaluationSource(input: UiEvaluationInput): string {
  return `(() => {
  var __name = (fn) => fn;
  return (${readProbeUi.toString()})(${JSON.stringify(input)});
})()`;
}

class NumericTrace {
  private bytes = 0;
  private closed = false;
  private readonly partial: string;
  private readonly final: string;

  private constructor(readonly directory: string) {
    this.partial = join(directory, ".partial");
    this.final = join(directory, "trace.jsonl");
  }

  static async create(directory: string): Promise<NumericTrace> {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await chmod(directory, 0o700);
    const trace = new NumericTrace(directory);
    await writeFile(trace.partial, "", {
      encoding: "utf8",
      mode: 0o600,
      flag: fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY,
    });
    return trace;
  }

  async write(value: unknown): Promise<void> {
    if (this.closed) return;
    if (!hasOnlyNumericBooleanValues(value)) {
      throw new Error("non_numeric_trace_value");
    }
    const line = JSON.stringify(value) + "\n";
    const next = this.bytes + Buffer.byteLength(line);
    if (next > MAX_TRACE_BYTES) throw new Error("trace_byte_limit");
    await appendFile(this.partial, line, { encoding: "utf8", mode: 0o600 });
    this.bytes = next;
  }

  async finalize(): Promise<void> {
    if (this.closed) return;
    await this.write({ kind: 9, complete: true, bytes: this.bytes });
    this.closed = true;
    await rename(this.partial, this.final);
    await chmod(this.final, 0o600);
  }
}

function clampRunMs(value: string | undefined): number {
  const seconds = Number(value ?? 600);
  if (!Number.isFinite(seconds) || seconds <= 0) return MAX_RUN_MS;
  return Math.min(MAX_RUN_MS, Math.floor(seconds * 1000));
}

async function runBeforeDeadline<T>(
  deadline: number,
  operation: (remainingMs: number) => Promise<T>,
  onTimeout: () => void,
  disposeLateValue?: (value: T) => void | Promise<void>,
): Promise<T> {
  const remainingMs = deadline - Date.now();
  if (remainingMs <= 0) {
    onTimeout();
    throw new Error("probe_deadline_exceeded");
  }
  return new Promise<T>((resolvePromise, reject) => {
    let settled = false;
    const finish = (error: unknown, value?: T): void => {
      if (settled) {
        if (!error && value !== undefined && disposeLateValue) {
          void Promise.resolve(disposeLateValue(value)).catch(() => {});
        }
        return;
      }
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolvePromise(value as T);
    };
    const timer = setTimeout(() => {
      onTimeout();
      finish(new Error("probe_deadline_exceeded"));
    }, remainingMs);
    void operation(remainingMs).then(
      (value) => finish(null, value),
      (error: unknown) => finish(error),
    );
  });
}

function validatedTeamsUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim());
    const host = parsed.hostname.toLowerCase();
    const allowed =
      host === "teams.microsoft.com" ||
      host.endsWith(".teams.microsoft.com") ||
      host === "teams.live.com" ||
      host.endsWith(".teams.live.com");
    if (parsed.protocol !== "https:" || !allowed) return null;
    return normalizeTeamsJoinUrl(parsed.toString());
  } catch {
    return null;
  }
}

async function secretPrompt(): Promise<string> {
  if (!process.stdin.isTTY || !process.stdin.setRawMode) {
    throw new Error("meeting_url_required");
  }
  process.stdout.write("Teams meeting URL (input hidden): ");
  process.stdin.setEncoding("utf8");
  process.stdin.setRawMode(true);
  process.stdin.resume();
  return new Promise<string>((resolvePromise, reject) => {
    let value = "";
    const finish = (error?: Error): void => {
      process.stdin.off("data", onData);
      process.stdin.setRawMode?.(false);
      process.stdin.pause();
      process.stdout.write("\n");
      if (error) reject(error);
      else resolvePromise(value);
    };
    const onData = (chunk: string | Buffer): void => {
      for (const char of String(chunk)) {
        if (char === "\u0003") {
          finish(new Error("cancelled"));
          return;
        }
        if (char === "\r" || char === "\n") {
          finish();
          return;
        }
        if (char === "\u007f" || char === "\b") {
          value = value.slice(0, -1);
        } else if (char >= " ") {
          value += char;
        }
      }
    };
    process.stdin.on("data", onData);
  });
}

async function inspectUi(page: Page, startedAtMs: number): Promise<UiSnapshot> {
  const fallback = (): UiSnapshot => ({
    version: 1,
    atMs: Math.max(0, Date.now() - startedAtMs),
    teamsHost: 0,
    state: 0,
    nameInputs: 0,
    joinButtonNodes: 0,
    joinButtons: 0,
    joinEnabledButtons: 0,
    webJoinButtons: 0,
    inCallMarkers: 0,
    rosterButtons: 0,
    chatButtons: 0,
    captionButtons: 0,
    lobbyPhrase: false,
    deniedPhrase: false,
    signInPhrase: false,
    badLinkPhrase: false,
    endedPhrase: false,
  });
  return new Promise<UiSnapshot>((resolvePromise) => {
    let settled = false;
    const finish = (value: UiSnapshot): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise(value);
    };
    const timer = setTimeout(() => finish(fallback()), 1_000);
    void page
      .evaluate<UiSnapshot>(probeUiEvaluationSource({
        started: startedAtMs,
        nameInput: PREJOIN_NAME_INPUT,
        joinButton: PREJOIN_JOIN_BUTTON_CSS,
        joinLabels: PREJOIN_JOIN_LABELS,
        webJoinButton: CONTINUE_ON_WEB_CSS,
        webJoinLabels: CONTINUE_ON_WEB_LABELS,
        inCall: IN_CALL_MARKERS,
      }))
      .then(finish, () => finish(fallback()));
  });
}

async function clickIfVisible(page: Page, selector: string): Promise<boolean> {
  const matches = page.locator(selector);
  const count = await matches.count().catch(() => 0);
  for (let index = 0; index < Math.min(count, 8); index += 1) {
    const candidate = matches.nth(index);
    if (!(await candidate.isVisible({ timeout: 300 }).catch(() => false))) {
      continue;
    }
    if (await candidate.click({ timeout: 2_000 }).then(() => true).catch(() => false)) {
      return true;
    }
  }
  return false;
}

async function clickWithHydrationFallback(
  page: Page,
  selector: string,
): Promise<boolean> {
  const matches = page.locator(selector);
  const count = await matches.count().catch(() => 0);
  for (let index = 0; index < Math.min(count, 8); index += 1) {
    const candidate = matches.nth(index);
    const ready =
      (await candidate.isVisible({ timeout: 300 }).catch(() => false)) &&
      (await candidate.isEnabled({ timeout: 300 }).catch(() => false));
    if (!ready) continue;
    if (
      await candidate
        .click({ timeout: 2_000 })
        .then(() => true)
        .catch(() => false)
    ) {
      return true;
    }
    // Teams can leave an invisible hydration shroud over a fully rendered,
    // enabled control. This fallback is used only for the verified Join and
    // "continue without media" actions after the name/device gates pass.
    const clicked = await candidate
      .evaluate((element) => {
        if (!(element instanceof HTMLElement)) return false;
        if (element.getAttribute("aria-disabled") === "true") return false;
        if (element instanceof HTMLButtonElement && element.disabled) return false;
        element.click();
        return true;
      })
      .catch(() => false);
    if (clicked) return true;
  }
  return false;
}

async function switchState(page: Page, selector: string): Promise<SwitchState> {
  const control = page.locator(selector);
  const count = await Promise.race([
    control.count().catch(() => -1),
    new Promise<number>((resolvePromise) => {
      const timer = setTimeout(() => resolvePromise(-1), 1_000);
      timer.unref?.();
    }),
  ]);
  if (count === 0) return "absent";
  if (count !== 1) return "unknown";
  if (!(await control.isVisible({ timeout: 500 }).catch(() => false))) {
    return "unknown";
  }
  const read = control.evaluate((element): SwitchState => {
    const ariaChecked = element.getAttribute("aria-checked");
    if (ariaChecked === "true") return "on";
    if (ariaChecked === "false") return "off";

    if (element instanceof HTMLInputElement) {
      return element.checked ? "on" : "off";
    }

    const checked = element.getAttribute("checked");
    if (checked === "true" || checked === "checked" || checked === "") {
      return "on";
    }
    if (checked === "false") return "off";
    return "unknown";
  }).catch(() => "unknown" as const);
  return new Promise<SwitchState>((resolvePromise) => {
    let settled = false;
    const finish = (value: SwitchState): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise(value);
    };
    const timer = setTimeout(() => finish("unknown"), 1_000);
    void read.then(finish);
  });
}

async function driveSwitchOff(
  page: Page,
  selector: string,
  absentIsSafe = false,
): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const state = await switchState(page, selector);
    if (state === "off") return true;
    if (state === "absent") return absentIsSafe;
    if (state === "unknown") return false;
    const control = page.locator(selector);
    await control.click({ timeout: 2_000 }).catch(() => {});
  }
  const final = await switchState(page, selector);
  return final === "off" || (absentIsSafe && final === "absent");
}

async function enterMeeting(
  page: Page,
  deadline: number,
  signal: AbortSignal,
): Promise<void> {
  const startedAtMs = Date.now();
  let priorUi = "";
  let priorGate = "";
  let joinRequested = false;
  let lastJoinAttemptAt = 0;
  while (Date.now() < deadline && !signal.aborted) {
    const ui = await inspectUi(page, startedAtMs);
    const uiSignature = JSON.stringify({ ...ui, atMs: 0 });
    if (uiSignature !== priorUi) {
      priorUi = uiSignature;
      console.log(`[teams-probe] ${JSON.stringify(ui)}`);
    }
    if (joinRequested && (ui.state === 2 || ui.state === 3)) return;
    if (ui.state === 4 || ui.state === 5) {
      throw new Error("probe_join_refused");
    }
    await clickIfVisible(page, CONTINUE_ON_WEB);
    if (joinRequested) {
      await clickWithHydrationFallback(page, CONTINUE_WITHOUT_MEDIA);
    }
    const name = page
      .locator(PREJOIN_NAME_INPUT)
      .first();
    if (await name.isVisible({ timeout: 300 }).catch(() => false)) {
      await name.fill(DISCLOSED_BOT_NAME, { timeout: 1_000 }).catch(() => {});
      const nameReady = await name
        .inputValue({ timeout: 500 })
        .then((value) => value === DISCLOSED_BOT_NAME)
        .catch(() => false);
      if (!nameReady) {
        await new Promise((resolvePromise) => setTimeout(resolvePromise, 1000));
        continue;
      }
      const cameraInitial = await switchState(page, PREJOIN_CAMERA_TOGGLE);
      const microphoneInitial = await switchState(
        page,
        PREJOIN_MICROPHONE_TOGGLE,
      );
      const stateCode = (state: SwitchState): number =>
        state === "absent" ? 0 : state === "off" ? 1 : state === "on" ? 2 : 3;
      const cameraSafe = await driveSwitchOff(
        page,
        PREJOIN_CAMERA_TOGGLE,
        true,
      );
      const microphoneSafe = await driveSwitchOff(
        page,
        PREJOIN_MICROPHONE_TOGGLE,
        true,
      );
      const gate = {
        kind: 6,
        nameReady,
        cameraState: stateCode(cameraInitial),
        microphoneState: stateCode(microphoneInitial),
        cameraSafe,
        microphoneSafe,
      };
      const gateSignature = JSON.stringify(gate);
      if (gateSignature !== priorGate) {
        priorGate = gateSignature;
        console.log(`[teams-probe] ${gateSignature}`);
      }
      if (
        cameraSafe &&
        microphoneSafe &&
        Date.now() - lastJoinAttemptAt >= 3_000
      ) {
        lastJoinAttemptAt = Date.now();
        joinRequested =
          (await clickWithHydrationFallback(page, PREJOIN_JOIN_BUTTON)) ||
          joinRequested;
      }
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 1000));
  }
  if (signal.aborted || Date.now() >= deadline) {
    throw new Error("probe_deadline_exceeded");
  }
  throw new Error("probe_join_not_started");
}

async function attemptCaptions(
  page: Page,
  probe: TeamsTopologyProbeHandle,
): Promise<{
  settled: boolean;
  actionAttempted: boolean;
  enabled: boolean;
  actionMarked: boolean;
}> {
  const captionsOn = async (): Promise<boolean> => {
    const marker = page
      .locator(
        '[data-tid="closed-caption-renderer-wrapper"], ' +
          '[data-tid="closed-caption-v2-virtual-list-content"], ' +
          '[data-tid="closed-captions-turn-off-button"]',
      )
      .first();
    return marker.isVisible({ timeout: 300 }).catch(() => false);
  };
  const waitUntilOn = async (): Promise<boolean> => {
    const marker = page
      .locator(
        '[data-tid="closed-caption-renderer-wrapper"], ' +
          '[data-tid="closed-caption-v2-virtual-list-content"], ' +
          '[data-tid="closed-captions-turn-off-button"]',
      )
      .first();
    return marker
      .waitFor({ state: "visible", timeout: 3_000 })
      .then(() => true)
      .catch(captionsOn);
  };

  if (await captionsOn()) {
    return {
      settled: true,
      actionAttempted: false,
      enabled: true,
      actionMarked: false,
    };
  }

  let clicked = false;
  try {
    await page.mouse.move(400, 300).catch(() => {});
    await clickIfVisible(page, CAPTIONS_MORE_BUTTON);
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 500));
    await clickIfVisible(page, "#LanguageSpeechMenuControl-id");
    clicked = await clickIfVisible(page, CAPTIONS_MENU_ITEM);

    if (!clicked) {
      await clickIfVisible(page, CAPTIONS_MORE_BUTTON);
      const language = page
        .getByRole("menuitem", { name: /language and speech/i })
        .first();
      if (await language.isVisible({ timeout: 500 }).catch(() => false)) {
        await language.click({ timeout: 1_000 }).catch(() => {});
      }
      const captions = page
        .getByRole("menuitem", { name: /captions/i })
        .first();
      if (await captions.isVisible({ timeout: 800 }).catch(() => false)) {
        clicked = await captions
          .click({ timeout: 1_500 })
          .then(() => true)
          .catch(() => false);
      }
    }

    if (!clicked) {
      return {
        settled: true,
        actionAttempted: true,
        enabled: false,
        actionMarked: false,
      };
    }
    // This is the causal boundary: recognition emitted by the enable click
    // must be classified as after-action even if Teams takes seconds to paint
    // its on-state marker.
    const actionMarked = await probe.markCaptionAction();
    if (!actionMarked) {
      return {
        settled: false,
        actionAttempted: true,
        enabled: false,
        actionMarked: false,
      };
    }
    const enabled = await waitUntilOn();
    if (!enabled) {
      return {
        settled: true,
        actionAttempted: true,
        enabled: false,
        actionMarked: true,
      };
    }
    return {
      // A navigation during the host action means the new document still needs
      // its own attempt. The handle returns false rather than stamping the old
      // action onto the new generation.
      settled: actionMarked,
      actionAttempted: true,
      enabled: true,
      actionMarked,
    };
  } finally {
    await page.keyboard.press("Escape").catch(() => {});
  }
}

async function runObservation(
  page: Page,
  probe: TeamsTopologyProbeHandle,
  trace: NumericTrace,
  deadline: number,
  signal: AbortSignal,
): Promise<TeamsTopologyProbeSnapshot[]> {
  const startedAtMs = Date.now();
  let rmsStartedAt = 0;
  let captionsAttempted = false;
  let lastSnapshotAt = -1;
  let documentGeneration = probe.documentGeneration();
  let admitted = false;
  const isCompleteAudioWindow = (value: TeamsTopologyProbeSnapshot): boolean =>
    value.rmsWindowComplete &&
    value.audioProcessorsStarted > 0 &&
    value.audioFramesSeen > 0 &&
    value.audioSpeechFrames > 0;

  while (Date.now() < deadline && !signal.aborted) {
    const ui = await inspectUi(page, startedAtMs);
    admitted ||= ui.state === 3;
    await trace.write({ kind: 2, ui });
    console.log(`[teams-probe] ${JSON.stringify(ui)}`);
    const currentDocumentGeneration = probe.documentGeneration();
    if (currentDocumentGeneration !== documentGeneration) {
      documentGeneration = currentDocumentGeneration;
      rmsStartedAt = 0;
      captionsAttempted = false;
      lastSnapshotAt = -1;
    }

    const snapshots = probe.snapshots();
    const newestSnapshotAt = snapshots.reduce(
      (latest, value) => Math.max(latest, value.sampledAtMs),
      -1,
    );
    if (snapshots.length > 0 && newestSnapshotAt !== lastSnapshotAt) {
      await trace.write({ kind: 3, snapshots });
      lastSnapshotAt = newestSnapshotAt;
    }
    if (ui.state === 3 && rmsStartedAt === 0) {
      if (await probe.startRmsWindow()) rmsStartedAt = Date.now();
    }
    if (
      rmsStartedAt > 0 &&
      !captionsAttempted &&
      Date.now() - rmsStartedAt >= 10_000
    ) {
      const result = await attemptCaptions(page, probe);
      captionsAttempted = result.settled;
      await trace.write({ kind: 5, ...result });
    }
    if (
      snapshots.some(isCompleteAudioWindow) &&
      captionsAttempted &&
      Date.now() - rmsStartedAt >= 40_000
    ) {
      break;
    }
    if (ui.state === 4 || ui.state === 5) break;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 2000));
  }
  if (signal.aborted || Date.now() >= deadline) {
    throw new Error("probe_deadline_exceeded");
  }
  await probe.stop();
  const final = probe.snapshots();
  if (!admitted) throw new Error("probe_not_admitted");
  if (!final.some(isCompleteAudioWindow)) {
    throw new Error("probe_rms_incomplete");
  }
  const coreEvidence = (predicate: (value: TeamsTopologyProbeSnapshot) => boolean): boolean =>
    final.some(predicate);
  if (
    !coreEvidence((value) => value.hookInstalled) ||
    !coreEvidence((value) => value.peerConnectionsSeen > 0) ||
    !coreEvidence((value) => value.audioReceiversSeen > 0) ||
    !coreEvidence((value) => value.remoteDescriptionsSeen > 0) ||
    !coreEvidence((value) => value.mainDataChannelsSeen > 0) ||
    !coreEvidence((value) => value.webSocketsSeen > 0) ||
    !coreEvidence((value) => value.rosterUpdateMessages > 0)
  ) {
    throw new Error("probe_core_evidence_missing");
  }
  if (final.length > 0) await trace.write({ kind: 4, snapshots: final });
  return final;
}

function syntheticDocument(
  captionsVariant: "legacy" | "consumer" = "legacy",
): string {
  const canary = JSON.stringify(PRIVACY_CANARY);
  const captionControls =
    captionsVariant === "consumer"
      ? `<button aria-label="More">Menu</button>
  <button role="menuitem" title="Turn on live captions" style="display:none">Option</button>`
      : `<button id="callingButtons-showMoreBtn">More</button>
  <button id="LanguageSpeechMenuControl-id" style="display:none">Language and speech</button>
  <div id="closed-captions-button" style="display:none">Live captions</div>`;
  const captionControlScript =
    captionsVariant === "consumer"
      ? `document.querySelector('button[aria-label="More"]').addEventListener("click", () => {
      document.querySelector('[role="menuitem"][title*="captions" i]').style.display = "block";
    });
    document.querySelector('[role="menuitem"][title*="captions" i]').addEventListener("click", enableCaptions);`
      : `document.querySelector("#callingButtons-showMoreBtn").addEventListener("click", () => {
      document.querySelector("#LanguageSpeechMenuControl-id").style.display = "block";
    });
    document.querySelector("#LanguageSpeechMenuControl-id").addEventListener("click", () => {
      document.querySelector("#closed-captions-button").style.display = "block";
    });
    document.querySelector("#closed-captions-button").addEventListener("click", enableCaptions);`;
  return `<!doctype html>
<html><body>
  <h1>${PRIVACY_CANARY}</h1>
  <input data-tid="prejoin-display-name-input" value="${PRIVACY_CANARY}">
  <button data-tid="prejoin-join-button">${PRIVACY_CANARY}</button>
  ${captionControls}
  <script>
    const enableCaptions = () => {
      const marker = document.createElement("div");
      marker.setAttribute("data-tid", "closed-captions-turn-off-button");
      marker.textContent = "Captions on";
      document.body.append(marker);
    };
    ${captionControlScript}
    globalThis.runSyntheticProbe = async () => {
      const secret = ${canary};
      const pc = new RTCPeerConnection();
      await pc.setRemoteDescription({
        type: "answer",
        sdp: "v=0\\r\\nm=audio 9 UDP/TLS/RTP/SAVPF 111\\r\\n" +
             "a=ssrc:887766 cname:" + secret + "\\r\\n" +
             "a=ssrc:887766 msid:" + secret + " track\\r\\n" +
             "a=x-source-streamid:" + secret + "\\r\\n"
      }).catch(() => {});
      const channel = pc.createDataChannel("main-channel");
      channel.dispatchEvent(new MessageEvent("message", {
        data: JSON.stringify([{ type: "dsh", history: [secret] }])
      }));
      channel.dispatchEvent(new MessageEvent("message", {
        data: JSON.stringify({ recognitionResults: [{ userId: secret, text: secret }] })
      }));
      const socket = new WebSocket("wss://example.invalid/socket");
      socket.dispatchEvent(new MessageEvent("message", {
        data: "3:::" + JSON.stringify({
          url: "rosterUpdate/",
          body: JSON.stringify({ participants: { one: { details: { id: secret, displayName: secret } } } })
        })
      }));
      socket.dispatchEvent(new MessageEvent("message", {
        data: "3:::" + JSON.stringify({ url: "conversation/conversationEnd/", body: secret })
      }));
      await new Promise(resolve => setTimeout(resolve, 20));
      socket.close();
      pc.close();
      return true;
    };
  </script>
</body></html>`;
}

async function assertNumericTraceArtifact(directory: string): Promise<void> {
  const entries = await readdir(directory, { withFileTypes: true });
  if (
    entries.length !== 1 ||
    !entries[0].isFile() ||
    entries[0].name !== "trace.jsonl"
  ) {
    throw new Error("unexpected_probe_artifact");
  }
  const path = join(directory, entries[0].name);
  if ((await stat(path)).size > MAX_TRACE_BYTES) {
    throw new Error("artifact_byte_limit");
  }
  const contents = await readFile(path, "utf8");
  if (contents.includes(PRIVACY_CANARY)) {
    throw new Error("privacy_canary_leaked");
  }
  for (const line of contents.trimEnd().split("\n")) {
    if (!line || !hasOnlyNumericBooleanValues(JSON.parse(line))) {
      throw new Error("non_numeric_trace_artifact");
    }
  }
}

async function runDryRun(): Promise<void> {
  const temporary = await mkdtemp(join(tmpdir(), "recall-teams-probe-"));
  let context: BrowserContext | null = null;
  let dryRunPassed = false;
  try {
    const outputDir = join(temporary, "artifacts");
    const trace = await NumericTrace.create(outputDir);
    context = await chromium.launchPersistentContext(join(temporary, "profile"), {
      headless: true,
      viewport: { width: 800, height: 600 },
      args: ["--no-sandbox"],
    });
    await context.route("https://teams.live.com/**", async (route) => {
      const captionsVariant = route
        .request()
        .url()
        .includes("generation=2")
        ? "consumer"
        : "legacy";
      await route.fulfill({
        status: 200,
        contentType: "text/html",
        body: syntheticDocument(captionsVariant),
      });
    });
    await context.setOffline(true);
    const page = context.pages()[0] ?? (await context.newPage());
    const snapshots: TeamsTopologyProbeSnapshot[] = [];
    const probe = await installTeamsTopologyProbe(page, {
      pageOptions: { rmsWindowMs: 50 },
      onSnapshot: (snapshot) => snapshots.push(snapshot),
    });
    await page.goto("https://teams.live.com/meet/dry-run", {
      waitUntil: "domcontentloaded",
      timeout: 10_000,
    });
    if (!(await probe.startRmsWindow())) {
      throw new Error("dry_run_first_generation_action_missing");
    }
    const legacyCaptionAttempt = await attemptCaptions(page, probe);
    if (!legacyCaptionAttempt.enabled || !legacyCaptionAttempt.actionMarked) {
      throw new Error("dry_run_legacy_caption_action_missing");
    }
    const firstDocumentGeneration = probe.documentGeneration();
    await page.goto("https://teams.live.com/meet/dry-run?generation=2", {
      waitUntil: "domcontentloaded",
      timeout: 10_000,
    });
    if (probe.documentGeneration() <= firstDocumentGeneration) {
      throw new Error("dry_run_document_generation_missing");
    }
    await page.evaluate(() =>
      (
        globalThis as typeof globalThis & {
          runSyntheticProbe?: () => Promise<void>;
        }
      ).runSyntheticProbe?.(),
    );
    await probe.startRmsWindow();
    await page.waitForTimeout(75);
    const captionAttempt = await attemptCaptions(page, probe);
    if (!captionAttempt.enabled || !captionAttempt.actionMarked) {
      throw new Error("dry_run_caption_action_missing");
    }
    const ui = await inspectUi(page, Date.now());
    await trace.write({ kind: 2, ui });
    await page.evaluate(() => {
      document.body.innerHTML =
        '<div data-tid="calling-toolbar">toolbar</div>' +
        '<button data-tid="prejoin-join-button" style="display:none">Join</button>' +
        '<p>Someone will let you in soon</p>';
    });
    const lobbyUi = await inspectUi(page, Date.now());
    if (lobbyUi.state !== 2) {
      console.log(`[teams-probe] ${JSON.stringify({ dryLobby: lobbyUi })}`);
      throw new Error("dry_run_lobby_misclassified");
    }
    await trace.write({ kind: 2, ui: lobbyUi });
    await probe.stop();
    const finalSnapshots = probe.snapshots();
    if (finalSnapshots.length === 0) throw new Error("dry_run_no_snapshot");
    await trace.write({ kind: 4, snapshots: finalSnapshots });
    await trace.finalize();

    const emitted = JSON.stringify({
      snapshots,
      ui,
      lobbyUi,
      legacyCaptionAttempt,
      captionAttempt,
      finalSnapshots,
    });
    if (emitted.includes(PRIVACY_CANARY)) {
      throw new Error("privacy_canary_emitted");
    }
    if (!hasOnlyNumericBooleanValues({
      snapshots,
      ui,
      lobbyUi,
      legacyCaptionAttempt,
      captionAttempt,
      finalSnapshots,
    })) {
      throw new Error("dry_run_non_numeric_output");
    }
    const observed = (predicate: (snapshot: TeamsTopologyProbeSnapshot) => boolean): boolean =>
      finalSnapshots.some(predicate);
    if (
      !observed((value) => value.teamsHost === 2) ||
      !observed((value) => value.peerConnectionsSeen >= 1) ||
      !observed((value) => value.remoteDescriptionsSeen >= 1) ||
      !observed((value) => value.sdpHasXSourceStreamId) ||
      !observed((value) => value.mainDataChannelsSeen >= 1) ||
      !observed((value) => value.dshMessages >= 1) ||
      !observed((value) => value.recognitionResults >= 1) ||
      !observed((value) => value.webSocketsSeen >= 1) ||
      !observed((value) => value.rosterUpdateMessages >= 1) ||
      !observed((value) => value.conversationEndMessages >= 1) ||
      !observed((value) => value.rmsWindowComplete)
    ) {
      throw new Error("dry_run_measurement_missing");
    }
    await assertNumericTraceArtifact(outputDir);
    dryRunPassed = true;
  } finally {
    await context?.close().catch(() => {});
    await rm(temporary, { recursive: true, force: true });
  }
  if (dryRunPassed) {
    console.log(
      `[teams-probe] ${JSON.stringify({ dryRun: true, pass: true })}`,
    );
  }
}

async function runReal(): Promise<void> {
  const supplied = process.env.RIG_TEAMS_MEETING_URL || (await secretPrompt());
  const meetingUrl = validatedTeamsUrl(supplied);
  if (!meetingUrl) throw new Error("invalid_meeting_url");
  const deadline = Date.now() + clampRunMs(process.env.RIG_TEAMS_PROBE_SECONDS);

  const serviceDir = resolve(import.meta.dirname, "..");
  const baseOutput = resolve(
    process.env.RIG_TEAMS_PROBE_OUT ||
      join(serviceDir, "rig", "out-tier2", "teams-probe"),
  );
  const outputDir = join(baseOutput, `run-${Date.now()}`);
  const abortController = new AbortController();
  let profileDir: string | null = null;
  let trace: NumericTrace | null = null;
  let xvfb: ReturnType<typeof startXvfb> | null = null;
  let context: BrowserContext | null = null;
  const abortActiveRun = (): void => {
    abortController.abort();
    xvfb?.kill("SIGTERM");
    void context?.close().catch(() => {});
  };
  try {
    profileDir = await runBeforeDeadline(
      deadline,
      () => mkdtemp(join(tmpdir(), "recall-teams-profile-")),
      abortActiveRun,
    );
    trace = await runBeforeDeadline(
      deadline,
      () => NumericTrace.create(outputDir),
      abortActiveRun,
    );
    xvfb = startXvfb(DISPLAY, SCREEN);
    await runBeforeDeadline(
      deadline,
      () => waitForDisplay(DISPLAY),
      abortActiveRun,
    );
    const env: Record<string, string> = { DISPLAY };
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined && key !== "DISPLAY") env[key] = value;
    }
    context = await runBeforeDeadline(
      deadline,
      (remainingMs) =>
        chromium.launchPersistentContext(profileDir!, {
          headless: false,
          viewport: { width: 1280, height: 800 },
          args: [
            "--no-sandbox",
            "--no-first-run",
            "--no-default-browser-check",
            "--password-store=basic",
            "--use-fake-ui-for-media-stream",
            "--autoplay-policy=no-user-gesture-required",
          ],
          permissions: ["microphone", "camera"],
          env,
          timeout: remainingMs,
        }),
      abortActiveRun,
      (lateContext) => lateContext.close(),
    );
    const page =
      context.pages()[0] ??
      (await runBeforeDeadline(
        deadline,
        () => context!.newPage(),
        abortActiveRun,
      ));
    const probe = await runBeforeDeadline(
      deadline,
      () => installTeamsTopologyProbe(page),
      abortActiveRun,
    );
    await runBeforeDeadline(
      deadline,
      (remainingMs) =>
        page.goto(meetingUrl, {
          waitUntil: "domcontentloaded",
          timeout: Math.min(60_000, remainingMs),
        }),
      abortActiveRun,
    );
    await runBeforeDeadline(
      deadline,
      () => enterMeeting(page, deadline, abortController.signal),
      abortActiveRun,
    );
    const finalSnapshots = await runBeforeDeadline(
      deadline,
      () =>
        runObservation(
          page,
          probe,
          trace!,
          deadline,
          abortController.signal,
        ),
      abortActiveRun,
    );
    await runBeforeDeadline(
      deadline,
      () => trace!.finalize(),
      abortActiveRun,
    );
    console.log(
      `[teams-probe] ${JSON.stringify({
        complete: true,
        snapshots: finalSnapshots.length,
        peerConnectionsSeen: Math.max(0, ...finalSnapshots.map((value) => value.peerConnectionsSeen)),
        audioReceiversSeen: Math.max(0, ...finalSnapshots.map((value) => value.audioReceiversSeen)),
        concurrentSpeechReceivers:
          Math.max(0, ...finalSnapshots.map((value) => value.concurrentSpeechReceivers)),
        dshMessages: Math.max(0, ...finalSnapshots.map((value) => value.dshMessages)),
        recognitionResults: Math.max(0, ...finalSnapshots.map((value) => value.recognitionResults)),
      })}`,
    );
  } finally {
    abortController.abort();
    if (context) {
      await runBeforeDeadline(
        deadline,
        () => context!.close(),
        () => {
          xvfb?.kill("SIGTERM");
          void context?.close().catch(() => {});
        },
      ).catch(() => {});
    }
    xvfb?.kill("SIGTERM");
    if (profileDir) await rm(profileDir, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  if (process.argv.length > (DRY_RUN ? 3 : 2)) {
    throw new Error("meeting_url_in_argv_forbidden");
  }
  if (DRY_RUN) await runDryRun();
  else await runReal();
}

main().catch((error: unknown) => {
  const known = error instanceof Error
    ? [
        "meeting_url_required",
        "invalid_meeting_url",
        "meeting_url_in_argv_forbidden",
        "cancelled",
        "probe_deadline_exceeded",
        "dry_run_caption_action_missing",
        "dry_run_lobby_misclassified",
      ].includes(error.message)
      ? error.message
      : "probe_failed"
    : "probe_failed";
  console.error(`[teams-probe] ${JSON.stringify({ fatal: true, code: known })}`);
  process.exit(1);
});
