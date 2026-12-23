/**
 * Real Meet calls with no operators: signed-in puppet tabs, a bot built from this branch and a callback
 * listener, all containers on `canary-net` (container to host is firewalled).
 * run1: BOT_PARTICIPANT_AUDIO=0, to shake out rig bugs. run2: BOT_PARTICIPANT_AUDIO=1.
 * cd bot-service && pnpm run rig:tier2   (exit 0 is a pass)
 * RIG_TIER2_RUNS=run1,run2  RIG_SKIP_BUILD=1  RIG_REFRESH_PROFILE=1  BOT_GOOGLE_PASSWORD
 * Passwords go to docker as a bare `-e NAME`: never in argv, never on disk, never logged.
 */
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { homedir } from "node:os";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { rigPasswordFromEnv } from "./credentials.js";

const pexec = promisify(execFile);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (msg: string) => console.log(`[rig2] ${msg}`);

const IMAGE = "codefox-bot-canary:tier2";
const NET = "canary-net";
const BOT = "canary-bot";
const PUPPETS = "canary-puppets";
const CALLBACKS = "canary-callbacks";
const BOT_PROFILE_VOLUME = "canary-bot-profile";
const RIG_A_VOLUME = "canary-rig-rig-a-profile";
const RIG_B_VOLUME = "canary-rig-rig-b-profile";
const BOT_API = "http://127.0.0.1:18787";
const STT_URL = "http://rig-stt:9000/v1/audio/transcriptions";
const PROD_SSH = "prod-box";
const PROD_PROFILE_VOLUME = "codefox-recall_bot-profile-master";
const PROD_BOT_CONTAINER = "codefox-recall-bot-service-1";

const SERVICE_DIR = resolve(import.meta.dirname, "..");
const RIG_DIR = join(SERVICE_DIR, "rig");
const OUT_DIR = join(RIG_DIR, "out-tier2");
const CLIPS_DIR = join(OUT_DIR, "clips");
const CALLBACKS_FILE = join(OUT_DIR, "callbacks.jsonl");

// Mutually exclusive words per device, so attribution is asserted on what was said and needs no clock
// alignment.
const A_TEXT =
  "The quick brown fox jumps over the lazy dog while counting one two three four five six seven, " +
  "and the quick brown fox keeps jumping over the lazy dog until the counting reaches ten.";
const B_TEXT =
  "The second speaker recites the alphabet alpha bravo charlie delta echo golf hotel india juliett kilo, " +
  "and the alphabet continues with lima mike november oscar papa quebec romeo sierra tango.";
// Commas only: espeak's comma pause stays under the lane's 700ms silence threshold, so it arrives as one
// utterance and must split at the 28s cap.
const MONO_TEXT =
  "The long monologue begins with a thunderstorm rolling across the valley, then sunshine breaks through " +
  "the clouds while the river keeps rising slowly, the farmers watch the weather from the old wooden bridge, " +
  "the wind turns warm and carries the smell of rain over the fields, the clouds drift apart one by one as " +
  "the afternoon stretches on, the light settles into gold across the hillside and the herons return to the " +
  "shallow water, the storm fades into a distant rumble beyond the mountains, and at the very end of this " +
  "long report a bright rainbow appears over the valley";
const A_WORDS = /quick brown|lazy dog|jumps over/i;
const B_WORDS = /alpha|bravo|charlie|delta|november|oscar|tango/i;
const MONO_WORDS = /thunderstorm|rainbow|valley|hillside|herons|monologue/i;
// meet:<space-code>:device:spaces/<space>/devices/<n>. The middle part is Meet's space code, not a number.
const SPEAKER_ID_SHAPE = /^meet:[\w-]+:device:/;

interface Verdict {
  name: string;
  pass: boolean;
  detail: string;
}
interface Segment {
  id?: string;
  t: number;
  speaker: string;
  speakerId?: string;
  text: string;
}
interface CallbackEntry {
  receivedAt: number;
  body: {
    type?: string;
    botId?: string;
    status?: string;
    reason?: string;
    segment?: Segment;
  };
}

async function docker(args: string[], env?: Record<string, string>): Promise<string> {
  const { stdout } = await pexec("docker", args, {
    maxBuffer: 64 * 1024 * 1024,
    ...(env ? { env: { ...process.env, ...env } } : {}),
  });
  return stdout.trim();
}

