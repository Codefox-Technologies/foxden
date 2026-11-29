import { MAX_PROBE_SECONDS, PROBE_HZ, probeToneWav, type ProbeHz } from "@/scripts/harness/tone";

/**
 * M0 harness only (E4): the caller-side probe tone Twilio <Play>s into a test
 * call. Public under the Funnel's `/api/voice` prefix, so it takes no secret
 * and does bounded work: two frequencies, at most 120 s (≈1.9 MB) of audio.
 */
export function GET(req: Request) {
  // Review M8 (security): up to 1.9 MB of synthesis a request, unauthenticated — never on a line that takes callers. The
  // spike runs in production too, and is told apart by the harness's self-dial number (a test seam production never
  // sets). Read straight from the process: this route needs nothing else of the configuration.
  if (process.env.NODE_ENV === "production" && !process.env.CAPE_TEST_ONLY_SELF_DIAL_E164) return new Response(null, { status: 404 });
  const q = new URL(req.url).searchParams;
  const hz = Number(q.get("hz") ?? 1000);
  const seconds = Number(q.get("seconds") ?? 60);
  if (!PROBE_HZ.includes(hz as ProbeHz) || !Number.isInteger(seconds) || seconds < 1 || seconds > MAX_PROBE_SECONDS)
    return new Response(`hz must be ${PROBE_HZ.join(" or ")}; seconds an integer 1..${MAX_PROBE_SECONDS}`, { status: 400 });
  const body = probeToneWav(hz as ProbeHz, seconds);
  return new Response(body as unknown as BodyInit, {
    headers: { "content-type": "audio/wav", "content-length": String(body.length), "cache-control": "public, max-age=86400, immutable" },
  });
}
