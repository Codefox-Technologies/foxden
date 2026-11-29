import { execFileSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";

// Same treatment the other server-side suites give it: `import "server-only"`
// is a real guard (this module shells out to ffmpeg and must never be bundled
// into a client chunk) and is not resolvable under vitest. Stub it rather than
// weaken it — see features/sidecar/config-schema.test.ts.
vi.mock("server-only", () => ({}));
import {
  BRAND_MOMENT_TEMPLATE_VERSION,
  COMPOSE_HEIGHT,
  COMPOSE_SECONDS,
  COMPOSE_WIDTH,
  buildComposeArgs,
  composeBrandMoment,
  normalizeAccent,
  readProbe,
  validateSourceImage,
} from "./compose";

/** Does this machine have the encoder? CI images vary; the box and the app
 *  image both ship it (see products/arctic/Dockerfile). */
function hasFfmpeg(): boolean {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    execFileSync("ffprobe", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}
const withFfmpeg = hasFfmpeg() ? it : it.skip;

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32, 3)]);
const WEBP = Buffer.concat([
  Buffer.from("RIFF", "latin1"),
  Buffer.alloc(4, 0),
  Buffer.from("WEBP", "latin1"),
]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>x</script></svg>');

describe("validateSourceImage — untrusted bytes at the door", () => {
  it("takes the raster formats the encoder can actually decode", () => {
    expect(validateSourceImage(PNG).ok).toBe(true);
    expect(validateSourceImage(JPEG).ok).toBe(true);
    expect(validateSourceImage(WEBP).ok).toBe(true);
  });

  it("REFUSES SVG outright, and says why rather than trying", () => {
    // SVG is a document with script, external references and a billion-laughs
    // shape, not an image — and the encoder has no SVG decoder anyway, so
    // "just pass it through" would be a confusing failure instead of a clear
    // refusal. Rasterising it safely is its own decision (Phase 2), and taking
    // it here would be pretending that decision has been made.
    const res = validateSourceImage(SVG);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.code).toBe("svg_unsupported");
  });

  it("refuses an empty file, an oversized one, and anything unrecognised", () => {
    const why = (bytes: Buffer): string | null => {
      const res = validateSourceImage(bytes);
      return res.ok ? null : res.code;
    };
    expect(why(Buffer.alloc(0))).toBe("empty");
    expect(why(Buffer.concat([PNG, Buffer.alloc(9 * 1024 * 1024)]))).toBe("too_large");
    expect(why(Buffer.from("not an image at all"))).toBe("unsupported_type");
  });
});

describe("normalizeAccent", () => {
  it("takes a six-digit hex in either case and normalises it", () => {
    expect(normalizeAccent("#7FB9D8")).toBe("#7fb9d8");
    expect(normalizeAccent("7fb9d8")).toBe("#7fb9d8");
  });

  it("refuses anything that is not one — nothing else reaches an ffmpeg argument", () => {
    for (const bad of ["", "red", "#fff", "#12345g", "#7fb9d8; rm -rf /", "0x7fb9d8"]) {
      expect(normalizeAccent(bad)).toBeNull();
    }
  });
});

describe("buildComposeArgs — the shape of the one encode", () => {
  const args = buildComposeArgs({
    cardPath: "/tmp/card.png",
    logoPath: "/tmp/logo.png",
    accent: "#7fb9d8",
    outPath: "/tmp/out.webm",
  });
  const joined = args.join(" ");

  it("encodes VP9 in WebM — the only thing the bot's Chromium can decode", () => {
    expect(args).toContain("libvpx-vp9");
    expect(args).toContain("yuv420p"); // Profile 0, the widest decoder support
    expect(args[args.length - 1]).toBe("/tmp/out.webm");
  });

  it("is SILENT at the encode, not merely silent by input", () => {
    // The bot is a recorder in other people's meetings. `-an` is the guarantee
    // that holds even if an input ever gains an audio track.
    expect(args).toContain("-an");
  });

  it("is exactly one pass over the source assets, at tile resolution", () => {
    expect(joined).toContain(`scale=${COMPOSE_WIDTH}:${COMPOSE_HEIGHT}`);
    expect(args).toContain(String(COMPOSE_SECONDS));
    // Both endpoints are the shipped card: the client's mark is composited
    // transiently in between and the clip returns to the untouched frame.
    expect(args.filter((a) => a === "/tmp/card.png")).toHaveLength(1);
  });

  it("puts the accent only where a colour can go, never as free text", () => {
    expect(joined).toContain("0x7fb9d8");
  });
});

