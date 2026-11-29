import { describe, expect, it, vi } from "vitest";

// The DNS half of the SSRF guard is not what this file tests; a real hostname
// here must not depend on the box's resolver.
vi.mock("./transcript", async (orig) => ({
  ...(await orig<typeof import("./transcript")>()),
  hostIsSafe: async () => true,
}));

const { transcribeAudioUrl } = await import("./transcription");

/**
 * 04 §5.2: CloudTalk's API key rides as Basic auth on a recording GET that
 * answered 401/403 — and only on CloudTalk's own host. Before this, ANY audio
 * host that answered 401 was handed the key on the retry, so the day a second
 * provider's recording URL reached this path, CloudTalk's credential went to it.
 */
describe("the CloudTalk Basic-auth retry", () => {
  const config = {
    kind: "gateway" as const,
    origin: "https://admin.acme.test",
    secret: "s".repeat(40),
    audioBasicAuth: "Basic Y3Q6c2VjcmV0",
  };
  const unauthorized = { status: 401, type: "basic", ok: false, headers: { get: () => null } } as unknown as Response;

  const run = async (url: string) => {
    const auths: (string | null)[] = [];
    const fetchImpl = (async (_u: string, init?: { method?: string; headers?: Record<string, string> }) => {
      if ((init?.method ?? "GET") === "GET") auths.push(init?.headers?.authorization ?? null);
      return unauthorized;
    }) as unknown as typeof fetch;
    const result = await transcribeAudioUrl(url, config, { fetchImpl });
    return { auths, result };
  };

  it("retries a CloudTalk recording with the key", async () => {
    const { auths } = await run("https://my.cloudtalk.io/recordings/1.wav");
    expect(auths).toEqual([null, "Basic Y3Q6c2VjcmV0"]);
  });

  it("ATTACK: never sends CloudTalk's key to another host that answers 401", async () => {
    const { auths, result } = await run("https://calls.example.com/api/files/rsg_1");
    expect(auths).toEqual([null]);
    expect(result.status).toBe("skip");
  });

  it("ATTACK: a look-alike host is not CloudTalk", async () => {
    const { auths } = await run("https://my.cloudtalk.io.evil.example/rec.wav");
    expect(auths).toEqual([null]);
  });
});
