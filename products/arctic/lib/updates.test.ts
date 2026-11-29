import { beforeEach, describe, expect, it, vi } from "vitest";
import { __resetUpdateCheckMemoForTests, checkForUpdate, registryFor } from "./updates";

const RUNNING = "aaaa000";
const LATEST = "bbbb111";

const INDEX = {
  manifests: [
    { platform: { os: "linux", architecture: "arm64" }, digest: "sha256:wrong-arch" },
    { platform: { os: "linux", architecture: "amd64" }, digest: "sha256:amd64manifest" },
  ],
};
const AMD64_MANIFEST = { config: { digest: "sha256:configblob" } };
const configBlob = (gitSha: string) => ({ config: { Env: [`GIT_SHA=${gitSha}`, "PATH=/usr/bin"] } });

// Builds a fetchImpl that walks the real ladder: token -> index -> per-platform
// manifest -> config blob. `overrides` lets a test swap in a broken response at
// any rung without rewriting the rest of the ladder.
function fakeRegistry(overrides: Partial<Record<"token" | "index" | "manifest" | "blob", Response>> = {}) {
  const calls: string[] = [];
  const inits: (RequestInit | undefined)[] = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    inits.push(init);
    if (url.includes("/token")) {
      return overrides.token ?? new Response(JSON.stringify({ token: "tok" }), { status: 200 });
    }
    if (url.includes("/manifests/latest")) {
      return overrides.index ?? new Response(JSON.stringify(INDEX), { status: 200 });
    }
    if (url.includes("/manifests/sha256:amd64manifest")) {
      return overrides.manifest ?? new Response(JSON.stringify(AMD64_MANIFEST), { status: 200 });
    }
    if (url.includes("/blobs/sha256:configblob")) {
      return overrides.blob ?? new Response(JSON.stringify(configBlob(LATEST)), { status: 200 });
    }
    throw new Error(`unexpected fetch: ${url}`);
  }) as unknown as typeof fetch;
  return { fetchImpl, calls, inits };
}

// The Authorization header the token request carried, or undefined.
function tokenAuth(calls: string[], inits: (RequestInit | undefined)[]): string | undefined {
  const i = calls.findIndex((c) => c.includes("/token"));
  const headers = (inits[i]?.headers ?? {}) as Record<string, string>;
  return headers.Authorization;
}

beforeEach(() => {
  __resetUpdateCheckMemoForTests();
});