describe("readProbe — reading ffprobe's answer, not trusting our own request", () => {
  const ok = JSON.stringify({
    format: { duration: "5.000000", size: "120000" },
    streams: [{ codec_type: "video", codec_name: "vp9", width: 1280, height: 720 }],
  });

  it("reports what is actually in the file", () => {
    const probe = readProbe(ok);
    expect(probe).toEqual({
      durationMs: 5000,
      width: 1280,
      height: 720,
      codec: "vp9",
      hasAudio: false,
    });
  });

  it("notices an audio stream — the option is not the proof", () => {
    const withAudio = JSON.stringify({
      format: { duration: "5.0" },
      streams: [
        { codec_type: "video", codec_name: "vp9", width: 1280, height: 720 },
        { codec_type: "audio", codec_name: "opus" },
      ],
    });
    expect(readProbe(withAudio)?.hasAudio).toBe(true);
  });

  it("is null for unparseable output or a file with no video in it", () => {
    expect(readProbe("not json")).toBeNull();
    expect(readProbe(JSON.stringify({ format: {}, streams: [] }))).toBeNull();
  });
});

describe("composeBrandMoment — end to end, with a real encoder", () => {
  /** A real 1280x720 PNG standing in for the shipped Arctic card. */
  function card(): Buffer {
    return execFileSync(
      "ffmpeg",
      // prettier-ignore
      ["-hide_banner", "-loglevel", "error", "-f", "lavfi",
       "-i", `color=c=0x15130E:s=${COMPOSE_WIDTH}x${COMPOSE_HEIGHT}`,
       "-frames:v", "1", "-f", "image2", "-c:v", "png", "-"],
      { maxBuffer: 32 * 1024 * 1024 },
    );
  }
  function logo(): Buffer {
    return execFileSync(
      "ffmpeg",
      // prettier-ignore
      ["-hide_banner", "-loglevel", "error", "-f", "lavfi",
       "-i", "color=c=0xE9843A:s=240x240", "-frames:v", "1",
       "-f", "image2", "-c:v", "png", "-"],
      { maxBuffer: 8 * 1024 * 1024 },
    );
  }

  withFfmpeg("produces a silent VP9 720p clip and reports what it made", async () => {
    const res = await composeBrandMoment({ card: card(), logo: logo(), accent: "#7fb9d8" });

    expect(res.ok, res.ok ? "" : res.code).toBe(true);
    if (!res.ok) return;
    // Validated by PROBING the file, not by trusting the flags we passed.
    expect(res.media.codec).toBe("vp9");
    expect(res.media.hasAudio).toBe(false);
    expect(res.media.width).toBe(COMPOSE_WIDTH);
    expect(res.media.height).toBe(COMPOSE_HEIGHT);
    expect(res.media.durationMs).toBeGreaterThan(3_500);
    expect(res.media.durationMs).toBeLessThan(6_500);
    expect(res.templateVersion).toBe(BRAND_MOMENT_TEMPLATE_VERSION);
    // A real WebM: the EBML magic the bot-service asset lane checks for.
    expect(res.bytes.subarray(0, 4)).toEqual(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
  }, 120_000);

  withFfmpeg("is deterministic — the same inputs make the same bytes", async () => {
    const [a, b] = await Promise.all([
      composeBrandMoment({ card: card(), logo: logo(), accent: "#7fb9d8" }),
      composeBrandMoment({ card: card(), logo: logo(), accent: "#7fb9d8" }),
    ]);
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(a.bytes.equals(b.bytes)).toBe(true);
  }, 180_000);

  withFfmpeg("fails cleanly on bytes that are not an image, leaving no artifact", async () => {
    const res = await composeBrandMoment({
      card: card(),
      logo: Buffer.from("PNG-ish but not"),
      accent: "#7fb9d8",
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.code).toBe("unsupported_type");
  }, 60_000);

  withFfmpeg("refuses an SVG before it ever reaches the encoder", async () => {
    const res = await composeBrandMoment({ card: card(), logo: SVG, accent: "#7fb9d8" });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.code).toBe("svg_unsupported");
  }, 60_000);

  withFfmpeg("refuses an accent it cannot vouch for", async () => {
    const res = await composeBrandMoment({
      card: card(),
      logo: logo(),
      accent: "#7fb9d8; rm -rf /",
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.code).toBe("bad_accent");
  }, 60_000);
});
