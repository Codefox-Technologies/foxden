import "server-only";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/**
 * The deterministic brand moment: one pass of ffmpeg over two images, producing
 * a short, silent, VP9-in-WebM clip the Arctic camera tile can play.
 *
 * ## What it makes, and why that shape
 *
 * The clip opens on the shipped Arctic card, veils it, brings the client's own
 * mark up in the middle with a hairline of their own accent under it, holds,
 * and takes all of that back off — ending on the untouched card it started on.
 *
 * That choreography is a BRAND-CANON decision, not an aesthetic one.
 * The brand's motion-illustration ruling holds that a
 * generated frame is never a mark and never a resting state: the span between
 * two shipped endpoint cards may be illustration, but every state the tile comes
 * to REST in is a shipped render. So the client's logo is composited
 * TRANSIENTLY, over a card that is still underneath it, and the clip's own first
 * and last frames are that card unmodified. A held co-branded card would be a
 * new resting state and is not currently authorised — that needs an explicit
 * founder ruling recorded in `packages/brand`, not a quiet change here.
 *
 * The client's mark is also COMPOSITED, never redrawn: the exact bytes they
 * publish, scaled and placed, so nothing in this pipeline can invent a version
 * of someone else's logo.
 *
 * ## What it deliberately is not
 *
 * No audio, at any stage — `-an` is on the encode itself rather than trusted to
 * the inputs, because the bot is a recorder in other people's meetings and must
 * never emit a sound. No text, no people, no speech, no quote: the clip carries
 * two marks and a colour, and nothing that could read as a claim about the
 * client or an endorsement from them.
 *
 * ## Why ffmpeg and not an image library
 *
 * The encode has to happen regardless — VP9-in-WebM is not optional (the bot
 * runs Playwright's Chromium, which has no proprietary codecs; an H.264 cut
 * shipped dead and silent).
 * Given ffmpeg is therefore in the image, doing the compositing in the same
 * filter graph is one dependency instead of two and one pass instead of two.
 */

/** Tile-native, exactly like the shipped cards — no rescale anywhere. */
export const COMPOSE_WIDTH = 1280;
export const COMPOSE_HEIGHT = 720;
/** Inside the four-to-six-second register the design calls for. */
export const COMPOSE_SECONDS = 5;
export const COMPOSE_FPS = 24;

/**
 * The server-owned motion template, versioned so a stored artifact can always
 * say which choreography produced it. Bump it whenever the filter graph below
 * changes in a way a viewer would notice.
 */
export const BRAND_MOMENT_TEMPLATE_VERSION = "veil-reveal-1";

/** The most a source logo may weigh. Generous for a mark, small for an upload. */
export const MAX_SOURCE_IMAGE_BYTES = 8 * 1024 * 1024;
/** The most a composed clip may weigh before we refuse to hold or ship it. */
export const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
/** A runaway encode must not hold a request (or a container) open. */
export const COMPOSE_TIMEOUT_MS = 90_000;

export type ComposeErrorCode =
  | "empty"
  | "too_large"
  | "unsupported_type"
  | "svg_unsupported"
  | "bad_accent"
  | "encode_failed"
  | "probe_failed"
  | "output_rejected"
  | "output_too_large";

export interface ProbeResult {
  durationMs: number;
  width: number;
  height: number;
  codec: string;
  hasAudio: boolean;
}

export type ComposeResult =
  | { ok: true; bytes: Buffer; media: ProbeResult; templateVersion: string }
  | { ok: false; code: ComposeErrorCode };

/**
 * Is this something the encoder can decode as a still image?
 *
 * Magic bytes, not the filename and not a declared content type — the caller's
 * label is a claim, and this is the check. The allowlist is short on purpose:
 * these are the three raster formats a brand actually publishes a mark in.
 */
export function validateSourceImage(
  bytes: Uint8Array,
): { ok: true } | { ok: false; code: ComposeErrorCode } {
  if (bytes.length === 0) return { ok: false, code: "empty" };
  if (bytes.length > MAX_SOURCE_IMAGE_BYTES) return { ok: false, code: "too_large" };

  const b = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.length, 64));
  const png = b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const jpeg = b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
  const webp = b.subarray(0, 4).toString("latin1") === "RIFF" &&
    b.subarray(8, 12).toString("latin1") === "WEBP";
  if (png || jpeg || webp) return { ok: true };

  // Named separately from "unsupported" because it is the format a brand kit is
  // most likely to hand us, and a bare "unsupported" would read as a bug. An
  // SVG is a DOCUMENT — scripts, external references, entity expansion — and
  // rasterising one safely is a decision with its own dependencies and its own
  // threat model. Refusing it honestly here is not a gap; it is that decision
  // not having been made yet (see Phase 2 in the brand-moment plan).
  const head = b.subarray(0, 64).toString("latin1").trimStart().toLowerCase();
  if (head.startsWith("<svg") || head.startsWith("<?xml")) {
    return { ok: false, code: "svg_unsupported" };
  }
  return { ok: false, code: "unsupported_type" };
}