async function dockerOk(args: string[]): Promise<boolean> {
  try {
    await docker(args);
    return true;
  } catch {
    return false;
  }
}

async function pipeline(cmd: string): Promise<void> {
  await pexec("bash", ["-c", cmd], { maxBuffer: 64 * 1024 * 1024 });
}

async function speechWav(name: string, text: string, voice: string): Promise<void> {
  const out = join(CLIPS_DIR, `${name}.wav`);
  if (existsSync(out)) return;
  const raw = join(CLIPS_DIR, `${name}-raw.wav`);
  await pexec("espeak-ng", ["-v", voice, "-s", "150", "-w", raw, text]);
  // 48k mono, the rate the page tap captures at.
  await pexec("ffmpeg", ["-loglevel", "error", "-i", raw, "-ar", "48000", "-ac", "1", "-y", out]);
  await rm(raw, { force: true });
  const bytes = (await readFile(out)).length;
  log(`clip ${name}.wav ≈ ${Math.round((bytes - 44) / 2 / 48_000)}s`);
}

async function buildImage(): Promise<void> {
  if (process.env.RIG_SKIP_BUILD === "1") {
    log(`skipping image build (RIG_SKIP_BUILD=1) — using existing ${IMAGE}`);
    return;
  }
  log(`building ${IMAGE} from ${SERVICE_DIR} …`);
  await new Promise<void>((resolvePromise, reject) => {
    const p = spawn("docker", ["build", "-t", IMAGE, SERVICE_DIR], { stdio: ["ignore", "pipe", "pipe"] });
    let tail = "";
    const keepTail = (chunk: Buffer) => {
      tail = (tail + chunk.toString()).slice(-4000);
    };
    p.stdout.on("data", keepTail);
    p.stderr.on("data", keepTail);
    p.on("close", (code) =>
      code === 0 ? resolvePromise() : reject(new Error(`docker build exited ${code}:\n${tail}`))
    );
  });
  log("image built");
}

async function ensureNetwork(): Promise<void> {
  await dockerOk(["network", "create", NET]); // exists → harmless failure
  const nets = await docker(["inspect", "rig-stt", "--format", "{{json .NetworkSettings.Networks}}"]);
  if (!nets.includes(`"${NET}"`)) {
    await docker(["network", "connect", NET, "rig-stt"]);
    log(`connected rig-stt to ${NET}`);
  }
}

async function startCallbacksListener(): Promise<void> {
  await dockerOk(["rm", "-f", CALLBACKS]);
  await docker([
    "run", "-d", "--name", CALLBACKS, "--network", NET,
    "-v", `${RIG_DIR}:/app/rig:ro`, "-v", `${OUT_DIR}:/app/rig-out`,
    "--entrypoint", "node", IMAGE, "/app/rig/tier2-callback-listener.cjs",
  ]);
  log("callback listener up");
}

async function startPuppets(): Promise<void> {
  await dockerOk(["rm", "-f", PUPPETS]);
  await docker([
    "run", "-d", "--name", PUPPETS, "--network", NET, "--shm-size=2g",
    "-v", `${RIG_DIR}:/app/rig:ro`, "-v", `${OUT_DIR}:/app/rig-out`,
    // Read-only, and copied by the driver before opening: a crashed run must never corrupt a seeded profile, which
    // costs a human phone verification to make again.
    "-v", `${RIG_A_VOLUME}:/app/rig-a-profile:ro`,
    "-v", `${RIG_B_VOLUME}:/app/rig-b-profile:ro`,
    "--entrypoint", "sh", IMAGE, "-c", "mkdir -p /app/profile && exec sleep infinity",
  ]);
  log("puppet container up");
}

/** Smoke needs neither account. */
async function assertRigAccountsSeeded(runs: string[]): Promise<void> {
  if (runs.every((r) => r === "smoke")) return;
  for (const [vol, account] of [[RIG_A_VOLUME, "rig-a"], [RIG_B_VOLUME, "rig-b"]] as const) {
    const ok = await dockerOk(["run", "--rm", "-v", `${vol}:/p:ro`, "alpine", "test", "-f", "/p/.signed-in"]);
    if (!ok) {
      throw new Error(
        `${account} has no signed-in session (volume ${vol}). Run: pnpm run rig:signin ${account} — ` +
          "and expect Google to demand a one-time human phone verification, which the script explains."
      );
    }
    log(`${account}: signed-in session present`);
  }
}