describe("checkForUpdate", () => {
  it("touches the network zero times when ARCTIC_UPDATE_CHECK=off: the privacy promise", async () => {
    const { fetchImpl } = fakeRegistry();
    const result = await checkForUpdate({ ARCTIC_UPDATE_CHECK: "off", GIT_SHA: RUNNING }, fetchImpl);
    expect(result).toEqual({ state: "off" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("accepts surrounding whitespace and case on the off switch (env files are hand-edited)", async () => {
    const { fetchImpl } = fakeRegistry();
    const result = await checkForUpdate({ ARCTIC_UPDATE_CHECK: "  Off \n", GIT_SHA: RUNNING }, fetchImpl);
    expect(result.state).toBe("off");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("returns unknown without a network call when GIT_SHA is unset", async () => {
    const { fetchImpl } = fakeRegistry();
    const result = await checkForUpdate({}, fetchImpl);
    expect(result).toEqual({
      state: "unknown",
      running: null,
      error: "This image was built without a version stamp, so it cannot be compared.",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("reports current when the registry's GIT_SHA matches the running one", async () => {
    const { fetchImpl } = fakeRegistry({ blob: new Response(JSON.stringify(configBlob(RUNNING)), { status: 200 }) });
    const result = await checkForUpdate({ GIT_SHA: RUNNING }, fetchImpl);
    expect(result.state).toBe("current");
    if (result.state === "current") {
      expect(result.running).toBe(RUNNING);
      expect(result.latest).toBe(RUNNING);
      expect(result.checkedAt).toEqual(expect.any(String));
    }
  });

  it("reports available when the registry's GIT_SHA differs from the running one", async () => {
    const { fetchImpl } = fakeRegistry();
    const result = await checkForUpdate({ GIT_SHA: RUNNING }, fetchImpl);
    expect(result.state).toBe("available");
    if (result.state === "available") {
      expect(result.running).toBe(RUNNING);
      expect(result.latest).toBe(LATEST);
    }
  });

  it("resolves through the linux/amd64 entry of a manifest index, not the first one", async () => {
    // CI only ever builds one platform; a real index carries more, and picking
    // the wrong one would fetch a manifest for an image nobody runs.
    const { fetchImpl, calls } = fakeRegistry();
    await checkForUpdate({ GIT_SHA: RUNNING }, fetchImpl);
    expect(calls.some((u) => u.includes("wrong-arch"))).toBe(false);
    expect(calls.some((u) => u.includes("amd64manifest"))).toBe(true);
  });

  it("returns unknown when the registry token request is rate-limited", async () => {
    const { fetchImpl } = fakeRegistry({ token: new Response("", { status: 429 }) });
    const result = await checkForUpdate({ GIT_SHA: RUNNING }, fetchImpl);
    expect(result.state).toBe("unknown");
    if (result.state === "unknown") {
      expect(result.running).toBe(RUNNING);
      expect(result.error).toBeTruthy();
    }
  });

  it("returns unknown on a malformed manifest response", async () => {
    const { fetchImpl } = fakeRegistry({ index: new Response("not json", { status: 200 }) });
    const result = await checkForUpdate({ GIT_SHA: RUNNING }, fetchImpl);
    expect(result.state).toBe("unknown");
  });

  it("returns unknown when the config blob has no GIT_SHA entry", async () => {
    const { fetchImpl } = fakeRegistry({
      blob: new Response(JSON.stringify({ config: { Env: ["PATH=/usr/bin"] } }), { status: 200 }),
    });
    const result = await checkForUpdate({ GIT_SHA: RUNNING }, fetchImpl);
    expect(result.state).toBe("unknown");
  });

  it("never throws, even when fetchImpl itself throws", async () => {
    const fetchImpl = (async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;
    const result = await checkForUpdate({ GIT_SHA: RUNNING }, fetchImpl);
    expect(result.state).toBe("unknown");
  });

  it("memoizes a successful result for 60s so a re-render loop cannot hammer GHCR", async () => {
    const { fetchImpl, calls } = fakeRegistry();
    await checkForUpdate({ GIT_SHA: RUNNING }, fetchImpl);
    const callsAfterFirst = calls.length;
    await checkForUpdate({ GIT_SHA: RUNNING }, fetchImpl);
    expect(calls.length).toBe(callsAfterFirst);
  });

  it("fetches again after the memo is reset", async () => {
    const { fetchImpl, calls } = fakeRegistry();
    await checkForUpdate({ GIT_SHA: RUNNING }, fetchImpl);
    const callsAfterFirst = calls.length;
    __resetUpdateCheckMemoForTests();
    await checkForUpdate({ GIT_SHA: RUNNING }, fetchImpl);
    expect(calls.length).toBe(callsAfterFirst * 2);
  });

  // Arctic's images are distributed under licence: the GHCR packages are
  // private and every install carries a read-only pull credential. Without
  // these the token endpoint 401s before the ladder starts, which is exactly
  // what meet.codefox.ai reported ("Couldn't check").
  it("Basic-authenticates the token request when pull credentials are configured", async () => {
    const { fetchImpl, calls, inits } = fakeRegistry();
    await checkForUpdate(
      { GIT_SHA: RUNNING, RECALL_REGISTRY_USERNAME: "bot", RECALL_REGISTRY_TOKEN: "secret" },
      fetchImpl,
    );
    expect(tokenAuth(calls, inits)).toBe(`Basic ${Buffer.from("bot:secret").toString("base64")}`);
  });

  it("stays anonymous when no credentials are set — a fork serving public images still works", async () => {
    const { fetchImpl, calls, inits } = fakeRegistry();
    await checkForUpdate({ GIT_SHA: RUNNING }, fetchImpl);
    expect(tokenAuth(calls, inits)).toBeUndefined();
  });

  it("ignores half-configured credentials rather than sending a malformed header", async () => {
    const { fetchImpl, calls, inits } = fakeRegistry();
    await checkForUpdate({ GIT_SHA: RUNNING, RECALL_REGISTRY_USERNAME: "bot" }, fetchImpl);
    expect(tokenAuth(calls, inits)).toBeUndefined();
  });

  it("names the credential fault when the registry refuses, not a generic outage", async () => {
    const { fetchImpl } = fakeRegistry({ token: new Response("denied", { status: 401 }) });
    const result = await checkForUpdate({ GIT_SHA: RUNNING }, fetchImpl);
    expect(result.state).toBe("unknown");
    expect(result).toHaveProperty("error", expect.stringContaining("RECALL_REGISTRY_TOKEN"));
  });

  it("still reports an unreachable registry as unreachable", async () => {
    const { fetchImpl } = fakeRegistry({ token: new Response("boom", { status: 500 }) });
    const result = await checkForUpdate({ GIT_SHA: RUNNING }, fetchImpl);
    expect(result).toHaveProperty("error", "The image registry could not be reached.");
  });
});

describe("registryFor", () => {
  it("defaults to the image docker-compose.yml pulls when RECALL_REGISTRY is unset", () => {
    expect(registryFor({})).toEqual({ host: "ghcr.io", repository: "codefox-technologies/foxden-suite/codefox-recall-app" });
  });

  it("follows RECALL_REGISTRY, so a fork or open-source install checks the images it actually runs", () => {
    expect(registryFor({ RECALL_REGISTRY: "ghcr.io/some-fork/" })).toEqual({
      host: "ghcr.io",
      repository: "some-fork/codefox-recall-app",
    });
  });

  it("sends the whole ladder to that registry", async () => {
    __resetUpdateCheckMemoForTests();
    const { fetchImpl, calls } = fakeRegistry();
    await checkForUpdate({ GIT_SHA: RUNNING, RECALL_REGISTRY: "ghcr.io/some-fork" }, fetchImpl);
    expect(calls.length).toBeGreaterThan(0);
    for (const url of calls) expect(url).toContain("some-fork/codefox-recall-app");
  });
});
