/**
 * The puppet participants, run inside the canary-puppets container. rig-a creates the meeting, stays and
 * speaks; rig-b joins and overlaps it. They are three separate accounts with the bot because Meet allows one
 * full-audio device per account per call (a second session only gets "Switch here"), companion mode is
 * mute-locked, and signed-out guests are refused.
 * Protocol with tier2-meet.ts: stdout RIG_URL, RIG_READY_FOR_BOT and RIG_MARKS; files bot-ready-<run> and
 * marks-<run>.json under /app/rig-out.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { chromium, type BrowserContext, type Page } from "playwright";
import { startXvfb, waitForDisplay } from "../src/display.js";
import { classifySignInStep, clearSignInWall } from "../src/worker/join/meetSignInWall.js";

const pexec = promisify(execFile);

const OUT_DIR = "/app/rig-out";
const CLIPS_DIR = join(OUT_DIR, "clips");
const RIG_A_PROFILE = "/app/rig-a-profile";
const RIG_B_PROFILE = "/app/rig-b-profile";
const DISPLAY = ":100";
const SCREEN = "1280x800x24";

// Copied from join/meet.ts rather than imported: the production join mutes the microphone and puppets must
// stay unmuted.
const JOIN_SELECTOR =
  'button:has-text("Join now"), button:has-text("Ask to join"), ' +
  '[aria-label="Join now"], [aria-label="Ask to join"]';
const IN_CALL_SELECTOR =
  'button[aria-label*="captions" i], ' +
  'button[aria-label*="Show everyone" i], ' +
  'button[aria-label*="People" i], ' +
  'button[aria-label*="Present now" i], ' +
  'button[aria-label*="Raise hand" i]';
const MIC_OFF_TOGGLE = '[aria-label*="Turn on microphone" i]'; // visible ⇒ currently muted
const MIC_ON_TOGGLE = '[aria-label*="Turn off microphone" i]'; // visible ⇒ currently live
const MEETING_URL = /meet\.google\.com\/[a-z]{3}-[a-z]{4,}-[a-z]{3}/;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (msg: string) => console.log(`[driver] ${msg}`);

/**
 * Serialized into the page, so self-contained; see camera.ts for why addInitScript(fn, arg) is not safe here.
 * One scheduler feeds every track, because Meet asks for the microphone several times and may stop any of
 * them.
 */
function setupPuppetMic(opts: { clips64: string[] }): void {
  try {
    const g = globalThis as unknown as Record<string, unknown>;
    const md = navigator.mediaDevices;
    if (!md || typeof md.getUserMedia !== "function") return;

    const wavToF32 = (b64s: string): Float32Array => {
      const bin = atob(b64s);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const view = new DataView(bytes.buffer);
      let offset = 12;
      while (offset + 8 <= bytes.length) {
        const id = String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
        const size = view.getUint32(offset + 4, true);
        if (id === "data") {
          const samples = new Float32Array(size / 2);
          for (let i = 0; i < samples.length; i++) {
            samples[i] = view.getInt16(offset + 8 + i * 2, true) / 32_768;
          }
          return samples;
        }
        offset += 8 + size + (size % 2);
      }
      throw new Error("no data chunk");
    };
    const clips = opts.clips64.map(wavToF32);

    const RATE = 48_000;
    const TICK_MS = 100;
    const TICK_FRAMES = (RATE * TICK_MS) / 1000;

    const state = { clip: null as Float32Array | null, offset: 0 };
    const sinks: Array<{ writer: WritableStreamDefaultWriter<unknown>; timestampUs: number; dead: boolean }> = [];
    let ticks = 0;

    setInterval(() => {
      ticks += 1;
      const data = new Float32Array(TICK_FRAMES); // silence unless a clip is playing
      if (state.clip) {
        const remaining = state.clip.length - state.offset;
        const n = Math.min(TICK_FRAMES, remaining);
        data.set(state.clip.subarray(state.offset, state.offset + n));
        state.offset += n;
        if (state.offset >= state.clip.length) {
          state.clip = null;
          state.offset = 0;
        }
      }
      const AudioDataCtor = (g as { AudioData?: new (init: object) => object }).AudioData;
      if (!AudioDataCtor) return;
      for (const sink of sinks) {
        if (sink.dead) continue;
        try {
          void (
            sink.writer.write(
              new AudioDataCtor({
                format: "f32-planar",
                sampleRate: RATE,
                numberOfFrames: TICK_FRAMES,
                numberOfChannels: 1,
                timestamp: sink.timestampUs,
                data,
              })
            ) as Promise<void>
          ).catch(() => {
            sink.dead = true; // Meet stopped the track: stop feeding it.
          });
          sink.timestampUs += TICK_MS * 1000;
        } catch {
          sink.dead = true;
        }
      }
    }, TICK_MS);

    const Generator = (
      g as {
        MediaStreamTrackGenerator?: new (init: { kind: string }) => MediaStreamTrack & {
          writable: WritableStream;
        };
      }
    ).MediaStreamTrackGenerator;
    if (!Generator) return;
    const mkMicTrack = (): MediaStreamTrack => {
      const track = new Generator({ kind: "audio" });
      sinks.push({ writer: track.writable.getWriter(), timestampUs: 0, dead: false });
      return track;
    };

    md.getUserMedia = async (c?: MediaStreamConstraints): Promise<MediaStream> => {
      // Any audio request gets the scripted microphone. A video half is left out: the container has no camera.
      if (c && c.audio) return new MediaStream([mkMicTrack()]);
      if (c && c.video) throw new DOMException("no puppet camera", "NotFoundError");
      throw new DOMException("no constraints", "NotFoundError");
    };

    // Meet decides whether a microphone exists from enumerateDevices, and the container has none.
    md.enumerateDevices = async (): Promise<MediaDeviceInfo[]> => {
      const dev = (deviceId: string, kind: string, label: string): MediaDeviceInfo =>
        ({
          deviceId,
          groupId: "puppet",
          kind,
          label,
          toJSON: () => ({ deviceId, groupId: "puppet", kind, label }),
          getCapabilities: () => ({ deviceId, groupId: "puppet" }),
        }) as unknown as MediaDeviceInfo;
      return [dev("puppet-mic", "audioinput", "Puppet Mic"), dev("puppet-speaker", "audiooutput", "Puppet Speaker")];
    };

    g.__puppetPlay = (i: number): number => {
      const clip = clips[i];
      if (!clip) return 0;
      state.clip = clip;
      state.offset = 0;
      return (clip.length / RATE) * 1000;
    };
    g.__puppetInfo = () => ({
      ticks,
      liveSinks: sinks.filter((s) => !s.dead).length,
      totalSinks: sinks.length,
      playing: state.clip !== null,
      clipsMs: clips.map((c) => Math.round((c.length / RATE) * 1000)),
    });
  } catch {
    // Leave the page untouched: the join then fails loudly on getUserMedia.
  }
}