async function seedPuppetProfile(): Promise<void> {
  const seeded = await dockerOk(["exec", PUPPETS, "test", "-f", "/app/profile/.signed-in"]);
  if (seeded && process.env.RIG_REFRESH_PROFILE !== "1") {
    log("puppet profile already signed in (RIG_REFRESH_PROFILE=1 to re-stream)");
    return;
  }
  log("streaming signed-in profile from prod master (ssh) …");
  await pipeline(
    `ssh ${PROD_SSH} "docker run --rm -v ${PROD_PROFILE_VOLUME}:/p:ro alpine tar czf - -C /p ." | ` +
      `docker exec -i ${PUPPETS} sh -c "find /app/profile -mindepth 1 -delete 2>/dev/null; tar xzf - -C /app/profile"`
  );
  const ok = await dockerOk(["exec", PUPPETS, "test", "-f", "/app/profile/.signed-in"]);
  if (!ok) throw new Error("profile streamed but /app/profile/.signed-in is absent — sign-in state missing");
  log("puppet profile seeded");
}

async function seedBotProfile(): Promise<void> {
  const seeded = await dockerOk(["exec", BOT, "test", "-f", "/app/profile/.signed-in"]);
  if (seeded) return;
  log("seeding canary-bot profile from the puppet copy …");
  await pipeline(
    `docker exec ${PUPPETS} tar czf - -C /app/profile . | ` +
      `docker exec -i ${BOT} sh -c "find /app/profile -mindepth 1 -delete 2>/dev/null; tar xzf - -C /app/profile"`
  );
  const ok = await dockerOk(["exec", BOT, "test", "-f", "/app/profile/.signed-in"]);
  if (!ok) throw new Error("canary-bot profile seed failed — .signed-in absent after copy");
}

/** Never log anything derived from the value. */
async function fetchGooglePassword(): Promise<string> {
  if (process.env.BOT_GOOGLE_PASSWORD) {
    log("using BOT_GOOGLE_PASSWORD from the local environment");
    return process.env.BOT_GOOGLE_PASSWORD;
  }
  try {
    const { stdout } = await pexec("ssh", [
      PROD_SSH, "docker", "exec", PROD_BOT_CONTAINER, "printenv", "BOT_GOOGLE_PASSWORD",
    ]);
    const pw = stdout.trim();
    log(pw ? "break-glass password sourced from prod container env" : "prod container has no BOT_GOOGLE_PASSWORD");
    return pw;
  } catch {
    log("could not source BOT_GOOGLE_PASSWORD from prod — a sign-in wall would fail the join loudly");
    return "";
  }
}

/**
 * Google expires a seeded session after about 14 idle days; with the password the driver clears its "Verify
 * it's you" wall. Missing credentials are allowed: a wall then stops the run with the re-seed instruction.
 */
async function readRigPasswords(): Promise<{ a: string; b: string }> {
  const read = async (account: string): Promise<string> => {
    const file = join(homedir(), ".config", "codefox-rig", `${account}.env`);
    const pw = rigPasswordFromEnv(await readFile(file, "utf8").catch(() => ""), account);
    log(
      pw
        ? `${account}: break-glass password sourced from the host credential store`
        : `${account}: no break-glass password (${file}) — a lapsed session would abort the run`
    );
    return pw;
  };
  return { a: await read("rig-a"), b: await read("rig-b") };
}

