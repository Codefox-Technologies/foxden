import { describe, expect, test } from "bun:test";
import { pullPair, resolveLatestSha } from "../../src/adapters/ghcr.ts";

const IMAGES = {
  default: "ghcr.io/codefox-technologies/foxden-suite",
  repos: ["codefox-recall-app", "codefox-recall-bot", "codefox-recall-updater"],
};

const LATEST_SHA = "c".repeat(40);
const DIGEST = "sha256:" + "d".repeat(64);

/** A fake GHCR: the token exchange, the tag list, manifests — their digest
 * header and, for the newest-tag fallback, their body — and config blobs.
 * Records every request. A ref with no digest (`null`, or simply not named) is
 * a 404, which is how "the manifest is unreadable" is spelled. */
function registry(opts: {
  tokenOk?: boolean;
  tags?: string[];
  digestByRef?: Record<string, string | null>;
  /** tag -> ISO build date; a tag left out has an unreadable date. */
  createdByTag?: Record<string, string>;
  /** Serve these tags as a multi-arch index pointing at a child manifest. */
  indexTags?: string[];
  /** A plain registry (`registry:2`): no `/token`, `/v2/` answers openly. */
  plain?: boolean;
}) {
  const { tokenOk = true, tags = [], digestByRef = {}, createdByTag = {}, indexTags = [], plain = false } = opts;
  const requests: { url: string; init: RequestInit }[] = [];
  const configOf = (tag: string) => `sha256:cfg${tag.slice(0, 8)}`;
  const childOf = (tag: string) => `sha256:child${tag.slice(0, 8)}`;
  const byChild = new Map(tags.map((t) => [childOf(t), t]));

  const impl = (async (url: string | URL, init: RequestInit = {}) => {
    const u = String(url);
    requests.push({ url: u, init });
    if (plain && u.includes("/token")) return new Response("404 page not found", { status: 404 });
    if (u.endsWith("/v2/")) return new Response("{}", { status: plain ? 200 : 401 });
    if (u.includes("/token")) {
      return tokenOk ? new Response(JSON.stringify({ token: "registry-bearer-token" }), { status: 200 }) : new Response(null, { status: 401 });
    }
    if (u.includes("/tags/list")) return new Response(JSON.stringify({ tags }), { status: 200 });

    const blob = /\/blobs\/(.+)$/.exec(u)?.[1];
    if (blob) {
      const created = createdByTag[tags.find((t) => configOf(t) === blob) ?? ""];
      return created ? new Response(JSON.stringify({ created }), { status: 200 }) : new Response(null, { status: 404 });
    }

    const ref = /\/manifests\/(.+)$/.exec(u)?.[1] ?? "";
    const child = byChild.get(ref);
    if (child) return new Response(JSON.stringify({ config: { digest: configOf(child) } }), { status: 200 });
    const digest = digestByRef[ref];
    if (!digest) return new Response(null, { status: 404 });
    const body = indexTags.includes(ref) ? { manifests: [{ digest: childOf(ref) }] } : { config: { digest: configOf(ref) } };
    return new Response(JSON.stringify(body), { status: 200, headers: { "docker-content-digest": digest } });
  }) as typeof fetch;

  return { impl, requests };
}

