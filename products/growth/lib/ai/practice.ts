import { appendFileSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { AiError, type CompletionRequest, type DetailedCompletion, type GeneratedImage, type ImageRequest, type ImageSize, type LlmBackend } from "@codefox/shared/ai";
import { adminConnected, type Env } from "@/lib/config/env";
import { hashOf, practiceAnswer } from "./practice-answers";

/**
 * The practice AI: on only while `AI_FAKE_DIR` is set AND Admin's gateway is not connected, so a real install can
 * never be made to answer with canned words. It holds no key and opens no socket: every answer is made from the
 * call's own words, and everything it writes (`calls.jsonl`) or reads (`photos/`) sits in that folder.
 * A trigger word anywhere in the ask makes it fail as a real model does:
 * practice-refuse: the model refuses (422)
 * practice-timeout: the model takes too long
 */
export const PRACTICE_TRIGGERS = { refuse: "practice-refuse", timeout: "practice-timeout" } as const;

/** The name usage is recorded under (`model`, `provider`): never a vendor's or a model's. Its cost is nothing. */
export const PRACTICE_MODEL = "practice";

/** Long enough to see the product wait. */
export const PRACTICE_SLOW_MS = 1_500;

let saidIgnored = false;

/** Null while it is off: unset, or a real gateway is connected. */
export function practiceAiDir(e: Pick<Env, "AI_FAKE_DIR" | "CODEFOX_AUTH_ORIGIN" | "CODEFOX_AUTH_FEED_SECRET">): string | null {
  if (!e.AI_FAKE_DIR) return null;
  if (adminConnected(e)) {
    if (!saidIgnored) {
      saidIgnored = true;
      console.warn("[ai] AI_FAKE_DIR is ignored: Foxden Admin's gateway is connected, so every AI call goes to it and the practice AI never answers.");
    }
    return null;
  }
  return e.AI_FAKE_DIR;
}

export function forgetPracticeNotice(): void {
  saidIgnored = false;
}

function record(dir: string, line: Record<string, unknown>): void {
  try {
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, "calls.jsonl"), `${JSON.stringify({ at: new Date().toISOString(), ...line })}\n`);
  } catch (err) {
    // The record is the practice AI's own diary: a folder it cannot write never stops an answer.
    console.warn("[ai] the practice AI could not write its record:", err instanceof Error ? err.message : "unknown");
  }
}

function triggerIn(words: string): "refuse" | "timeout" | null {
  const low = words.toLowerCase();
  if (low.includes(PRACTICE_TRIGGERS.refuse)) return "refuse";
  if (low.includes(PRACTICE_TRIGGERS.timeout)) return "timeout";
  return null;
}

const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
  });

async function fail(kind: "refuse" | "timeout", timeoutMs: number | undefined, signal: AbortSignal | undefined): Promise<never> {
  if (kind === "refuse") throw new AiError(PRACTICE_MODEL, "refusal", "practice_refusal", 422);
  await wait(Math.min(PRACTICE_SLOW_MS, timeoutMs ?? PRACTICE_SLOW_MS), signal);
  // This side's own deadline: no status, so the caller reads its outcome as unknown, as with a real one.
  throw new AiError(PRACTICE_MODEL, "timeout", "practice_timeout");
}

const askedWords = (r: CompletionRequest) => [r.user, ...(r.messages ?? []).flatMap((m) => (typeof m.content === "string" ? [m.content] : m.content.map((b) => ("text" in b && typeof b.text === "string" ? b.text : ""))))].join("\n");

export function practiceBackend(dir: string): LlmBackend {
  const completeDetailed = async (request: CompletionRequest): Promise<DetailedCompletion> => {
    const started = Date.now();
    const kind = request.schema?.name ?? "text";
    const asked = askedWords(request);
    const trigger = triggerIn(asked);
    if (trigger) {
      record(dir, { kind, tier: request.tier, outcome: trigger === "refuse" ? "refused" : "too_long", requestId: request.requestId ?? null });
      return fail(trigger, request.timeoutMs, request.signal);
    }
    const text = practiceAnswer(request);
    const usage = { inputTokens: Math.ceil((request.system.length + asked.length) / 4), outputTokens: Math.ceil(text.length / 4), cacheWriteTokens: 0, cacheReadTokens: 0 };
    record(dir, { kind, tier: request.tier, outcome: "answered", requestId: request.requestId ?? null, in: asked.length, out: text.length });
    return { text, provider: PRACTICE_MODEL, model: PRACTICE_MODEL, latencyMs: Date.now() - started, usage, costMicroUsd: 0 };
  };
  return {
    name: PRACTICE_MODEL,
    nativeJsonSchema: true,
    complete: async (request) => (await completeDetailed(request)).text,
    completeDetailed,
  };
}

const sizeOf = (size: ImageSize) => {
  const [w, h] = size.split("x").map(Number) as [number, number];
  return { width: w, height: h };
};

/** The seed puts them there. */
function photosIn(dir: string): string[] {
  try {
    return readdirSync(join(dir, "photos"))
      .filter((f) => /\.(jpe?g|png|webp)$/i.test(f))
      .sort();
  } catch {
    return [];
  }
}

