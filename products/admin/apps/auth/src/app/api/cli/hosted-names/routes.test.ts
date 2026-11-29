import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetEnvCacheForTests } from "@/config/env";
import type { HostedNamesPorts } from "@/modules/hosted-names/service";

/**
 * The four hosted-name routes against their contract:
 * paths, field names, statuses and
 * error codes are what the CLI codes against, so each is pinned here. The
 * service is stubbed (its behaviour is `tests/integration/hosted-names.test.ts`);
 * the config is real, so "not configured" is the actual env check.
 */

const claimHostedName = vi.fn();
const verifyHostedName = vi.fn();
const releaseHostedNameWithSecret = vi.fn();
const renewHostedName = vi.fn();
const writeAudit = vi.fn(async (_row: unknown) => {});

vi.mock("@/db/client", () => ({ db: {} }));
vi.mock("@/modules/audit/service", () => ({
  writeAudit: (_db: unknown, row: unknown) => writeAudit(row),
}));
vi.mock("@/modules/hosted-names/service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/hosted-names/service")>()),
  claimHostedName: (_db: unknown, ports: HostedNamesPorts, input: unknown) => claimHostedName(ports, input),
  verifyHostedName: (_db: unknown, ports: HostedNamesPorts, input: unknown) => verifyHostedName(ports, input),
  releaseHostedNameWithSecret: (_db: unknown, ports: HostedNamesPorts, input: unknown) =>
    releaseHostedNameWithSecret(ports, input),
  renewHostedName: (_db: unknown, ports: HostedNamesPorts, input: unknown) => renewHostedName(ports, input),
}));

const claimRoute = await import("./route");
const verifyRoute = await import("./[ref]/verify/route");
const releaseRoute = await import("./[ref]/route");
const renewRoute = await import("./[ref]/renew/route");

const BASE = {
  DATABASE_URL: "postgres://auth:auth@localhost:5432/codefox_auth",
  APP_SECRET: "0123456789abcdef0123456789abcdef",
  HOME_ORG_ID: "org_codefox",
};
const HOSTED = {
  HOSTED_NAMES_DOMAIN: "hosted.codefox.ai",
  HOSTED_NAMES_DNS_ZONE: "codefox.ai",
  GODADDY_PAT: "gd-pat",
};
const KEYS = [...Object.keys(BASE), ...Object.keys(HOSTED), "HOSTED_NAMES_WEEKLY_CAP", "HOSTED_NAMES_LIVE_CAP", "GODADDY_API_KEY", "GODADDY_API_SECRET"];
let saved: Record<string, string | undefined> = {};

function setEnv(vars: Record<string, string | undefined>) {
  for (const key of KEYS) delete process.env[key];
  for (const [k, v] of Object.entries(vars)) if (v !== undefined) process.env[k] = v;
  resetEnvCacheForTests();
}

let n = 0;
/** A fresh caller per request, so the per-IP limiters only bite where a test means them to. */
function freshIp(): string {
  n += 1;
  return `5.6.${Math.floor(n / 250)}.${n % 250}`;
}

