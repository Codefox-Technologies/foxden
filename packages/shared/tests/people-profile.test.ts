import { describe, expect, it, vi } from "vitest";
import { accountChip } from "../src/access/copy.ts";
import {
  PEOPLE_PROFILE_PATH,
  PERSON_NAME_MAX,
  cleanPersonName,
  createPeopleProfilesRuntime,
  parsePeopleProfiles,
  personFrom,
  productPeopleProfiles,
} from "../src/contracts/people-profile.ts";
import { feedSigningPayload, TIMESTAMP_HEADER } from "../src/contracts/feed-client.ts";
import { SIGNATURE_HEADER, verifySignature } from "../src/contracts/hmac.ts";

const SECRET = "s".repeat(32);
const ORIGIN = "https://admin.example.test";
const ADA = { email: "ada@northstar.example", name: "Ada Lovelace", photoUrl: `${ORIGIN}/api/people/photo/k1` };
const ANSWER = { v: 1, people: [ADA] };
const quiet = { warn: vi.fn() };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function harness(answers: Array<() => Response | Promise<Response>>, at = { ms: 1_800_000_000_000 }) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const next = answers.shift();
    if (!next) throw new Error("no answer queued");
    return next();
  }) as unknown as typeof fetch;
  const runtime = createPeopleProfilesRuntime({
    app: "fennec",
    config: () => ({ origin: `${ORIGIN}/`, secret: SECRET }),
    fetchImpl,
    logger: quiet,
    now: () => at.ms,
  });
  return { runtime, calls, at };
}

describe("parsePeopleProfiles", () => {
  it("drops a photo address that is not http(s) or carries credentials", () => {
    const [a, b] = parsePeopleProfiles({ v: 1, people: [
      { ...ADA, photoUrl: "javascript:alert(1)" },
      { ...ADA, email: "b@northstar.example", photoUrl: "https://user:pw@admin.example.test/x" },
    ] })!.people;
    expect(a?.photoUrl).toBeNull();
    expect(b?.photoUrl).toBeNull();
  });
});

describe("cleanPersonName", () => {
  it("folds control characters and space, cuts long names, and is null when blank", () => {
    expect(cleanPersonName("  Ada\n\tLovelace\u0000 ")).toBe("Ada Lovelace");
    expect(cleanPersonName("x".repeat(500))).toHaveLength(PERSON_NAME_MAX);
    expect(cleanPersonName("   ")).toBeNull();
    expect(cleanPersonName(42)).toBeNull();
  });
});

describe("personFrom", () => {
  it("keeps a photo Admin serves", () => {
    expect(personFrom(ORIGIN, ADA).photoUrl).toBe(ADA.photoUrl);
  });

  it("attack: a photo on another server, which would see who is signed in where, is dropped", () => {
    expect(personFrom(ORIGIN, { ...ADA, photoUrl: "https://tracker.example/pixel.png" }).photoUrl).toBeNull();
  });
});

describe("createPeopleProfilesRuntime", () => {
  it("signs the request as the access feed does, for its own app, and never follows a redirect", async () => {
    const { runtime, calls } = harness([() => json(ANSWER)]);
    await runtime.person(ADA.email);
    const call = calls[0]!;
    const path = `${PEOPLE_PROFILE_PATH}?app=fennec`;
    expect(call.url).toBe(`${ORIGIN}${path}`);
    const headers = call.init.headers as Record<string, string>;
    expect(verifySignature(feedSigningPayload(headers[TIMESTAMP_HEADER]!, path), SECRET, headers[SIGNATURE_HEADER]!)).toBe(true);
    expect(call.init.redirect).toBe("manual");
  });

  it("answers by address, case-insensitively, and null for somebody Admin did not name", async () => {
    const { runtime } = harness([() => json(ANSWER)]);
    expect((await runtime.person("ADA@northstar.example"))?.name).toBe("Ada Lovelace");
    expect(await runtime.person("nobody@northstar.example")).toBeNull();
  });

  it("asks once a minute, and keeps the last good answer through a failure", async () => {
    const { runtime, calls, at } = harness([() => json(ANSWER), () => json({ error: "down" }, 503)]);
    await runtime.person(ADA.email);
    await runtime.person(ADA.email);
    expect(calls).toHaveLength(1);
    at.ms += 61_000;
    await runtime.person(ADA.email);
    await runtime.refreshNow().catch(() => {});
    expect(runtime.peek(ADA.email)?.name).toBe("Ada Lovelace");
  });

  it("is network-free when Admin is not connected", async () => {
    const fetchImpl = vi.fn();
    const runtime = createPeopleProfilesRuntime({ app: "fennec", config: () => null, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(await runtime.person(ADA.email)).toBeNull();
    expect(runtime.peek(ADA.email)).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("productPeopleProfiles", () => {
  it("gives the rail Admin's name, photo and profile page, with the product named for its way back", async () => {
    const fetchImpl = (async () => json(ANSWER)) as unknown as typeof fetch;
    const kit = productPeopleProfiles("corsac", () => ({ CODEFOX_AUTH_ORIGIN: ORIGIN, CODEFOX_AUTH_FEED_SECRET: SECRET }), { fetchImpl, logger: quiet, globalKey: undefined });
    expect(await kit.accountFace({ email: ADA.email, name: "ada" })).toEqual({
      name: "Ada Lovelace",
      image: ADA.photoUrl,
      profileHref: `${ORIGIN}/profile?from=corsac`,
      owner: false,
    });
  });

  it("alone, keeps the product's own name, with no photo and no link", async () => {
    const kit = productPeopleProfiles("corsac", () => ({}));
    expect(await kit.accountFace({ email: ADA.email, name: "Ada (local)" })).toEqual({ name: "Ada (local)", image: null, profileHref: null, owner: false });
    expect(kit.profileUrl()).toBeNull();
  });
});

describe("the suite's Owner", () => {
  it("reads the apps a person holds, dropping unknown ids, and leaves them absent from an older Admin", () => {
    expect(parsePeopleProfiles({ v: 1, people: [{ ...ADA, apps: ["fennec", "library", "nope", 7] }] })?.people[0]?.apps).toEqual(["fennec", "library"]);
    expect(parsePeopleProfiles({ v: 1, people: [{ ...ADA, apps: [] }] })?.people[0]?.apps).toEqual([]);
    expect(parsePeopleProfiles({ v: 1, people: [ADA] })?.people[0]?.apps).toBeUndefined();
    expect(parsePeopleProfiles({ v: 1, people: [{ ...ADA, apps: "fennec" }] })?.people[0]?.apps).toBeUndefined();
  });

  it("reads Admin's owner flag, and nothing else as one", () => {
    expect(parsePeopleProfiles({ v: 1, people: [{ ...ADA, owner: true }] })?.people[0]?.owner).toBe(true);
    // A truthy string is not the flag: only Admin's boolean makes somebody the Owner in a product's rail.
    expect(parsePeopleProfiles({ v: 1, people: [{ ...ADA, owner: "yes" }] })?.people[0]?.owner).toBeUndefined();
  });

  it("is called Owner in the rail, whatever their level in the product", () => {
    expect(accountChip("admin", true)).toBe("Owner");
    expect(accountChip("admin", false)).toBe("Manager");
  });
});