async function startBot(secret: string, googlePassword: string, participantAudio: boolean): Promise<void> {
  await dockerOk(["rm", "-f", BOT]);
  const env: Record<string, string> = {
    BOT_SERVICE_SECRET: secret,
    BOT_GOOGLE_PASSWORD: googlePassword,
    BOT_PROTO_IDENTITY: "1",
    BOT_PARTICIPANT_AUDIO: participantAudio ? "1" : "0",
    STT_PROVIDER: "http",
    STT_HTTP_URL: STT_URL,
    BOT_LEAVE_WHEN_ALONE_SEC: "900", // Every participant shares one display name, so "alone" must never fire mid-scenario.
  };
  const args = ["run", "-d", "--name", BOT, "--network", NET, "--shm-size=1g",
    "-p", "127.0.0.1:18787:8787", "-v", `${BOT_PROFILE_VOLUME}:/app/profile`];
  for (const name of Object.keys(env)) args.push("-e", name); // Bare -e: the value comes from our environment, never argv.
  args.push(IMAGE);
  await docker(args, env);

  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      const resp = await fetch(`${BOT_API}/health`, { signal: AbortSignal.timeout(2_000) });
      // HTTP 200 is not enough: `ok` in the body depends on a working PulseAudio.
      if (resp.ok && ((await resp.json()) as { ok?: boolean }).ok === true) break;
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) throw new Error("canary-bot /health never came up");
    await sleep(1_000);
  }
  log(`canary-bot up (BOT_PARTICIPANT_AUDIO=${participantAudio ? 1 : 0})`);
}

async function readCallbacks(botId: string): Promise<CallbackEntry[]> {
  const raw = await readFile(CALLBACKS_FILE, "utf8").catch(() => "");
  const entries: CallbackEntry[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line) as CallbackEntry;
      if (entry.body?.botId === botId) entries.push(entry);
    } catch {
      /* A partial line mid-write: the next poll gets it. */
    }
  }
  return entries;
}

async function waitForStatus(botId: string, wanted: string[], timeoutMs: number): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const entries = await readCallbacks(botId);
    for (const e of entries) {
      if (e.body.type === "status" && e.body.status && wanted.includes(e.body.status)) return e.body.status;
      if (e.body.type === "status" && e.body.status === "failed") {
        throw new Error(`bot reported failed: ${e.body.reason ?? "(no reason)"}`);
      }
    }
    if (Date.now() > deadline) throw new Error(`bot never reached ${wanted.join("/")} within ${timeoutMs / 1000}s`);
    await sleep(2_000);
  }
}

async function waitForLogLine(pattern: RegExp, timeoutMs: number): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const logs = await docker(["logs", BOT]);
    const m = logs.match(pattern);
    if (m) return logs;
    if (Date.now() > deadline) throw new Error(`canary-bot logs never matched ${pattern}`);
    await sleep(2_000);
  }
}

interface DriverHandle {
  urlPromise: Promise<string>;
  readyPromise: Promise<void>;
  /** Resolves with the exit code and never rejects. */
  exit: Promise<number | null>;
  proc: ChildProcess;
}

function startDriver(run: string, mode: "full" | "smoke", rigPasswords: { a: string; b: string }): DriverHandle {
  // Bare -e: the value comes from our environment, never argv.
  const proc = spawn(
    "docker",
    [
      "exec", "-e", "RIG_A_PASSWORD", "-e", "RIG_B_PASSWORD", PUPPETS,
      "node_modules/.bin/tsx", "/app/rig/tier2-puppet-driver.ts", "--run", run, "--mode", mode,
    ],
    { env: { ...process.env, RIG_A_PASSWORD: rigPasswords.a, RIG_B_PASSWORD: rigPasswords.b } }
  );
  let resolveUrl!: (u: string) => void;
  let rejectUrl!: (e: Error) => void;
  const urlPromise = new Promise<string>((res, rej) => {
    resolveUrl = res;
    rejectUrl = rej;
  });
  urlPromise.catch(() => {});
  let resolveReady!: () => void;
  const readyPromise = new Promise<void>((res) => {
    resolveReady = res;
  });
  let buffer = "";
  proc.stdout.on("data", (chunk: Buffer) => {
    buffer += chunk.toString();
    let idx;
    while ((idx = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, idx).trimEnd();
      buffer = buffer.slice(idx + 1);
      if (!line) continue;
      console.log(line.startsWith("[driver]") || line.startsWith("RIG_") ? line : `[driver] ${line}`);
      if (line.startsWith("RIG_URL ")) resolveUrl(line.slice("RIG_URL ".length).trim());
      if (line.startsWith("RIG_READY_FOR_BOT")) resolveReady();
    }
  });
  proc.stderr.on("data", (chunk: Buffer) => process.stderr.write(chunk));
  const exit = new Promise<number | null>((res) => {
    proc.on("close", (code) => {
      rejectUrl(new Error("driver exited before creating the meeting"));
      res(code);
    });
  });
  return { urlPromise, readyPromise, exit, proc };
}