describe("resolveLatestSha", () => {
  test("token exchange -> latest digest -> tag walk finds the matching 40-hex tag", async () => {
    const otherSha = "b".repeat(40);
    const { impl, requests } = registry({
      digestByRef: { latest: DIGEST, [otherSha]: "sha256:" + "0".repeat(64), [LATEST_SHA]: DIGEST },
      tags: ["latest", "v1.2.3", otherSha, LATEST_SHA, "not-a-sha"],
    });

    const result = await resolveLatestSha(IMAGES, "user", "token", impl);

    expect(result).toEqual({ ok: true, sha: LATEST_SHA });

    // Uses the first repo (the app image) as the canonical version source.
    expect(requests[0]?.url).toContain("codefox-technologies/foxden-suite/codefox-recall-app:pull");
    expect(requests.some((r) => r.url.includes("/manifests/latest"))).toBe(true);
    expect(requests.some((r) => r.url.includes("/tags/list"))).toBe(true);
    // Non-sha-shaped tags are never probed.
    expect(requests.some((r) => r.url.includes("/manifests/not-a-sha"))).toBe(false);
  });

  test("token request auth failure returns an instruction naming the read:packages scope", async () => {
    const { impl } = registry({ tokenOk: false });

    const result = await resolveLatestSha(IMAGES, "user", "bad-token", impl);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("read:packages");
    }
  });

  test("a blank pair asks the registry anonymously, with no Authorization header", async () => {
    const { impl, requests } = registry({
      digestByRef: { latest: DIGEST, [LATEST_SHA]: DIGEST },
      tags: [LATEST_SHA],
    });

    const result = await resolveLatestSha(IMAGES, "", "", impl);

    expect(result).toEqual({ ok: true, sha: LATEST_SHA });
    expect(requests[0]?.url).toContain("/token?scope=repository:");
    expect((requests[0]?.init.headers as Record<string, string> | undefined)?.authorization).toBeUndefined();
  });

  test("a blank pair the registry will not answer says the image is private and names the keys", async () => {
    const { impl } = registry({ tokenOk: false });

    const result = await resolveLatestSha(IMAGES, "", "", impl, { usernameKey: "RECALL_REGISTRY_USERNAME", tokenKey: "RECALL_REGISTRY_TOKEN" });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("did not answer without a login");
      expect(result.error).toContain("RECALL_REGISTRY_USERNAME and RECALL_REGISTRY_TOKEN");
    }
  });

  test("a 401 or 403 from the registry is a refusal; a registry that cannot be reached is not", async () => {
    const { impl } = registry({ tokenOk: false });
    const anonymous = await resolveLatestSha(IMAGES, "", "", impl);
    expect(!anonymous.ok && anonymous.refused).toBe(true);
    const wrong = await resolveLatestSha(IMAGES, "user", "bad-token", (async () => new Response(null, { status: 403 })) as unknown as typeof fetch);
    expect(!wrong.ok && wrong.refused).toBe(true);
    const unreachable = await resolveLatestSha(IMAGES, "", "", (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch);
    expect(unreachable.ok).toBe(false);
    expect(!unreachable.ok && unreachable.refused).toBeFalsy();
  });

  test("no tag on the repo shares :latest's digest -> instruction to pass --tag explicitly", async () => {
    const { impl } = registry({
      digestByRef: { latest: DIGEST, ["e".repeat(40)]: "sha256:" + "9".repeat(64) },
      tags: ["e".repeat(40)],
    });

    const result = await resolveLatestSha(IMAGES, "user", "token", impl);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("--tag");
    }
  });

  test(":latest manifest unreadable -> instruction, not a thrown error", async () => {
    const { impl } = registry({ digestByRef: { latest: null } });

    const result = await resolveLatestSha(IMAGES, "user", "token", impl);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain(":latest");
    }
  });
});

describe("resolveLatestSha — per-product credential key names in the auth error", () => {
  test("names the manifest's own env keys when given", async () => {
    const { impl } = registry({ tokenOk: false });

    const result = await resolveLatestSha(IMAGES, "user", "bad", impl, {
      usernameKey: "CRM_REGISTRY_USERNAME",
      tokenKey: "CRM_REGISTRY_TOKEN",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("CRM_REGISTRY_USERNAME/CRM_REGISTRY_TOKEN");
      expect(result.error).not.toContain("RECALL_REGISTRY");
    }
  });

  test("falls back to a generic instruction when the product declares no credential keys", async () => {
    const { impl } = registry({ tokenOk: false });

    const result = await resolveLatestSha(IMAGES, "user", "bad", impl);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("registry credentials");
      expect(result.error).not.toContain("RECALL_REGISTRY");
    }
  });
});