function puppetMicInitSource(clips64: string[]): string {
  return `(() => {
  var __name = (fn) => fn; // esbuild keepNames shim — see camera.ts
  (${setupPuppetMic.toString()})(${JSON.stringify({ clips64 })});
})();`;
}

/**
 * Runs on a copy: Chromium rewrites a profile it opens, and a crashed run must never corrupt the seeded one.
 * Args mirror profile.ts BASE_ARGS without the kiosk flags.
 */
async function launchPuppetBrowser(name: string, sourceProfile: string): Promise<BrowserContext> {
  const dir = `/tmp/puppet-profile-${name}`;
  await pexec("rm", ["-rf", dir]);
  if (!existsSync(join(sourceProfile, ".signed-in"))) {
    throw new Error(
      `${name}: ${sourceProfile} has no .signed-in marker — run 'pnpm run rig:signin ${name}' first ` +
        "(one-time, needs a human for Google's phone challenge)"
    );
  }
  await pexec("cp", ["-a", sourceProfile, dir]);
  for (const f of ["SingletonLock", "SingletonSocket", "SingletonCookie"]) {
    await rm(join(dir, f), { force: true }).catch(() => {});
  }
  const env: Record<string, string> = { DISPLAY };
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && k !== "DISPLAY") env[k] = v;
  }
  return chromium.launchPersistentContext(dir, {
    headless: false,
    viewport: { width: 1280, height: 800 },
    args: [
      "--no-sandbox",
      "--disable-blink-features=AutomationControlled",
      "--no-first-run",
      "--no-default-browser-check",
      "--password-store=basic",
      "--hide-crash-restore-bubble",
      "--disable-infobars",
      "--use-fake-ui-for-media-stream",
      "--autoplay-policy=no-user-gesture-required",
    ],
    ignoreDefaultArgs: ["--enable-automation"],
    permissions: ["microphone", "camera"],
    env,
  });
}

async function isVisible(page: Page, selector: string, timeoutMs = 400): Promise<boolean> {
  try {
    return await page.locator(selector).first().isVisible({ timeout: timeoutMs });
  } catch {
    return false;
  }
}

async function clickIfPresent(page: Page, selector: string): Promise<boolean> {
  try {
    const loc = page.locator(selector).first();
    if (await loc.isVisible({ timeout: 300 })) {
      await loc.click({ timeout: 2_000 });
      return true;
    }
  } catch {
    /* Absent or detached mid-click: the loop retries. */
  }
  return false;
}