async function unlessDriverExits<T>(driver: DriverHandle, step: Promise<T>): Promise<T> {
  return Promise.race([
    step,
    driver.exit.then((code) => {
      throw new Error(`puppet driver exited ${code} mid-run`);
    }),
  ]);
}

function modalSpeakerId(segs: Segment[]): string {
  const counts = new Map<string, number>();
  for (const s of segs) {
    if (!s.speakerId) continue;
    counts.set(s.speakerId, (counts.get(s.speakerId) ?? 0) + 1);
  }
  let best = "";
  let bestN = 0;
  for (const [id, n] of counts) {
    if (n > bestN) {
      best = id;
      bestN = n;
    }
  }
  return best;
}

function extractJsonAfter(logs: string, marker: string): Record<string, unknown> | null {
  const at = logs.lastIndexOf(marker);
  if (at < 0) return null;
  const start = logs.indexOf("{", at);
  if (start < 0) return null;
  let depth = 0;
  for (let i = start; i < logs.length; i++) {
    if (logs[i] === "{") depth += 1;
    else if (logs[i] === "}") {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(logs.slice(start, i + 1)) as Record<string, unknown>;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

/**
 * Keyed on devices, not words: whisper renders short overlapping fragments too loosely to be the main
 * evidence.
 */
function identityVerdicts(segs: Segment[], lane: string, corroborateOver?: Segment[]): Verdict[] {
  const byDevice = new Map<string, Segment[]>();
  for (const seg of segs) {
    if (!seg.speakerId) continue;
    const list = byDevice.get(seg.speakerId) ?? [];
    list.push(seg);
    byDevice.set(seg.speakerId, list);
  }
  const devices = [...byDevice.keys()];
  const labels = devices.map((d) => byDevice.get(d)![0].speaker ?? "");
  const shapesOk = devices.every((d) => SPEAKER_ID_SHAPE.test(d));
  const sameLabel = labels.length >= 2 && labels.every((l) => l !== "" && l === labels[0]);
  // Over the whole transcript when asked: the lane's own fragments are too loose to match.
  const text = (corroborateOver ?? segs).map((s) => s.text).join(" ");

  return [
    {
      name: `${lane}: both rig accounts produced attributed audio`,
      pass: devices.length >= 2,
      detail: `${devices.length} device(s): ${devices.map((d) => d.split("/").pop()).join(", ")}`,
    },
    {
      name: `${lane}: same display name, DISTINCT device speakerIds`,
      pass: devices.length >= 2 && shapesOk && sameLabel,
      detail: `labels ${JSON.stringify(labels)}, id shape ${shapesOk ? "ok" : "UNEXPECTED"}`,
    },
    {
      name: `${lane}: both scripts recognisable in the transcript`,
      pass: A_WORDS.test(text) && B_WORDS.test(text),
      detail: `fox-phrase ${A_WORDS.test(text) ? "present" : "MISSING"}, alphabet ${B_WORDS.test(text) ? "present" : "MISSING"}`,
    },
  ];
}

function verdictRun1(segs: Segment[], logs: string): Verdict[] {
  const uIds = segs.filter((s) => /^u\d+$/.test(s.id ?? ""));
  const proto = extractJsonAfter(logs, "proto-identity {");
  const verdicts = identityVerdicts(segs, "main-equivalent");
  verdicts.push(
    {
      name: "main-equivalent: chunk-path ids only (lane off)",
      pass: uIds.length === 0 && segs.every((s) => !s.id || /^c\d+/.test(s.id)),
      detail: `${segs.length} segment(s), ${uIds.length} u-id(s) — flag-off run must stay on the mixed path`,
    },
    {
      name: "main-equivalent: long monologue survived the mixed path",
      pass: segs.some((s) => MONO_WORDS.test(s.text)),
      detail: "monologue words present in the transcript",
    },
    {
      name: "main-equivalent: proto roster announced the puppet devices",
      pass: Number(proto?.announcedStreams ?? 0) >= 2,
      detail: `proto-identity ${JSON.stringify(proto ?? "(line not found)")}`,
    }
  );
  return verdicts;
}

function verdictRun2(segs: Segment[], logs: string): Verdict[] {
  const uSegs = segs.filter((s) => /^u\d+$/.test(s.id ?? ""));
  const aId = modalSpeakerId(uSegs.filter((s) => MONO_WORDS.test(s.text)));
  const lane = extractJsonAfter(logs, "participant-audio {");
  const allText = segs.map((s) => s.text).join(" ");
  const skipMatch = logs.match(/\[transcribe\] (\d+) chunk\(s\) skipped — covered by the participant-audio lane/);
  const skipped = skipMatch ? Number(skipMatch[1]) : 0;

  // Two devices heard within seconds of each other. Keyed on speakerId, not on words, for the reason above.
  const byDevice = new Map<string, Segment[]>();
  for (const seg of uSegs) {
    if (!seg.speakerId) continue;
    const list = byDevice.get(seg.speakerId) ?? [];
    list.push(seg);
    byDevice.set(seg.speakerId, list);
  }
  let crosstalk: { a: Segment; b: Segment } | null = null;
  const devices = [...byDevice.keys()];
  for (let i = 0; i < devices.length; i += 1) {
    for (let j = i + 1; j < devices.length; j += 1) {
      for (const a of byDevice.get(devices[i])!) {
        for (const b of byDevice.get(devices[j])!) {
          if (Math.abs(a.t - b.t) <= 4) crosstalk = { a, b };
        }
      }
    }
  }

  const monoU = uSegs
    .filter((s) => s.speakerId === aId && MONO_WORDS.test(s.text))
    .sort((x, y) => x.t - y.t);
  const monoGap = monoU.length >= 2 ? monoU[1].t - monoU[0].t : NaN;

  const verdicts = identityVerdicts(uSegs, "participant-audio", segs);
  verdicts.push(
    {
      name: "participant-audio: u-segment ids on the lane path",
      pass: uSegs.length >= 4,
      detail: `${uSegs.length} u-segment(s) of ${segs.length} total`,
    },
    {
      name: "participant-audio: crosstalk separated (the Phase 3 claim)",
      pass: crosstalk !== null,
      detail: crosstalk
        ? `two devices overlap: ${crosstalk.a.speakerId?.split("/").pop()}@${crosstalk.a.t.toFixed(1)}s vs ` +
          `${crosstalk.b.speakerId?.split("/").pop()}@${crosstalk.b.t.toFixed(1)}s`
        : `no two-device utterance pair within 4s across ${byDevice.size} device(s): ` +
          [...byDevice.entries()].map(([d, l]) => `${d.split("/").pop()}@[${l.map((x) => x.t.toFixed(0)).join(",")}]`).join(" "),
    },
    {
      // Meet carries a solo monologue on the bridge, so the lane usually adds nothing here; asserted only if it did.
      name: "participant-audio: any lane monologue segments split at the ~28s cap",
      pass: monoU.length < 2 || (monoGap >= 24 && monoGap <= 32),
      detail: `${monoU.length} lane monologue segment(s)${monoU.length >= 2 ? `, first gap ${monoGap.toFixed(1)}s` : " (carried by the mixed path, as expected)"}`,
    },
    {
      // unroutableSeconds is expected to be large: Meet carries solo speech on the bridge, which must keep poisoning
      // so the mixed path keeps those windows.
      name: "participant-audio: lane healthy (routing, STT, delivery)",
      pass:
        Number(lane?.framesRouted ?? 0) > 0 &&
        Number(lane?.sttFailures ?? -1) === 0 &&
        Number(lane?.emitFailures ?? -1) === 0 &&
        Number(lane?.utteranceOverflow ?? -1) === 0,
      detail:
        `framesRouted=${lane?.framesRouted} sttFailures=${lane?.sttFailures} ` +
        `emitFailures=${lane?.emitFailures} overflow=${lane?.utteranceOverflow} ` +
        `(unroutableSeconds=${lane?.unroutableSeconds}, expected non-zero)`,
    },
    {
      // The criterion that matters: solo passages can vanish from the transcript while every other number looks
      // healthy.
      name: "participant-audio: transcript COMPLETE (nothing lost to a skipped window)",
      pass: A_WORDS.test(allText) && B_WORDS.test(allText) && /rainbow/i.test(allText),
      detail:
        `fox ${A_WORDS.test(allText) ? "ok" : "MISSING"}, ` +
        `alphabet ${B_WORDS.test(allText) ? "ok" : "MISSING"}, ` +
        `monologue tail ${/rainbow/i.test(allText) ? "ok" : "MISSING"} ` +
        `(${skipped} chunk(s) skipped)`,
    },
    {
      // Exactly one unresolved source is Meet's bridge; more would mean real participants are not heard.
      name: "participant-audio: only ONE unresolved source carries speech (the bridge)",
      pass:
        Object.values((lane?.dropCensus as Record<string, { loud: number }>) ?? {}).filter((v) => v.loud > 0)
          .length <= 1,
      detail: `dropCensus ${JSON.stringify(lane?.dropCensus ?? {})} — silent strays are noise, a second LOUD source would mean someone unheard`,
    }
  );
  return verdicts;
}

/**
 * A silent solo call, which proves only the lane's plumbing: the page tap's WebSocket under Meet's CSP,
 * heartbeats, and a clean teardown.
 */
function verdictSmoke(segs: Segment[], logs: string): Verdict[] {
  const lane = extractJsonAfter(logs, "participant-audio {");
  const skipMatch = logs.match(/\[transcribe\] (\d+) chunk\(s\) skipped — covered by the participant-audio lane/);
  const skipped = skipMatch ? Number(skipMatch[1]) : 0;
  return [
    {
      name: "smoke: lane ran and tore down (diagnostics line present)",
      pass: lane !== null,
      detail: `participant-audio ${JSON.stringify(lane ?? "(line not found)")}`,
    },
    {
      name: "smoke: page tap connected and heartbeats pumped (CSP bypass works)",
      pass: Number(lane?.heartbeats ?? 0) >= 60,
      detail: `${lane?.heartbeats ?? 0} heartbeat(s) over ~90s of solo call`,
    },
    {
      name: "smoke: silence stayed clean (no unroutable audio, no failures)",
      pass:
        Number(lane?.unroutableSeconds ?? -1) === 0 &&
        Number(lane?.sttFailures ?? -1) === 0 &&
        Number(lane?.emitFailures ?? -1) === 0,
      detail: `unroutableSeconds=${lane?.unroutableSeconds} sttFailures=${lane?.sttFailures} emitFailures=${lane?.emitFailures}`,
    },
    {
      name: "smoke: chunk loop skipped covered silent windows",
      pass: skipped >= 2,
      detail: `${skipped} chunk(s) skipped, ${segs.length} segment(s) emitted`,
    },
  ];
}

async function executeRun(
  run: string,
  secret: string,
  googlePassword: string,
  rigPasswords: { a: string; b: string }
): Promise<Verdict[]> {
  const participantAudio = run === "run2" || run === "smoke";
  log(`===== ${run} (BOT_PARTICIPANT_AUDIO=${participantAudio ? 1 : 0}) =====`);
  await rm(join(OUT_DIR, `bot-ready-${run}`), { force: true });
  await rm(join(OUT_DIR, `marks-${run}.json`), { force: true });

  await startBot(secret, googlePassword, participantAudio);
  await seedBotProfile();

  const driver = startDriver(run, run === "smoke" ? "smoke" : "full", rigPasswords);
  let botId = "";
  let endedCleanly = false;
  try {
    const meetingUrl = await driver.urlPromise;
    log(`meeting created: ${meetingUrl} — waiting for rig-a to settle in it`);
    // The bot's account must be absent from the call before dispatch, or its green room only offers "Switch here".
    await unlessDriverExits(driver, driver.readyPromise);
    log("dispatching the canary bot");

    const resp = await fetch(`${BOT_API}/bots`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-bot-secret": secret },
      body: JSON.stringify({
        meetingUrl,
        meetingId: `tier2-${run}`,
        botName: "Arctic Notetaker",
        callbackUrl: "http://canary-callbacks:8788/callback",
      }),
    });
    if (resp.status !== 201) throw new Error(`dispatch failed: ${resp.status} ${await resp.text()}`);
    botId = ((await resp.json()) as { id: string }).id;
    log(`dispatched ${botId}`);

    await unlessDriverExits(driver, waitForStatus(botId, ["in_call", "recording"], 240_000));
    await writeFile(join(OUT_DIR, `bot-ready-${run}`), "ok");
    log("bot in call — scenario running");

    const exitCode = await Promise.race([
      driver.exit,
      sleep(10 * 60_000).then(() => {
        throw new Error("puppet driver timed out");
      }),
    ]);
    if (exitCode !== 0) throw new Error(`puppet driver exited ${exitCode}`);
    log("scenario complete — settling, then ending the call");

    await sleep(15_000);
    await fetch(`${BOT_API}/bots/${botId}`, { method: "DELETE", headers: { "x-bot-secret": secret } });
    endedCleanly = true;

    // This line existing is what says the worker fully unwound.
    const marker = participantAudio ? /participant-audio \{/ : /proto-identity \{/;
    await waitForLogLine(marker, 120_000);
    await sleep(5_000);
    const logs = await docker(["logs", BOT]);

    const segs = (await readCallbacks(botId))
      .filter((e) => e.body.type === "transcript" && e.body.segment)
      .map((e) => e.body.segment as Segment);
    log(`${segs.length} transcript segment(s) collected`);
    for (const s of segs) {
      log(`  ${s.id ?? "?"} t=${s.t.toFixed(1)} ${s.speakerId?.slice(0, 28) ?? "-"} :: ${s.text.slice(0, 80)}`);
    }

    if (run === "smoke") return verdictSmoke(segs, logs);
    return run === "run2" ? verdictRun2(segs, logs) : verdictRun1(segs, logs);
  } catch (err) {
    // Never leave a bot in the meeting behind a failed run.
    if (botId && !endedCleanly) {
      await fetch(`${BOT_API}/bots/${botId}`, { method: "DELETE", headers: { "x-bot-secret": secret } }).catch(
        () => {}
      );
    }
    throw err;
  } finally {
    driver.proc.kill("SIGTERM");
    const logs = await docker(["logs", BOT]).catch(() => "");
    if (logs) await writeFile(join(OUT_DIR, `bot-logs-${run}.txt`), logs).catch(() => {});
  }
}


async function main(): Promise<void> {
  const runs = (process.env.RIG_TIER2_RUNS || "run1,run2").split(",").map((r) => r.trim());
  await mkdir(CLIPS_DIR, { recursive: true });

  await speechWav("a-main", A_TEXT, "en-us");
  await speechWav("b-main", B_TEXT, "en-gb");
  await speechWav("a-mono", MONO_TEXT, "en-us");

  await buildImage();
  await ensureNetwork();
  await startCallbacksListener();
  await startPuppets();
  await seedPuppetProfile();
  await assertRigAccountsSeeded(runs);

  const googlePassword = await fetchGooglePassword();
  const rigPasswords = await readRigPasswords();
  const secret = randomBytes(24).toString("hex");

  const all: Verdict[] = [];
  let failedRun = false;
  for (const run of runs) {
    try {
      const verdicts = await executeRun(run, secret, googlePassword, rigPasswords);
      all.push(...verdicts);
      if (verdicts.some((v) => !v.pass)) failedRun = true;
    } catch (err) {
      log(`${run} ABORTED: ${err instanceof Error ? err.message : err}`);
      all.push({ name: `${run} completed`, pass: false, detail: String(err instanceof Error ? err.message : err) });
      failedRun = true;
    }
    if (failedRun) {
      // run2 means something only on a rig run1 already proved.
      if (run !== runs[runs.length - 1]) log("skipping later runs — fix this run first");
      break;
    }
  }

  console.log("");
  let failed = 0;
  for (const v of all) {
    console.log(`[rig2] ${v.pass ? "PASS" : "FAIL"} — ${v.name}: ${v.detail}`);
    if (!v.pass) failed += 1;
  }
  console.log(
    failed === 0 && !failedRun
      ? `[rig2] VERDICT: PASS (${all.length} checks)`
      : `[rig2] VERDICT: FAIL (${failed}/${all.length} checks failed)`
  );
  process.exit(failed === 0 && !failedRun ? 0 : 1);
}

main().catch((err) => {
  console.error("[rig2] fatal:", err);
  process.exit(2);
});