function photoFor(photos: readonly string[], prompt: string): string | null {
  if (!photos.length) return null;
  const words = new Set(prompt.toLowerCase().match(/[a-z]+/g) ?? []);
  let best: string | null = null;
  let score = 0;
  for (const p of photos) {
    const s = p.toLowerCase().replace(/\.[a-z]+$/, "").split(/[^a-z]+/).filter((w) => w.length > 2 && words.has(w)).length;
    if (s > score) [best, score] = [p, s];
  }
  return best ?? photos[hashOf(prompt) % photos.length]!;
}

export function aisleSvg(prompt: string, width: number, height: number): string {
  const h = hashOf(prompt);
  const hues = [150, 200, 28, 210, 95, 340];
  const hue = hues[h % hues.length]!;
  const light = 82 + (h % 10);
  const bays = 3 + (h % 3);
  const shelves = 4 + ((h >> 3) % 3);
  const pallets: string[] = [];
  for (let side = 0; side < 2; side++) {
    for (let b = 0; b < bays; b++) {
      for (let s = 0; s < shelves; s++) {
        if (((h >> ((b * shelves + s + side * 7) % 24)) & 1) === 0) continue;
        const bw = (width * 0.36) / bays;
        const x = side === 0 ? width * 0.04 + b * bw : width * 0.6 + b * bw;
        const sh = (height * 0.7) / shelves;
        const y = height * 0.22 + s * sh;
        pallets.push(`<rect x="${(x + bw * 0.12).toFixed(1)}" y="${(y + sh * 0.25).toFixed(1)}" width="${(bw * 0.76).toFixed(1)}" height="${(sh * 0.7).toFixed(1)}" fill="hsl(${(hue + 180) % 360} 35% ${55 + ((b + s) % 3) * 8}%)"/>`);
      }
    }
  }
  const uprights = [0, 1].flatMap((side) =>
    Array.from({ length: bays + 1 }, (_, b) => {
      const x = (side === 0 ? width * 0.04 : width * 0.6) + b * ((width * 0.36) / bays);
      return `<rect x="${x.toFixed(1)}" y="${(height * 0.18).toFixed(1)}" width="${(width * 0.008).toFixed(1)}" height="${(height * 0.78).toFixed(1)}" fill="hsl(${hue} 45% 32%)"/>`;
    }),
  );
  const beams = [0, 1].flatMap((side) =>
    Array.from({ length: shelves + 1 }, (_, s) => {
      const y = height * 0.22 + s * ((height * 0.7) / shelves);
      return `<rect x="${(side === 0 ? width * 0.04 : width * 0.6).toFixed(1)}" y="${y.toFixed(1)}" width="${(width * 0.36).toFixed(1)}" height="${(height * 0.012).toFixed(1)}" fill="hsl(28 85% 52%)"/>`;
    }),
  );
  const windows = Array.from({ length: 5 }, (_, i) => `<rect x="${(width * (0.12 + i * 0.16)).toFixed(1)}" y="${(height * 0.04).toFixed(1)}" width="${(width * 0.1).toFixed(1)}" height="${(height * 0.08).toFixed(1)}" fill="hsl(48 90% 92%)" opacity="0.9"/>`);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="hsl(${hue} 30% ${light}%)"/><stop offset="1" stop-color="hsl(${hue} 18% ${light - 30}%)"/></linearGradient>
<linearGradient id="f" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="hsl(${hue} 10% 70%)"/><stop offset="1" stop-color="hsl(${hue} 10% 45%)"/></linearGradient></defs>
<rect width="${width}" height="${height}" fill="url(#g)"/>${windows.join("")}
<polygon points="${width * 0.4},${height * 0.96} ${width * 0.6},${height * 0.96} ${width * 0.54},${height * 0.4} ${width * 0.46},${height * 0.4}" fill="url(#f)"/>
${pallets.join("")}${beams.join("")}${uprights.join("")}
</svg>`;
}

export function practiceImageBackend(dir: string): { generate(request: ImageRequest): Promise<GeneratedImage> } {
  return {
    async generate(request) {
      const started = Date.now();
      const trigger = triggerIn(request.prompt);
      if (trigger) {
        record(dir, { kind: "picture", outcome: trigger === "refuse" ? "refused" : "too_long", requestId: request.requestId ?? null });
        return fail(trigger, request.timeoutMs, request.signal);
      }
      const { width, height } = sizeOf(request.size);
      const sharp = (await import("sharp")).default;
      const photo = photoFor(photosIn(dir), request.prompt);
      const bytes = photo
        ? await sharp(join(dir, "photos", photo)).resize({ width, height, fit: "cover", position: "attention" }).png().toBuffer()
        : await sharp(Buffer.from(aisleSvg(request.prompt, width, height))).png().toBuffer();
      record(dir, { kind: "picture", outcome: "answered", requestId: request.requestId ?? null, size: request.size, from: photo ?? "drawn" });
      return { bytes: new Uint8Array(bytes), mime: "image/png", model: PRACTICE_MODEL, provider: PRACTICE_MODEL, latencyMs: Date.now() - started, costMicroUsd: 0 };
    },
  };
}