describe("resolveLatestSha — pinNewestWhenNoDigestMatch (a rebuilt :latest must still pin a commit)", () => {
  const OLD = "1".repeat(40);
  const NEW = "2".repeat(40);
  const OTHER_DIGEST = (n: string) => "sha256:" + n.repeat(64);

  test("no tag shares :latest's digest -> pins the newest commit tag by build date, and says so", async () => {
    // List order puts the NEWER commit first, so a test that passes here is not
    // quietly reading the tag list as if it were chronological.
    const { impl } = registry({
      tags: ["latest", NEW, OLD],
      digestByRef: { latest: DIGEST, [NEW]: OTHER_DIGEST("1"), [OLD]: OTHER_DIGEST("2") },
      createdByTag: { [NEW]: "2026-09-06T10:00:00Z", [OLD]: "2026-08-01T10:00:00Z" },
    });

    const result = await resolveLatestSha(IMAGES, "user", "token", impl, {
      command: "foxden init",
      pinNewestWhenNoDigestMatch: true,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.sha).toBe(NEW);
      expect(result.matchedLatest).toBe(false);
      expect(result.why).toContain("no commit tag");
      expect(result.why).toContain("matches :latest");
      expect(result.why).toContain(`pinned newest commit tag ${NEW}`);
      expect(result.why).toContain("built 2026-09-06");
    }
  });

  test("a multi-arch tag is dated through its first child manifest", async () => {
    const { impl } = registry({
      tags: ["latest", OLD, NEW],
      digestByRef: { latest: DIGEST, [NEW]: OTHER_DIGEST("1"), [OLD]: OTHER_DIGEST("2") },
      createdByTag: { [NEW]: "2026-09-06T10:00:00Z", [OLD]: "2026-08-01T10:00:00Z" },
      indexTags: [NEW, OLD],
    });

    const result = await resolveLatestSha(IMAGES, "user", "token", impl, { pinNewestWhenNoDigestMatch: true });

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.sha).toBe(NEW);
  });

  test("no readable build date -> the tag list's own tail order decides, still a pin", async () => {
    const { impl } = registry({
      tags: ["latest", OLD, NEW],
      digestByRef: { latest: DIGEST, [NEW]: OTHER_DIGEST("1"), [OLD]: OTHER_DIGEST("2") },
    });

    const result = await resolveLatestSha(IMAGES, "user", "token", impl, { pinNewestWhenNoDigestMatch: true });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.sha).toBe(NEW); // the last 40-hex tag in list order
      expect(result.why).not.toContain("built");
    }
  });

  test("a repo with no 40-hex tag at all is still the --tag instruction, not an invented pin", async () => {
    const { impl } = registry({ tags: ["latest", "v1.2.3"], digestByRef: { latest: DIGEST } });

    const result = await resolveLatestSha(IMAGES, "user", "token", impl, { pinNewestWhenNoDigestMatch: true });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("--tag");
  });

  test("foxden update does NOT get the fallback: without the option the digest match is the only answer", async () => {
    const { impl, requests } = registry({
      tags: ["latest", OLD, NEW],
      digestByRef: { latest: DIGEST, [NEW]: OTHER_DIGEST("1"), [OLD]: OTHER_DIGEST("2") },
      createdByTag: { [NEW]: "2026-09-06T10:00:00Z" },
    });

    const result = await resolveLatestSha(IMAGES, "user", "token", impl);

    expect(result.ok).toBe(false);
    // …and it never spent a request dating tags it was never going to pin.
    expect(requests.some((r) => r.url.includes("/blobs/"))).toBe(false);
  });
});

describe("resolveLatestSha — the caller names itself in every instruction", () => {
  test("foxden init's seeding gets an instruction that says init, not update", async () => {
    const { impl } = registry({ tokenOk: false });

    const result = await resolveLatestSha(IMAGES, "user", "bad", impl, { command: "foxden init" });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toStartWith("foxden init: ");
      expect(result.error).not.toContain("foxden update");
    }
  });
});

describe("resolveLatestSha — the registry the box pulls from, walked newest-first across pages", () => {
  test("a mirror in the registry option is the host and org every call names", async () => {
    const { impl, requests } = registry({ digestByRef: { latest: DIGEST, [LATEST_SHA]: DIGEST }, tags: [LATEST_SHA] });

    const result = await resolveLatestSha(IMAGES, "user", "token", impl, { registry: "registry.example.net/mirror" });

    expect(result).toEqual({ ok: true, sha: LATEST_SHA });
    expect(requests.every((r) => r.url.startsWith("https://registry.example.net/"))).toBe(true);
    expect(requests[0]?.url).toContain("repository:mirror/codefox-recall-app:pull");
  });

  test("the newest tag is probed first, so the usual answer costs one manifest read", async () => {
    const older = "1".repeat(40);
    const { impl, requests } = registry({
      digestByRef: { latest: DIGEST, [older]: "sha256:" + "0".repeat(64), [LATEST_SHA]: DIGEST },
      tags: [older, LATEST_SHA],
    });

    expect(await resolveLatestSha(IMAGES, "user", "token", impl)).toEqual({ ok: true, sha: LATEST_SHA });
    expect(requests.some((r) => r.url.includes(`/manifests/${older}`))).toBe(false);
  });

  test("a paged tag list is followed through its Link header", async () => {
    const requests: string[] = [];
    const impl = (async (url: string | URL) => {
      const u = String(url);
      requests.push(u);
      if (u.includes("/token")) return new Response(JSON.stringify({ token: "b" }), { status: 200 });
      if (u.includes("/tags/list?n=1000")) {
        return new Response(JSON.stringify({ tags: ["1".repeat(40)] }), {
          status: 200,
          headers: { link: '</v2/codefox-technologies/foxden-suite/codefox-recall-app/tags/list?last=x&n=1000>; rel="next"' },
        });
      }
      if (u.includes("/tags/list?last=x")) return new Response(JSON.stringify({ tags: [LATEST_SHA] }), { status: 200 });
      const ref = /\/manifests\/(.+)$/.exec(u)?.[1];
      if (ref === "latest" || ref === LATEST_SHA) return new Response(null, { status: 200, headers: { "docker-content-digest": DIGEST } });
      return new Response(null, { status: 200, headers: { "docker-content-digest": "sha256:" + "0".repeat(64) } });
    }) as typeof fetch;

    expect(await resolveLatestSha(IMAGES, "user", "token", impl)).toEqual({ ok: true, sha: LATEST_SHA });
    expect(requests).toContain("https://ghcr.io/v2/codefox-technologies/foxden-suite/codefox-recall-app/tags/list?last=x&n=1000");
  });
});