function claim(body: unknown, ip = freshIp()): Promise<Response> {
  return claimRoute.POST(
    new Request("https://admin.example.com/api/cli/hosted-names", {
      method: "POST",
      headers: { "x-real-ip": ip, "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

function verify(ref: string, ip = freshIp()): Promise<Response> {
  return verifyRoute.POST(
    new Request(`https://admin.example.com/api/cli/hosted-names/${ref}/verify`, { method: "POST", headers: { "x-real-ip": ip } }),
    { params: Promise.resolve({ ref }) },
  );
}

function release(ref: string, headers: Record<string, string> = {}, query = ""): Promise<Response> {
  return releaseRoute.DELETE(
    new Request(`https://admin.example.com/api/cli/hosted-names/${ref}${query}`, {
      method: "DELETE",
      headers: { "x-real-ip": freshIp(), ...headers },
    }),
    { params: Promise.resolve({ ref }) },
  );
}

function renew(ref: string, headers: Record<string, string> = {}, query = ""): Promise<Response> {
  return renewRoute.POST(
    new Request(`https://admin.example.com/api/cli/hosted-names/${ref}/renew${query}`, {
      method: "POST",
      headers: { "x-real-ip": freshIp(), ...headers },
    }),
    { params: Promise.resolve({ ref }) },
  );
}

async function expectRefusal(res: Response, status: number, error: string) {
  expect(res.status).toBe(status);
  expect(res.headers.get("cache-control")).toBe("no-store");
  const body = await res.json();
  expect(Object.keys(body).sort()).toEqual(["error", "message"]);
  expect(body.error).toBe(error);
  expect(typeof body.message).toBe("string");
  expect(body.message.length).toBeGreaterThan(10);
  return body as { error: string; message: string };
}

beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  setEnv({ ...BASE, ...HOSTED });
  claimHostedName.mockReset();
  verifyHostedName.mockReset();
  releaseHostedNameWithSecret.mockReset();
  renewHostedName.mockReset();
  writeAudit.mockClear();
});

afterEach(() => {
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  resetEnvCacheForTests();
});

describe("POST /api/cli/hosted-names", () => {
  it("answers 201 with exactly the contract's fields, uncached", async () => {
    claimHostedName.mockResolvedValue({
      ok: true,
      id: "hn_1",
      label: "foxden-fennec-kqaz",
      fqdn: "foxden-fennec-kqaz.hosted.codefox.ai",
      challenge: { path: "/.well-known/foxden-hosted/tok", body: "bod" },
      expiresAt: new Date("2026-10-02T17:20:00.000Z"),
    });
    const res = await claim({ name: "foxden-fennec", ipv4: "5.75.1.2" }, "8.8.4.4");
    expect(res.status).toBe(201);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      id: "hn_1",
      label: "foxden-fennec-kqaz",
      fqdn: "foxden-fennec-kqaz.hosted.codefox.ai",
      challenge: { path: "/.well-known/foxden-hosted/tok", body: "bod" },
      expiresAt: "2026-10-02T17:20:00.000Z",
    });
    const [ports, input] = claimHostedName.mock.calls[0]!;
    expect(input).toEqual({ name: "foxden-fennec", ipv4: "5.75.1.2", callerIp: "8.8.4.4" });
    expect((ports as HostedNamesPorts).domain).toBe("hosted.codefox.ai");
    expect((ports as HostedNamesPorts).weeklyCap).toBe(8);
    expect((ports as HostedNamesPorts).liveCap).toBe(200);
  });

  it("maps every refusal to the contract's status and code", async () => {
    const cases: Array<[unknown, number, string]> = [
      [{ ok: false, error: "bad_request", reason: "name" }, 400, "bad_request"],
      [{ ok: false, error: "bad_request", reason: "reserved_word" }, 400, "bad_request"],
      [{ ok: false, error: "bad_request", reason: "ipv4" }, 400, "bad_request"],
      [{ ok: false, error: "ip_not_public" }, 422, "ip_not_public"],
      [{ ok: false, error: "capacity" }, 503, "capacity"],
    ];
    for (const [result, status, error] of cases) {
      claimHostedName.mockResolvedValueOnce(result);
      await expectRefusal(await claim({ name: "box", ipv4: "5.75.1.2" }), status, error);
    }
  });

  it("refuses a body that is not a JSON object before the service, and audits it", async () => {
    for (const body of ["not json", "[]", "null", '"box"']) {
      await expectRefusal(await claim(body), 400, "bad_request");
    }
    expect(claimHostedName).not.toHaveBeenCalled();
    expect(writeAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "hosted_name.refused", after: expect.objectContaining({ step: "claim", reason: "body" }) }),
    );
  });

  it("limits claims per caller IP (attack: farming names from one address)", async () => {
    claimHostedName.mockResolvedValue({ ok: false, error: "capacity" });
    const ip = "9.9.9.9";
    for (let i = 0; i < 10; i++) expect((await claim({ name: "box", ipv4: "5.75.1.2" }, ip)).status).toBe(503);
    await expectRefusal(await claim({ name: "box", ipv4: "5.75.1.2" }, ip), 429, "rate_limited");
    expect(claimHostedName).toHaveBeenCalledTimes(10);
    // Another caller is unaffected.
    expect((await claim({ name: "box", ipv4: "5.75.1.2" })).status).toBe(503);
  });
});

