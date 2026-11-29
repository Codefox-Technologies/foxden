import { describe, expect, it } from "vitest";
import { applyRemoteConfig, applyRemoteConfigAtBoot } from "./remoteConfig.js";

const base = () => ({ APP_URL: "https://app.test", BOT_SERVICE_SECRET: "s3cret" }) as NodeJS.ProcessEnv;
const ok = (env: Record<string, unknown>) =>
  (async () => new Response(JSON.stringify({ env }), { status: 200 })) as unknown as typeof fetch;

describe("applyRemoteConfig", () => {
  it("writes the app's values into the environment", async () => {
    const env = base();
    const res = await applyRemoteConfig(env, ok({ BOT_RECORD_VIDEO: "1", BOT_GOOGLE_PASSWORD: "pw" }));
    expect(res.applied.sort()).toEqual(["BOT_GOOGLE_PASSWORD", "BOT_RECORD_VIDEO"]);
    expect(env.BOT_RECORD_VIDEO).toBe("1");
  });

  it("lets settings beat a value already in the local environment", async () => {
    // The whole point: an admin changed it in the app, so this container's own
    // env is the stale copy.
    const env = { ...base(), BOT_GOOGLE_PASSWORD: "old" };
    await applyRemoteConfig(env, ok({ BOT_GOOGLE_PASSWORD: "new" }));
    expect(env.BOT_GOOGLE_PASSWORD).toBe("new");
  });

  it("sends the shared secret, and only to the configured app", async () => {
    let seen: { url?: string; secret?: string | null } = {};
    const spy = (async (url: string, init: RequestInit) => {
      seen = { url, secret: new Headers(init.headers).get("x-bot-secret") };
      return new Response(JSON.stringify({ env: {} }), { status: 200 });
    }) as unknown as typeof fetch;
    await applyRemoteConfig(base(), spy);
    expect(seen.url).toBe("https://app.test/api/bot-config");
    expect(seen.secret).toBe("s3cret");
  });

  it("starts on local env when the app is unreachable", async () => {
    // A notetaker that refuses to boot because a settings endpoint was down is
    // strictly worse than one running last-known configuration.
    const env = { ...base(), BOT_GOOGLE_PASSWORD: "old" };
    const dead = (async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;
    const res = await applyRemoteConfig(env, dead);
    expect(res.applied).toEqual([]);
    expect(res.error).toContain("ECONNREFUSED");
    expect(env.BOT_GOOGLE_PASSWORD).toBe("old");
  });

  it("starts on local env when the app refuses the secret", async () => {
    const deny = (async () => new Response("", { status: 401 })) as unknown as typeof fetch;
    const res = await applyRemoteConfig(base(), deny);
    expect(res.applied).toEqual([]);
    expect(res.error).toContain("401");
  });

  it("does nothing without an app URL or a secret", async () => {
    const res = await applyRemoteConfig({} as NodeJS.ProcessEnv, ok({ BOT_RECORD_VIDEO: "1" }));
    expect(res.applied).toEqual([]);
  });

  it("ignores non-string values and keys that are not env-shaped", async () => {
    // This writes into the process environment, so a payload must not be able
    // to introduce anything but plain KEY=value strings.
    const env = base();
    await applyRemoteConfig(env, ok({ BOT_RECORD_VIDEO: { evil: 1 }, "PATH; rm -rf /": "x", lowercase: "y" }));
    expect(env.BOT_RECORD_VIDEO).toBeUndefined();
    expect(Object.keys(env)).toEqual(["APP_URL", "BOT_SERVICE_SECRET"]);
  });
});

describe("applyRemoteConfigAtBoot", () => {
  // A clock the fake sleep advances, so the window is tested without waiting it out.
  const clock = () => {
    let t = 0;
    return { now: () => t, sleep: async (ms: number) => void (t += ms) };
  };

  it("asks again until an app that was still starting answers", async () => {
    // Compose starts the bots beside the app: the first request is refused.
    let calls = 0;
    const starting = (async () => {
      calls += 1;
      if (calls < 3) throw new TypeError("fetch failed");
      return new Response(JSON.stringify({ env: { BOT_ZOOM_EMAIL: "bot@acme.test" }, managed: true }), { status: 200 });
    }) as unknown as typeof fetch;
    const env = base();
    const { now, sleep } = clock();
    const res = await applyRemoteConfigAtBoot(env, starting, 30_000, sleep, now);
    expect(res.attempts).toBe(3);
    expect(res.managed).toBe(true);
    expect(env.BOT_ZOOM_EMAIL).toBe("bot@acme.test");
  });

  it("retries a 5xx the same way", async () => {
    let calls = 0;
    const flaky = (async () => {
      calls += 1;
      return calls === 1
        ? new Response("", { status: 503 })
        : new Response(JSON.stringify({ env: { BOT_RECORD_VIDEO: "1" } }), { status: 200 });
    }) as unknown as typeof fetch;
    const { now, sleep } = clock();
    const res = await applyRemoteConfigAtBoot(base(), flaky, 30_000, sleep, now);
    expect(res.attempts).toBe(2);
    expect(res.applied).toEqual(["BOT_RECORD_VIDEO"]);
  });

  it("starts on local env once the window runs out", async () => {
    const dead = (async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;
    const { now, sleep } = clock();
    const res = await applyRemoteConfigAtBoot(base(), dead, 5_000, sleep, now);
    expect(res.applied).toEqual([]);
    expect(res.error).toContain("ECONNREFUSED");
    expect(res.attempts).toBe(6);
  });

  it("takes a refusal as an answer and does not ask again", async () => {
    let calls = 0;
    const deny = (async () => {
      calls += 1;
      return new Response("", { status: 401 });
    }) as unknown as typeof fetch;
    const { now, sleep } = clock();
    const res = await applyRemoteConfigAtBoot(base(), deny, 30_000, sleep, now);
    expect(calls).toBe(1);
    expect(res.attempts).toBe(1);
  });

  it("does not wait at all without an app to ask", async () => {
    const { now, sleep } = clock();
    const res = await applyRemoteConfigAtBoot({} as NodeJS.ProcessEnv, ok({}), 30_000, sleep, now);
    expect(res.attempts).toBe(1);
  });
});