describe("resolveLatestSha against a plain registry mirror", () => {
  const MIRROR = { registry: "mirror.example.net/codefox-technologies" };

  test("no /token: the reads go to the mirror without an Authorization header", async () => {
    const { impl, requests } = registry({ plain: true, digestByRef: { latest: DIGEST, [LATEST_SHA]: DIGEST }, tags: [LATEST_SHA] });
    expect(await resolveLatestSha(IMAGES, "", "", impl, MIRROR)).toEqual({ ok: true, sha: LATEST_SHA });
    const reads = requests.filter((r) => r.url.includes("/v2/codefox-technologies/"));
    expect(reads.length).toBeGreaterThan(0);
    for (const r of reads) {
      expect(r.url.startsWith("https://mirror.example.net/")).toBe(true);
      expect((r.init.headers as Record<string, string>).authorization).toBeUndefined();
    }
  });

  test("a mirror with only commit tags and no :latest still pins the newest of them for init", async () => {
    const older = "a".repeat(40);
    const { impl } = registry({
      plain: true,
      digestByRef: { [older]: "sha256:" + "1".repeat(64), [LATEST_SHA]: DIGEST },
      tags: [older, LATEST_SHA],
      createdByTag: { [older]: "2026-11-01T00:00:00Z", [LATEST_SHA]: "2026-11-20T00:00:00Z" },
    });
    const result = await resolveLatestSha(IMAGES, "", "", impl, { ...MIRROR, pinNewestWhenNoDigestMatch: true });
    expect(result).toMatchObject({ ok: true, sha: LATEST_SHA, matchedLatest: false });
    if (result.ok) expect(result.why).toContain("has no :latest");
    // `foxden update` asks which commit :latest is, so there it stays a refusal.
    expect((await resolveLatestSha(IMAGES, "", "", impl, MIRROR)).ok).toBe(false);
  });
});

describe("pullPair", () => {
  const manifest = {
    env: [
      { kind: "prompted", key: "RECALL_REGISTRY_USERNAME", answerKey: "registryUsername" },
      { kind: "prompted", key: "RECALL_REGISTRY_TOKEN", answerKey: "registryToken" },
    ],
    images: { default: "ghcr.io/codefox-technologies/foxden-suite", registryEnv: "RECALL_REGISTRY", repos: ["codefox-recall-app"] },
  } as unknown as Parameters<typeof pullPair>[0];

  test("names the keys, and reads the pair and the registry once", () => {
    const pair = pullPair(manifest, new Map([["RECALL_REGISTRY_USERNAME", " bot "], ["RECALL_REGISTRY_TOKEN", "t"]]));
    expect(pair).toEqual({
      userKey: "RECALL_REGISTRY_USERNAME",
      tokenKey: "RECALL_REGISTRY_TOKEN",
      user: "bot",
      token: "t",
      registry: "ghcr.io/codefox-technologies/foxden-suite",
    });
  });

  test("a blank pair is allowed: empty halves, and a mirror still names its registry", () => {
    expect(pullPair(manifest, new Map())).toMatchObject({ user: "", token: "", registry: "ghcr.io/codefox-technologies/foxden-suite" });
    expect(pullPair(manifest, new Map([["RECALL_REGISTRY", "registry.example.net/m"]]))).toMatchObject({ registry: "registry.example.net/m" });
  });
});