describe("POST /api/cli/hosted-names/<id>/verify", () => {
  it("answers 200 with the label, fqdn, ipv4 and the release secret, uncached", async () => {
    verifyHostedName.mockResolvedValue({
      ok: true,
      label: "foxden-fennec-kqaz",
      fqdn: "foxden-fennec-kqaz.hosted.codefox.ai",
      ipv4: "5.75.1.2",
      releaseSecret: "sec",
    });
    const res = await verify("hn_abc", "8.8.8.8");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      label: "foxden-fennec-kqaz",
      fqdn: "foxden-fennec-kqaz.hosted.codefox.ai",
      ipv4: "5.75.1.2",
      releaseSecret: "sec",
    });
    expect(verifyHostedName.mock.calls[0]![1]).toEqual({ id: "hn_abc", callerIp: "8.8.8.8" });
  });

  it("maps every refusal to the contract's status and code", async () => {
    const cases: Array<[unknown, number, string]> = [
      [{ ok: false, error: "not_found" }, 404, "not_found"],
      [{ ok: false, error: "not_pending" }, 409, "not_pending"],
      [{ ok: false, error: "expired" }, 410, "expired"],
      [{ ok: false, error: "challenge_failed", ipv4: "5.75.1.2", outcome: { kind: "status", status: 404 } }, 422, "challenge_failed"],
      [{ ok: false, error: "rate_limited" }, 429, "rate_limited"],
      [{ ok: false, error: "dns_failed" }, 502, "dns_failed"],
    ];
    for (const [result, status, error] of cases) {
      verifyHostedName.mockResolvedValueOnce(result);
      await expectRefusal(await verify("hn_abc"), status, error);
    }
  });

  it("says what the challenge fetch saw — refused, timed out, a status, a different body", async () => {
    const seen: Array<[unknown, RegExp]> = [
      [{ kind: "refused" }, /port 80/],
      [{ kind: "timed_out" }, /5 seconds/],
      [{ kind: "status", status: 301 }, /HTTP 301/],
      [{ kind: "wrong_body" }, /different body/],
    ];
    for (const [outcome, pattern] of seen) {
      verifyHostedName.mockResolvedValueOnce({ ok: false, error: "challenge_failed", ipv4: "5.75.1.2", outcome });
      const body = await expectRefusal(await verify("hn_abc"), 422, "challenge_failed");
      expect(body.message).toMatch(pattern);
    }
  });

  it("limits verifies per caller IP (attack: the verifier as a request cannon)", async () => {
    verifyHostedName.mockResolvedValue({ ok: false, error: "not_found" });
    const ip = "9.9.9.10";
    for (let i = 0; i < 30; i++) expect((await verify("hn_x", ip)).status).toBe(404);
    await expectRefusal(await verify("hn_x", ip), 429, "rate_limited");
    expect(verifyHostedName).toHaveBeenCalledTimes(30);
  });
});

describe("DELETE /api/cli/hosted-names/<label>", () => {
  it("passes the bearer secret and answers { released: true }", async () => {
    releaseHostedNameWithSecret.mockResolvedValue({ ok: true, alreadyReleased: false });
    const res = await release("foxden-fennec-kqaz", { authorization: "Bearer sec" });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ released: true });
    expect(releaseHostedNameWithSecret.mock.calls[0]![1]).toMatchObject({ label: "foxden-fennec-kqaz", secret: "sec" });
  });

  it("answers the same 200 when it was released already, so a lost answer can be retried", async () => {
    releaseHostedNameWithSecret.mockResolvedValue({ ok: true, alreadyReleased: true });
    const res = await release("foxden-fennec-kqaz", { authorization: "Bearer sec" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ released: true });
  });

  it("gives a wrong secret and an unknown label byte-identical 401s (attack: enumerating labels)", async () => {
    releaseHostedNameWithSecret.mockResolvedValue({ ok: false, error: "unauthorized" });
    const wrong = await release("foxden-fennec-kqaz", { authorization: "Bearer wrong" });
    const unknown = await release("nobody-here-abcd", { authorization: "Bearer sec" });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(await wrong.text()).toBe(await unknown.text());
  });

  it("never reads the secret from the query string, where nginx would log it", async () => {
    releaseHostedNameWithSecret.mockResolvedValue({ ok: false, error: "unauthorized" });
    await expectRefusal(await release("foxden-fennec-kqaz", {}, "?secret=sec&releaseSecret=sec"), 401, "unauthorized");
    expect(releaseHostedNameWithSecret.mock.calls[0]![1]).toMatchObject({ secret: null });
  });

  it("answers 502 dns_failed when the records could not be removed", async () => {
    releaseHostedNameWithSecret.mockResolvedValue({ ok: false, error: "dns_failed" });
    await expectRefusal(await release("foxden-fennec-kqaz", { authorization: "Bearer sec" }), 502, "dns_failed");
  });
});

