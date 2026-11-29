import { describe, expect, it, vi } from "vitest";
import { DnsError, godaddyDns, HOSTED_TTL, recordNames, type GoDaddyOptions } from "./dns";

/**
 * The GoDaddy key this adapter holds can rewrite every record in codefox.ai —
 * `admin`, `crm`, the MX, the apex. The adapter's guard is what makes it a key
 * for `*.hosted` and nothing else, so it is tested from the outside: whatever
 * label arrives, nothing outside `<label>.hosted` / `*.<label>.hosted` is ever
 * requested, and the key never appears in an error.
 */

const KEY = "gd-key-AAAA1111";
const SECRET = "gd-secret-BBBB2222";

const PAT = "gd-pat-CCCC3333";

function adapter(
  respond: (url: string, init: RequestInit) => Response | Promise<Response> = () => new Response(null, { status: 200 }),
  credential: GoDaddyOptions["credential"] = { apiKey: KEY, apiSecret: SECRET },
) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return respond(url, init);
  });
  const options: GoDaddyOptions = { zone: "codefox.ai", sub: "hosted", credential, fetch };
  return { dns: godaddyDns(options), calls, fetch };
}

describe("godaddyDns.upsert", () => {
  it("PUTs both A records, TTL 600, with the sso-key header", async () => {
    const { dns, calls } = adapter();
    await dns.upsert("foxden-fennec-kqaz", "5.75.1.2");
    expect(calls.map((c) => [c.init.method, c.url])).toEqual([
      ["PUT", "https://api.godaddy.com/v1/domains/codefox.ai/records/A/foxden-fennec-kqaz.hosted"],
      ["PUT", "https://api.godaddy.com/v1/domains/codefox.ai/records/A/*.foxden-fennec-kqaz.hosted"],
    ]);
    for (const call of calls) {
      expect(JSON.parse(String(call.init.body))).toEqual([{ data: "5.75.1.2", ttl: 600 }]);
      expect((call.init.headers as Record<string, string>).authorization).toBe(`sso-key ${KEY}:${SECRET}`);
      expect(call.init.signal).toBeInstanceOf(AbortSignal);
    }
    expect(HOSTED_TTL).toBe(600);
  });

  it("sends a Personal Access Token as Bearer, and nothing of the classic pair", async () => {
    const { dns, calls } = adapter(undefined, { pat: PAT });
    await dns.upsert("foxden-fennec-kqaz", "5.75.1.2");
    for (const call of calls) expect((call.init.headers as Record<string, string>).authorization).toBe(`Bearer ${PAT}`);
  });

  it("refuses to point a name at a non-public address, before any request (attack: codefox.ai names for 127.0.0.1)", async () => {
    const { dns, fetch } = adapter();
    for (const ip of ["127.0.0.1", "10.0.0.1", "169.254.169.254", "0x7f.0.0.1"]) {
      await expect(dns.upsert("foxden-fennec-kqaz", ip)).rejects.toBeInstanceOf(DnsError);
    }
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("godaddyDns.remove", () => {
  it("DELETEs both records, and takes a 404 for already gone only when a GET finds none", async () => {
    const { dns, calls } = adapter((_url, init) =>
      init.method === "GET" ? new Response("[]", { status: 200 }) : new Response(null, { status: 404 }),
    );
    await expect(dns.remove("foxden-fennec-kqaz")).resolves.toBeUndefined();
    const base = "https://api.godaddy.com/v1/domains/codefox.ai/records/A";
    expect(calls.map((c) => [c.init.method, c.url])).toEqual([
      ["DELETE", `${base}/foxden-fennec-kqaz.hosted`],
      ["GET", `${base}/foxden-fennec-kqaz.hosted`],
      ["DELETE", `${base}/*.foxden-fennec-kqaz.hosted`],
      ["GET", `${base}/*.foxden-fennec-kqaz.hosted`],
    ]);
  });

  it("does not call a name released when the 404 was the domain's (attack: a wrong zone or another account's token reports names gone while they still resolve)", async () => {
    const { dns } = adapter(() => new Response(JSON.stringify({ code: "UNKNOWN_DOMAIN" }), { status: 404 }));
    await expect(dns.remove("foxden-fennec-kqaz")).rejects.toBeInstanceOf(DnsError);
    // A GET that still finds the record: not gone either.
    const { dns: stillThere } = adapter((_url, init) =>
      init.method === "GET" ? new Response(JSON.stringify([{ data: "5.75.1.2" }]), { status: 200 }) : new Response(null, { status: 404 }),
    );
    await expect(stillThere.remove("foxden-fennec-kqaz")).rejects.toBeInstanceOf(DnsError);
  });

  it("fails on any other error status, naming the status", async () => {
    const { dns } = adapter(() => new Response('{"code":"UNABLE_TO_AUTHENTICATE"}', { status: 401 }));
    const error = await dns.remove("foxden-fennec-kqaz").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DnsError);
    expect((error as DnsError).status).toBe(401);
    expect((error as DnsError).message).toMatch(/401/);
  });
});

describe("the record-name guard (attack: rewriting codefox.ai records outside *.hosted)", () => {
  const outside = [
    "@",
    "",
    "*",
    "admin",
    "crm",
    "_acme-challenge",
    "www",
    "hosted",
    "foxden-fennec-kqaz.evil",
    "foxden-fennec-kqaz/../../admin",
    "foxden-fennec-kqaz%2F..",
    "*.foxden-fennec-kqaz",
    "admin.foxden-fennec-kqaz",
    "Foxden-fennec-kqaz",
    "foxden--fennec-kqaz",
    "foxden-fennec-k7qa",
    "foxden-fennec-kqaz\n",
    " foxden-fennec-kqaz",
  ];

  it("refuses every name outside <label>.hosted / *.<label>.hosted before any request", async () => {
    const { dns, fetch } = adapter();
    for (const label of outside) {
      await expect(dns.upsert(label, "5.75.1.2"), JSON.stringify(label)).rejects.toBeInstanceOf(DnsError);
      await expect(dns.remove(label), JSON.stringify(label)).rejects.toBeInstanceOf(DnsError);
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("produces exactly the two names for a real label", () => {
    expect(recordNames("foxden-fennec-kqaz", "hosted")).toEqual(["foxden-fennec-kqaz.hosted", "*.foxden-fennec-kqaz.hosted"]);
    expect(() => recordNames("admin", "hosted")).toThrow(DnsError);
  });

  it("refuses a zone or sub that is not a plain DNS name at construction", () => {
    const fetch = vi.fn();
    for (const [zone, sub] of [
      ["codefox", "hosted"],
      ["codefox.ai", ""],
      ["codefox.ai/x", "hosted"],
      ["codefox.ai", "hosted/../"],
      ["CODEFOX.AI", "hosted"],
    ] as const) {
      expect(() => godaddyDns({ zone, sub, credential: { pat: PAT }, fetch })).toThrow();
    }
  });
});

describe("errors never carry the credential", () => {
  it("not on an error status", async () => {
    const { dns } = adapter(() => new Response(`{"message":"bad key ${KEY}:${SECRET}"}`, { status: 403 }));
    const error = (await dns.upsert("foxden-fennec-kqaz", "5.75.1.2").catch((e: unknown) => e)) as DnsError;
    expect(error).toBeInstanceOf(DnsError);
    expect(`${error.message} ${error.stack} ${JSON.stringify(error)}`).not.toMatch(/gd-key|gd-secret/);
  });

  it("not when the fetch itself throws with the request in its message", async () => {
    const { dns } = adapter(() => {
      throw new Error(`connect failed for sso-key ${KEY}:${SECRET}`);
    });
    const error = (await dns.remove("foxden-fennec-kqaz").catch((e: unknown) => e)) as DnsError;
    expect(error).toBeInstanceOf(DnsError);
    expect(error.message).toMatch(/unreachable/);
    expect(`${error.message} ${error.stack} ${JSON.stringify(error)} ${String(error.cause)}`).not.toMatch(/gd-key|gd-secret/);
  });

  it("calls a timeout a timeout", async () => {
    const { dns } = adapter(() => {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    });
    await expect(dns.upsert("foxden-fennec-kqaz", "5.75.1.2")).rejects.toThrow(/timed out/);
  });
});