async function dismissPopovers(page: Page): Promise<void> {
  for (const sel of [
    'button:has-text("Got it")',
    'button:has-text("Accept all")',
    'button:has-text("I agree")',
    'button:has-text("Dismiss")',
    'button:has-text("Continue without camera")',
    '[aria-label="Close"]',
  ]) {
    await clickIfPresent(page, sel);
  }
}

/** meet.google.com/new tends to land straight in the call; a puppet joining by URL gets the green room first. */
async function untilInCall(page: Page, label: string, deadlineMs = 150_000): Promise<void> {
  const deadline = Date.now() + deadlineMs;
  let joinClicked = false;
  while (Date.now() < deadline) {
    if (await isVisible(page, IN_CALL_SELECTOR, 500)) {
      // Meet may mute on entry.
      if (await isVisible(page, MIC_OFF_TOGGLE, 400)) {
        await clickIfPresent(page, MIC_OFF_TOGGLE);
        await sleep(500);
      }
      if (await isVisible(page, MIC_ON_TOGGLE, 600)) {
        log(`${label}: in call, mic live`);
        return;
      }
      await dismissPopovers(page);
      await sleep(500);
      continue;
    }

    // The account is already in this call: fail with the diagnosis, not a timeout.
    if (
      await page
        .evaluate(() => (document.body?.innerText || "").includes("is in this call"))
        .catch(() => false)
    ) {
      throw new Error(
        `${label}: Meet offered "Switch here" — this browser session is already in the call. ` +
          "Puppet profile isolation is broken."
      );
    }

    await dismissPopovers(page);

    // The pre-join mute state carries into the call.
    await clickIfPresent(page, MIC_OFF_TOGGLE);

    if (!joinClicked) {
      try {
        const joinBtn = page.locator(JOIN_SELECTOR).first();
        if ((await joinBtn.isVisible({ timeout: 300 })) && (await joinBtn.isEnabled({ timeout: 300 }))) {
          // "Ask to join" means the account is not recognised as in the org: say so now, not after the deadline.
          const cta = (await joinBtn.innerText().catch(() => "")).trim();
          if (/ask to join/i.test(cta)) {
            throw new Error(
              `${label}: green room offers "${cta}", not "Join now" — this session is not being ` +
                "treated as an in-org participant. Re-seed it with pnpm run rig:signin."
            );
          }
          await joinBtn.click({ timeout: 3_000 });
          joinClicked = true;
          log(`${label}: join clicked ("${cta}")`);
        }
      } catch (err) {
        if (err instanceof Error && err.message.includes("green room offers")) throw err;
        /* The button went stale mid-attempt: retry next tick. */
      }
    }
    await sleep(1_000);
  }
  throw new Error(`${label}: not in call after ${Math.round(deadlineMs / 1000)}s (url: ${page.url()})`);
}

/**
 * The seeded volumes are read-only, so an old session never refreshes itself: clear Google's "Verify it's you"
 * wall with the account's password. Anything beyond it (2FA, captcha) fails, and needs a re-seed with pnpm run
 * rig:signin.
 */
async function clearWallIfPresent(page: Page, label: string, envVar: string): Promise<void> {
  if (classifySignInStep(page.url()) === null) return; // not on accounts.google.com
  log(`${label}: Google sign-in wall (seeded session lapsed) — clearing with the break-glass password`);
  const password = process.env[envVar] ?? "";
  if (!password) {
    throw new Error(
      `${label}: sign-in wall, and no ${envVar} in the environment — re-seed with: pnpm run rig:signin ${label}`
    );
  }
  if (!(await clearSignInWall(page, password))) {
    throw new Error(
      `${label}: sign-in wall did not clear (unsupported challenge or rejected password) — ` +
        `re-seed with: pnpm run rig:signin ${label}`
    );
  }
  log(`${label}: sign-in wall cleared — session re-verified`);
}

async function newPuppetPage(context: BrowserContext, clipFiles: string[]): Promise<Page> {
  const clips64: string[] = [];
  for (const f of clipFiles) {
    clips64.push((await readFile(join(CLIPS_DIR, f))).toString("base64"));
  }
  const page = await context.newPage();
  await page.addInitScript({ content: puppetMicInitSource(clips64) });
  return page;
}

const play = (page: Page, i: number): Promise<number> =>
  page.evaluate((idx) => (globalThis as unknown as { __puppetPlay(i: number): number }).__puppetPlay(idx), i);

const micInfo = (page: Page): Promise<unknown> =>
  page.evaluate(() => (globalThis as unknown as { __puppetInfo(): unknown }).__puppetInfo()).catch(() => null);

