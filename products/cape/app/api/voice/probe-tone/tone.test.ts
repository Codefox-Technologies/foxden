import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

describe("GET /api/voice/probe-tone", () => {
  it("serves a cacheable WAV", async () => {
    const res = GET(new Request("https://x/api/voice/probe-tone?hz=2000&seconds=5"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("audio/wav");
    expect(res.headers.get("cache-control")).toContain("public");
    expect((await res.arrayBuffer()).byteLength).toBe(44 + 5 * 16000);
  });
  it.each(["hz=440", "hz=1000&seconds=121", "hz=1000&seconds=0", "hz=1000&seconds=abc", "seconds=2.5"])("400s on %s", (q) => {
    expect(GET(new Request(`https://x/api/voice/probe-tone?${q}`)).status).toBe(400);
  });
});

describe("security M8: the harness's probe tone is not a public endpoint in production", () => {
  afterEach(() => { vi.unstubAllEnvs(); });
  it("404s under NODE_ENV=production on an instance that is not the harness's", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("CAPE_TEST_ONLY_SELF_DIAL_E164", "");
    expect(GET(new Request("https://x/api/voice/probe-tone?hz=1000&seconds=60")).status).toBe(404);
  });
  it("still serves the spike, which runs in production with the harness's self-dial number", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("CAPE_TEST_ONLY_SELF_DIAL_E164", "+14125550123");
    expect(GET(new Request("https://x/api/voice/probe-tone?hz=1000&seconds=5")).status).toBe(200);
  });
});