/**
 * `#rrggbb`, lower-cased, or null.
 *
 * Every character that reaches an ffmpeg argument from outside comes through
 * here. Not because the arguments are shell-interpreted — execFile takes an
 * argv array, so they are not — but because an ffmpeg FILTER GRAPH has its own
 * syntax, where a stray `,` or `[` is a parser injection into a language we
 * built the rest of. A closed six-hex-digit shape has no expressive room at all.
 */
export function normalizeAccent(raw: string): string | null {
  const hex = raw.trim().replace(/^#/, "").toLowerCase();
  return /^[0-9a-f]{6}$/.test(hex) ? `#${hex}` : null;
}

/**
 * The filter graph and the encode, as an argv array.
 *
 * Split out from the running so it can be read and pinned by a test: the two
 * properties that matter most here — silent, and VP9 — are single flags that a
 * refactor could drop without anything else noticing until a meeting.
 */
export function buildComposeArgs(opts: {
  cardPath: string;
  logoPath: string;
  accent: string;
  outPath: string;
}): string[] {
  const ink = "0x15130E"; // --brand-den-ground-dark, the tile's own floor
  const accent = `0x${opts.accent.replace("#", "")}`;
  const d = COMPOSE_SECONDS;

  // The choreography, in one graph:
  //   0.0–0.8  the shipped card, untouched
  //   0.8–1.4  a den-ink veil rises to 92% — the Arctic stack recedes, but the
  //            card is still THERE underneath, never replaced
  //   1.2–1.9  the client's mark fades up, centred, at its own aspect ratio
  //   1.6–3.4  held
  //   3.4–4.2  everything the client brought fades back off
  //   4.2–5.0  the shipped card again, untouched — where the tile takes over
  const filter = [
    `[0:v]scale=${COMPOSE_WIDTH}:${COMPOSE_HEIGHT},format=rgba[bg]`,
    // The veil is generated, not an asset: it is a colour, and its whole job is
    // to let the card recede without leaving.
    `color=c=${ink}:s=${COMPOSE_WIDTH}x${COMPOSE_HEIGHT}:r=${COMPOSE_FPS}:d=${d},format=rgba,` +
      `fade=t=in:st=0.8:d=0.6:alpha=1,fade=t=out:st=3.4:d=0.8:alpha=1,` +
      `colorchannelmixer=aa=0.92[veil]`,
    // `decrease` + no padding: the mark keeps its own proportions. A logo is the
    // one thing in this pipeline that may not be reshaped.
    `[1:v]scale=520:300:force_original_aspect_ratio=decrease,format=rgba,` +
      `fade=t=in:st=1.2:d=0.7:alpha=1,fade=t=out:st=3.4:d=0.8:alpha=1[mark]`,
    // A hairline of the client's own accent, the width of a signature rather
    // than a banner.
    `color=c=${accent}:s=200x2:r=${COMPOSE_FPS}:d=${d},format=rgba,` +
      `fade=t=in:st=1.5:d=0.6:alpha=1,fade=t=out:st=3.4:d=0.8:alpha=1[rule]`,
    `[bg][veil]overlay=0:0:format=auto[veiled]`,
    `[veiled][mark]overlay=(W-w)/2:(H-h)/2-24:format=auto[marked]`,
    `[marked][rule]overlay=(W-w)/2:${Math.round(COMPOSE_HEIGHT / 2) + 128}:format=auto,` +
      `format=yuv420p[v]`,
  ].join(";");

  return [
    "-hide_banner",
    "-nostdin",
    "-loglevel", "error",
    "-y",
    "-loop", "1", "-t", String(d), "-i", opts.cardPath,
    "-loop", "1", "-t", String(d), "-i", opts.logoPath,
    "-filter_complex", filter,
    "-map", "[v]",
    // Silent at the ENCODE. Not "the inputs have no audio, so the output won't".
    "-an",
    "-r", String(COMPOSE_FPS),
    "-t", String(d),
    "-c:v", "libvpx-vp9",
    "-pix_fmt", "yuv420p", // Profile 0 — the widest decoder support there is
    "-b:v", "0",
    "-crf", "32",
    "-row-mt", "1",
    "-tile-columns", "2",
    "-deadline", "good",
    "-cpu-used", "2",
    // Reproducible bytes: without this ffmpeg stamps the muxer/encoder version
    // and a creation time, so two identical inputs would produce two different
    // files and every duplicate press would look like new work.
    "-map_metadata", "-1",
    "-flags", "+bitexact",
    "-fflags", "+bitexact",
    opts.outPath,
  ];
}

/** ffprobe's JSON → the four facts worth checking. Null if it is not a video. */
export function readProbe(raw: string): ProbeResult | null {
  let doc: unknown;
  try {
    doc = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!doc || typeof doc !== "object") return null;
  const { format, streams } = doc as {
    format?: { duration?: string };
    streams?: Array<{
      codec_type?: string;
      codec_name?: string;
      width?: number;
      height?: number;
    }>;
  };
  if (!Array.isArray(streams)) return null;
  const video = streams.find((s) => s.codec_type === "video");
  if (!video || !video.width || !video.height) return null;
  const seconds = Number(format?.duration ?? Number.NaN);
  return {
    durationMs: Number.isFinite(seconds) ? Math.round(seconds * 1000) : 0,
    width: video.width,
    height: video.height,
    codec: String(video.codec_name ?? ""),
    hasAudio: streams.some((s) => s.codec_type === "audio"),
  };
}

/**
 * Compose one brand moment. Never throws: every failure is a CODE, because
 * these are shown to an operator and stored in a row, and neither place should
 * ever carry an encoder's stderr.
 *
 * The output is validated by PROBING THE FILE — duration, dimensions, codec,
 * and the absence of an audio track — rather than by trusting the flags we just
 * passed. That distinction has a history in this codebase: the shipped beat
 * library's first cut was H.264 because nothing checked the artifact, and the
 * result was a feature that was completely dead in production behind a
 * perfectly-rendered idle tile.
 */
export async function composeBrandMoment(input: {
  /** The shipped Arctic card, 1280x720, as PNG bytes. */
  card: Uint8Array;
  /** The client's own mark, exactly as they publish it. Untrusted. */
  logo: Uint8Array;
  accent: string;
}): Promise<ComposeResult> {
  const source = validateSourceImage(input.logo);
  if (!source.ok) return { ok: false, code: source.code };
  const accent = normalizeAccent(input.accent);
  if (!accent) return { ok: false, code: "bad_accent" };

  const dir = await mkdtemp(join(tmpdir(), "arctic-brand-"));
  try {
    const cardPath = join(dir, "card.png");
    // No extension: ffmpeg probes the content, and a name derived from anything
    // the caller sent would be a filename we did not choose.
    const logoPath = join(dir, "source");
    const outPath = join(dir, "moment.webm");
    await writeFile(cardPath, input.card);
    await writeFile(logoPath, input.logo);

    try {
      await run("ffmpeg", buildComposeArgs({ cardPath, logoPath, accent, outPath }), {
        timeout: COMPOSE_TIMEOUT_MS,
        // Bounded: a broken input can make ffmpeg voluble, and none of it is
        // going anywhere near a row or an operator's screen anyway.
        maxBuffer: 1024 * 1024,
      });
    } catch {
      // The commonest cause by far is a logo whose magic bytes passed but whose
      // contents will not decode — which from the operator's side is the same
      // problem as an unsupported file, and is what they can act on.
      return { ok: false, code: "unsupported_type" };
    }

    const bytes = await readFile(outPath).catch(() => null);
    if (!bytes || bytes.length === 0) return { ok: false, code: "encode_failed" };
    if (bytes.length > MAX_OUTPUT_BYTES) return { ok: false, code: "output_too_large" };

    let probeRaw: string;
    try {
      const { stdout } = await run(
        "ffprobe",
        // prettier-ignore
        ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", outPath],
        { timeout: COMPOSE_TIMEOUT_MS, maxBuffer: 1024 * 1024 },
      );
      probeRaw = stdout;
    } catch {
      return { ok: false, code: "probe_failed" };
    }
    const media = readProbe(probeRaw);
    if (!media) return { ok: false, code: "probe_failed" };

    // The gate. Anything here means the artifact is not what we said it was, and
    // an artifact we cannot describe accurately must never become `ready`.
    const acceptable =
      media.codec === "vp9" &&
      !media.hasAudio &&
      media.width === COMPOSE_WIDTH &&
      media.height === COMPOSE_HEIGHT &&
      media.durationMs > 3_000 &&
      media.durationMs < 8_000;
    if (!acceptable) return { ok: false, code: "output_rejected" };

    return { ok: true, bytes, media, templateVersion: BRAND_MOMENT_TEMPLATE_VERSION };
  } finally {
    // The source logo and the working copy are a client's material: they exist
    // for the length of one encode and not a moment longer.
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