describe("POST /api/cli/hosted-names/<label>/renew", () => {
  it("passes the bearer secret and answers the new lease, uncached", async () => {
    renewHostedName.mockResolvedValue({ ok: true, leaseExpiresAt: new Date("2026-11-03T12:00:00.000Z") });
    const res = await renew("foxden-fennec-kqaz", { authorization: "Bearer sec" });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ leaseExpiresAt: "2026-11-03T12:00:00.000Z" });
    expect(renewHostedName.mock.calls[0]![1]).toMatchObject({ label: "foxden-fennec-kqaz", secret: "sec" });
  });

  it("gives a wrong secret and an unknown label byte-identical 401s (attack: enumerating labels)", async () => {
    renewHostedName.mockResolvedValue({ ok: false, error: "unauthorized" });
    const wrong = await renew("foxden-fennec-kqaz", { authorization: "Bearer wrong" });
    const unknown = await renew("nobody-here-abcd", { authorization: "Bearer sec" });
    expect(wrong.status).toBe(401);
    expect(await wrong.text()).toBe(await unknown.text());
  });

  it("never reads the secret from the query string, where nginx would log it", async () => {
    renewHostedName.mockResolvedValue({ ok: false, error: "unauthorized" });
    await expectRefusal(await renew("foxden-fennec-kqaz", {}, "?secret=sec"), 401, "unauthorized");
    expect(renewHostedName.mock.calls[0]![1]).toMatchObject({ secret: null });
  });

  it("answers 410 for a lease that ran out and for a released name", async () => {
    renewHostedName.mockResolvedValueOnce({ ok: false, error: "expired" });
    await expectRefusal(await renew("foxden-fennec-kqaz", { authorization: "Bearer sec" }), 410, "expired");
    renewHostedName.mockResolvedValueOnce({ ok: false, error: "released" });
    await expectRefusal(await renew("foxden-fennec-kqaz", { authorization: "Bearer sec" }), 410, "released");
  });
});

describe("GET /api/cli/hosted-names (what foxden init asks before it offers a free address)", () => {
  it("answers giving true, uncached, when every key is set", async () => {
    const res = claimRoute.GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ giving: true });
  });

  it("answers giving false with none of the keys, or any one missing", async () => {
    setEnv(BASE);
    expect(await claimRoute.GET().json()).toEqual({ giving: false });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      for (const key of Object.keys(HOSTED)) {
        setEnv({ ...BASE, ...HOSTED, [key]: undefined });
        expect(await claimRoute.GET().json()).toEqual({ giving: false });
      }
    } finally {
      warn.mockRestore();
    }
  });
});

describe("not configured (attack: a partial env half-enabling a DNS writer)", () => {
  async function everyRoute() {
    return [await claim({ name: "box", ipv4: "5.75.1.2" }), await verify("hn_abc"), await release("foxden-fennec-kqaz", { authorization: "Bearer sec" }), await renew("foxden-fennec-kqaz", { authorization: "Bearer sec" })];
  }

  it("answers 503 not_configured on every route with none of the keys", async () => {
    setEnv(BASE);
    for (const res of await everyRoute()) await expectRefusal(res, 503, "not_configured");
    expect(claimHostedName).not.toHaveBeenCalled();
    expect(verifyHostedName).not.toHaveBeenCalled();
    expect(releaseHostedNameWithSecret).not.toHaveBeenCalled();
    expect(renewHostedName).not.toHaveBeenCalled();
  });

  it("answers 503 not_configured on every route with any one key missing, and reaches no service", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      for (const key of Object.keys(HOSTED)) {
        setEnv({ ...BASE, ...HOSTED, [key]: undefined });
        for (const res of await everyRoute()) await expectRefusal(res, 503, "not_configured");
      }
    } finally {
      warn.mockRestore();
    }
    expect(claimHostedName).not.toHaveBeenCalled();
    expect(verifyHostedName).not.toHaveBeenCalled();
    expect(releaseHostedNameWithSecret).not.toHaveBeenCalled();
    expect(renewHostedName).not.toHaveBeenCalled();
    expect(writeAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "hosted_name.refused", after: expect.objectContaining({ reason: "not_configured" }) }),
    );
  });
});
