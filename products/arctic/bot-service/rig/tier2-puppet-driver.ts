/**
 * Tier 2 rig, in-container half: the puppet participants.
 *
 * Runs INSIDE the canary-puppets container (bot image) via
 * `docker exec canary-puppets node_modules/.bin/tsx /app/rig/tier2-puppet-driver.ts`,
 * so it reuses the REAL display plumbing (Xvfb) and real signed-in Google
 * sessions — the same session state every prod join uses.
 *
 * One Xvfb, two headful Chromiums, each signed in as its OWN rig account:
 *   rig-a — creates the instant meeting via meet.google.com/new, STAYS, and
 *           speaks the fox-phrase clip plus the long monologue
 *   rig-b — joins and speaks the alphabet clip, overlapping rig-a on cue
 * The canary bot joins as recall@ — the sole device of its own account, an
 * ordinary green room, exactly like prod.
 *
 * Three separate accounts is not belt-and-braces; every cheaper option was
 * disproven live (evidence under rig/out-tier2; summary in RUNBOOK §5.6):
 *  - Meet's "already in this call" detection is ACCOUNT-scoped: a second
 *    signed-in session of an in-call account gets a green room whose only
 *    button is "Switch here" — true even from a separate browser with a
 *    copied profile. One full-audio device per account per call, which is
 *    why the speakers cannot be extra sessions of the bot's account.
 *  - Companion mode, Meet's own "same account, another device" path, is
 *    mute-locked on this Workspace edition, so companions cannot speak.
 *  - Signed-out guests are refused outright — "You can't join this video
 *    call" within 2s, under both Trusted and Open access, with and without
 *    cookie consent.
 * Because rig-a/rig-b are IN-ORG accounts they join a Trusted meeting
 * directly: no admission, no access-type override, and nobody has to leave.
 * Their sessions are seeded once by `npm run rig:signin <account>` (Google
 * demands a one-time human phone verification per account) and then reused
 * unattended from their own docker volumes. Google lapses an idle session
 * after ~14 days; the driver clears the resulting "Verify it's you" wall
 * in-run with the account's break-glass password (RIG_A_PASSWORD /
 * RIG_B_PASSWORD, injected by the orchestrator).
 *
 * Each page's getUserMedia is patched before navigation: audio requests get a
 * MediaStreamTrackGenerator track driven by a page-global 100ms scheduler
 * (WebAudio senders do not pump reliably without a real audio stack — the
 * Tier 1 trap), playing scripted espeak WAVs on cue; video requests reject
 * like a missing camera. Meet encodes that track exactly like a real mic.
 *
 * Protocol with the host orchestrator (tier2-meet.ts), over the /app/rig-out
 * bind mount and stdout:
 *   stdout "RIG_URL <url>"       — meeting created (informational)
 *   stdout "RIG_READY_FOR_BOT"   — rig-a is in the call; dispatch the bot
 *   file   bot-ready-<run>       — host observed the bot's in_call callback
 *   stdout "RIG_MARKS <json>"    — scenario finished; epoch-ms marks
 *   file   marks-<run>.json      — same marks, durable copy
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
/** Seeded per-account sessions, mounted read-only by tier2-meet.ts. */
const RIG_A_PROFILE = "/app/rig-a-profile";
const RIG_B_PROFILE = "/app/rig-b-profile";
const DISPLAY = ":100";
const SCREEN = "1280x800x24";

// Mirrors join/meet.ts — copied rather than imported so a Meet selector change
// breaks one place per rig tier visibly instead of silently coupling the rig
// to the production join's mute-the-mic behaviour (puppets must stay UNMUTED).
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
 * Runs inside each puppet page. SELF-CONTAINED (no module-scope references)
 * and serialized with the __name shim, exactly like camera.ts — see that file
 * for why addInitScript(fn, arg) is not safe under the tsx/esbuild transform.
 *
 * One 100ms scheduler drives EVERY generator track this page ever hands out
 * (Meet requests the mic several times: green-room preview, join, renegotis),
 * all reading the same clip state — so a track stopped by Meet never strands
 * the cue, and a fresh track picks up mid-clip seamlessly.
 */
function setupPuppetMic(opts: { clips64: string[] }): void {
  try {
    const g = globalThis as unknown as Record<string, unknown>;
    const md = navigator.mediaDevices;
    if (!md || typeof md.getUserMedia !== "function") return;

    // Minimal WAV parse (16-bit PCM mono, chunk scan for "data").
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
            sink.dead = true; // track stopped by Meet — stop feeding it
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
      // Any audio request gets the scripted mic; a video half is simply not in
      // the returned stream (the container has no camera and the tab should
      // show the avatar tile, not fail the mic).
      if (c && c.audio) return new MediaStream([mkMicTrack()]);
      if (c && c.video) throw new DOMException("no puppet camera", "NotFoundError");
      throw new DOMException("no constraints", "NotFoundError");
    };

    // Meet builds its device pickers (and decides whether a mic exists at all)
    // from enumerateDevices — the container has no real devices to report.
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
    // Leave the page untouched — the join will then fail loudly on gUM.
  }
}