async function main(): Promise<void> {
  const runIdx = process.argv.indexOf("--run");
  const run = runIdx >= 0 ? process.argv[runIdx + 1] : "run";
  // Smoke: rig-a hosts and nobody speaks, so it needs only rig-a.
  const modeIdx = process.argv.indexOf("--mode");
  const mode = modeIdx >= 0 ? process.argv[modeIdx + 1] : "full";
  const botReadyFile = join(OUT_DIR, `bot-ready-${run}`);

  const xvfb = startXvfb(DISPLAY, SCREEN);
  const contexts: Array<{ name: string; context: BrowserContext }> = [];
  try {
    await waitForDisplay(DISPLAY);

    // rig-a stays for the whole run, so Meet never ejects a lone participant.
    const ctxA = await launchPuppetBrowser("rig-a", RIG_A_PROFILE);
    contexts.push({ name: "rig-a", context: ctxA });
    const tabA = await newPuppetPage(ctxA, ["a-main.wav", "a-mono.wav"]);
    log("rig-a browser up");
    await tabA.goto("https://meet.google.com/new", { waitUntil: "domcontentloaded", timeout: 60_000 });
    // /new lands in a meeting or, on a lapsed session, on accounts.google.com.
    await tabA.waitForURL((u) => MEETING_URL.test(u.href) || u.hostname === "accounts.google.com", {
      timeout: 60_000,
    });
    await clearWallIfPresent(tabA, "rig-a", "RIG_A_PASSWORD");
    await tabA.waitForURL(MEETING_URL, { timeout: 60_000 });
    await untilInCall(tabA, "rig-a");
    const meetingUrl = tabA.url().split("?")[0];
    console.log(`RIG_URL ${meetingUrl}`);
    console.log("RIG_READY_FOR_BOT");

    // rig-b joins only after the bot, so the lane sees it as a new source mid-call.
    const botDeadline = Date.now() + 240_000;
    while (!existsSync(botReadyFile)) {
      if (Date.now() > botDeadline) throw new Error("bot never reached in_call (bot-ready file absent)");
      await sleep(2_000);
    }
    let tabB: Page | null = null;
    if (mode !== "smoke") {
      const ctxB = await launchPuppetBrowser("rig-b", RIG_B_PROFILE);
      contexts.push({ name: "rig-b", context: ctxB });
      tabB = await newPuppetPage(ctxB, ["b-main.wav"]);
      await tabB.goto(meetingUrl, { waitUntil: "domcontentloaded", timeout: 60_000 });
      await sleep(2_500); // A lapsed session bounces to the wall client-side: let it land.
      await clearWallIfPresent(tabB, "rig-b", "RIG_B_PASSWORD");
      await untilInCall(tabB, "rig-b");
      log(`speakers ready; mics ${JSON.stringify(await micInfo(tabA))} ${JSON.stringify(await micInfo(tabB))}`);
      console.log("RIG_PUPPETS_READY");
    }

    if (mode === "smoke") {
      log("smoke mode: bot in call — holding the meeting for 90s of silence");
      await sleep(90_000);
      const marksJson = JSON.stringify({ run, mode, epochMs: {} });
      await writeFile(join(OUT_DIR, `marks-${run}.json`), marksJson);
      console.log(`RIG_MARKS ${marksJson}`);
      for (const { context } of contexts) await context.close();
      contexts.length = 0;
      log("smoke complete");
      return;
    }
    await sleep(10_000); // proto roster + (run2) page tap settle

    // Marks are epoch ms: containers share the host clock.
    const marks: Record<string, number> = {};
    const mark = (name: string) => {
      marks[name] = Date.now();
      log(`mark ${name}`);
    };

    mark("aSolo");
    const durA = await play(tabA, 0);
    await sleep(durA + 2_000);

    mark("bSolo");
    const durB = await play(tabB!, 0);
    await sleep(durB + 2_000);

    mark("crosstalkStart");
    const [xA, xB] = await Promise.all([play(tabA, 0), play(tabB!, 0)]);
    await sleep(Math.max(xA, xB) + 1_000);
    mark("crosstalkEnd");
    await sleep(2_000);

    mark("monologue");
    const durM = await play(tabA, 1);
    await sleep(durM + 2_000);
    mark("scenarioEnd");

    await sleep(12_000);

    const marksJson = JSON.stringify({ run, epochMs: marks, clipMs: { a: durA, b: durB, mono: durM } });
    await writeFile(join(OUT_DIR, `marks-${run}.json`), marksJson);
    console.log(`RIG_MARKS ${marksJson}`);

    for (const { context } of contexts) await context.close();
    contexts.length = 0;
    log("puppets left the call");
  } catch (err) {
    for (const { name, context } of contexts) {
      let i = 0;
      for (const p of context.pages()) {
        await p.screenshot({ path: join(OUT_DIR, `debug-${run}-${name}-${i}.png`) }).catch(() => {});
        i += 1;
      }
      await context.close().catch(() => {});
    }
    throw err;
  } finally {
    xvfb.kill("SIGTERM");
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[driver] fatal:", err instanceof Error ? err.message : err);
    process.exit(1);
  });