function puppetMicInitSource(clips64: string[]): string {
  return `(() => {
  var __name = (fn) => fn; // esbuild keepNames shim — see camera.ts
  (${setupPuppetMic.toString()})(${JSON.stringify({ clips64 })});
})();`;
}

/**
 * One INDEPENDENT browser session per rig account, booted from a COPY of that
 * account's seeded profile volume. Copying (rather than opening the volume in
 * place) keeps the seeded session pristine — Chromium rewrites a profile it
 * opens, and a crashed run must never be able to corrupt the one thing that
 * took a human phone verification to create. Args mirror profile.ts
 * BASE_ARGS minus the recording-hygiene kiosk flags (nothing records this
 * display).
 */
async function launchPuppetBrowser(name: string, sourceProfile: string): Promise<BrowserContext> {
  const dir = `/tmp/puppet-profile-${name}`;
  await pexec("rm", ["-rf", dir]);
  if (!existsSync(join(sourceProfile, ".signed-in"))) {
    throw new Error(
      `${name}: ${sourceProfile} has no .signed-in marker — run 'npm run rig:signin ${name}' first ` +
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
    /* absent or detached mid-click — the loop retries */
  }
  return false;
}

/**
 * Clear whatever Meet layers over the page: fresh-call popovers, tour cards,
 * and — for signed-out guests especially — Google's cookie-consent
 * interstitial (this box is in the EU). Mirrors meet.ts dismissInterstitials.
 */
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

/**
 * Drive one page into the call with its mic LIVE. Handles both entry shapes:
 * meet.google.com/new tends to land straight in-call, a puppet joining by URL
 * gets the green room first.
 */
async function untilInCall(page: Page, label: string, deadlineMs = 150_000): Promise<void> {
  const deadline = Date.now() + deadlineMs;
  let joinClicked = false;
  while (Date.now() < deadline) {
    if (await isVisible(page, IN_CALL_SELECTOR, 500)) {
      // In the call — make sure the mic is transmitting (Meet may auto-mute).
      if (await isVisible(page, MIC_OFF_TOGGLE, 400)) {
        await clickIfPresent(page, MIC_OFF_TOGGLE);
        await sleep(500);
      }
      if (await isVisible(page, MIC_ON_TOGGLE, 600)) {
        log(`${label}: in call, mic live`);
        return;
      }
      // Neither toggle visible — popover in the way; clear and re-check.
      await dismissPopovers(page);
      await sleep(500);
      continue;
    }

    // The same-session trap this driver's whole topology exists to avoid —
    // if it ever shows, fail with the diagnosis instead of a generic timeout.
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

    // Green room: unmute before joining (the pre-join mute state carries in).
    await clickIfPresent(page, MIC_OFF_TOGGLE);

    if (!joinClicked) {
      try {
        const joinBtn = page.locator(JOIN_SELECTOR).first();
        if ((await joinBtn.isVisible({ timeout: 300 })) && (await joinBtn.isEnabled({ timeout: 300 }))) {
          // An in-org account on a Trusted meeting gets "Join now". "Ask to
          // join" would mean the account is not being recognised as in-org —
          // worth saying immediately rather than after the 150s deadline.
          const cta = (await joinBtn.innerText().catch(() => "")).trim();
          if (/ask to join/i.test(cta)) {
            throw new Error(
              `${label}: green room offers "${cta}", not "Join now" — this session is not being ` +
                "treated as an in-org participant. Re-seed it with npm run rig:signin."
            );
          }
          await joinBtn.click({ timeout: 3_000 });
          joinClicked = true;
          log(`${label}: join clicked ("${cta}")`);
        }
      } catch (err) {
        if (err instanceof Error && err.message.includes("green room offers")) throw err;
        /* otherwise: button went stale mid-attempt — retry next tick */
      }
    }
    await sleep(1_000);
  }
  throw new Error(`${label}: not in call after ${Math.round(deadlineMs / 1000)}s (url: ${page.url()})`);
}

/**
 * Google expires a seeded rig session after ~14 idle days and bounces the
 * Meet navigation to its "Verify it's you" wall (confirm-identifier page,
 * then a password challenge). The seeded volumes are read-only by design, so
 * an aged copy can never refresh itself — instead, clear the wall in-run with
 * the account's break-glass password, exactly like the prod bot's join does
 * (that module was built for the same wall on the bot account
 * incident). Anything beyond confirm+password (2FA, captcha) still fails
 * loudly: the fix for that is a human re-seed via npm run rig:signin.
 */
async function clearWallIfPresent(page: Page, label: string, envVar: string): Promise<void> {
  if (classifySignInStep(page.url()) === null) return; // not on accounts.google.com
  log(`${label}: Google sign-in wall (seeded session lapsed) — clearing with the break-glass password`);
  const password = process.env[envVar] ?? "";
  if (!password) {
    throw new Error(
      `${label}: sign-in wall, and no ${envVar} in the environment — re-seed with: npm run rig:signin ${label}`
    );
  }
  if (!(await clearSignInWall(page, password))) {
    throw new Error(
      `${label}: sign-in wall did not clear (unsupported challenge or rejected password) — ` +
        `re-seed with: npm run rig:signin ${label}`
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
  // smoke mode: rig-a hosts but nobody speaks. Proves the Google-side lane
  // plumbing (CSP bypass, page-tap WebSocket, heartbeat coverage over
  // silence) and needs only rig-a, so it still runs if rig-b is unavailable.
  const modeIdx = process.argv.indexOf("--mode");
  const mode = modeIdx >= 0 ? process.argv[modeIdx + 1] : "full";
  const botReadyFile = join(OUT_DIR, `bot-ready-${run}`);

  const xvfb = startXvfb(DISPLAY, SCREEN);
  const contexts: Array<{ name: string; context: BrowserContext }> = [];
  try {
    await waitForDisplay(DISPLAY);

    // ---- rig-a creates the meeting and STAYS. It is a different account
    // from the bot, so there is no "Switch here" collision and nobody needs
    // to leave; and because it is in-org, the bot joins the Trusted meeting
    // without anyone admitting it. rig-a also keeps the room non-empty, so
    // Meet never auto-ejects a lone participant mid-run.
    const ctxA = await launchPuppetBrowser("rig-a", RIG_A_PROFILE);
    contexts.push({ name: "rig-a", context: ctxA });
    const tabA = await newPuppetPage(ctxA, ["a-main.wav", "a-mono.wav"]);
    log("rig-a browser up");
    await tabA.goto("https://meet.google.com/new", { waitUntil: "domcontentloaded", timeout: 60_000 });
    // /new either redirects into a fresh meeting or — on a lapsed session —
    // bounces to accounts.google.com. Wait for whichever lands, clear the
    // wall if it is the wall, then insist on the meeting URL.
    await tabA.waitForURL((u) => MEETING_URL.test(u.href) || u.hostname === "accounts.google.com", {
      timeout: 60_000,
    });
    await clearWallIfPresent(tabA, "rig-a", "RIG_A_PASSWORD");
    await tabA.waitForURL(MEETING_URL, { timeout: 60_000 });
    await untilInCall(tabA, "rig-a");
    const meetingUrl = tabA.url().split("?")[0];
    console.log(`RIG_URL ${meetingUrl}`);
    console.log("RIG_READY_FOR_BOT");

    // ---- Wait for the canary bot (the orchestrator touches this file on the
    // bot's in_call callback). rig-b joins only AFTER the bot is in, so the
    // lane sees it announced as a fresh CSRC mid-call rather than during the
    // bot's own join storm.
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
      await sleep(2_500); // a lapsed session bounces to the wall client-side — let it land
      await clearWallIfPresent(tabB, "rig-b", "RIG_B_PASSWORD");
      await untilInCall(tabB, "rig-b");
      log(`speakers ready; mics ${JSON.stringify(await micInfo(tabA))} ${JSON.stringify(await micInfo(tabB))}`);
      console.log("RIG_PUPPETS_READY");
    }

    if (mode === "smoke") {
      // Hold the meeting open around the silent bot, then wrap up.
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

    // ---- Scenario. Marks are epoch ms — containers share the host clock.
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

    // Tail: silence > silenceMs closes the last utterance; give STT a head start.
    await sleep(12_000);

    const marksJson = JSON.stringify({ run, epochMs: marks, clipMs: { a: durA, b: durB, mono: durM } });
    await writeFile(join(OUT_DIR, `marks-${run}.json`), marksJson);
    console.log(`RIG_MARKS ${marksJson}`);

    for (const { context } of contexts) await context.close();
    contexts.length = 0;
    log("puppets left the call");
  } catch (err) {
    // Screenshot every page — the only forensics a headless box will ever give us.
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
