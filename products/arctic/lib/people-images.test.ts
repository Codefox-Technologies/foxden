import { describe, it, expect, vi } from "vitest";

// `lib/people-images.ts` opens with `import "server-only"`. Stub the guard so
// vitest can load the module — same pattern as calendar-events.test.ts.
vi.mock("server-only", () => ({}));

// Programmable mock state for the `./db` postgres.js handle. `vi.hoisted`
// runs *before* `vi.mock` factories fire (which are themselves hoisted to the
// top of the file), so this object is safely visible to the mock factory below.
const dbState = vi.hoisted(() => ({
  userImage: null as string | null,
  peopleImage: null as string | null,
  lastUserOrg: null as string | null,
  lastPeopleOrg: null as string | null,
  lastUserEmail: null as string | null,
  lastPeopleEmail: null as string | null,
  refreshedOrgs: [] as string[],
  upserts: 0,
}));

// Fake postgres.js tagged template. Inspects the SQL text to route the query
// to the right canned rows and captures the (orgId, email) params so tests can
// assert scope-isolation without needing a real DB. Anything else resolves to
// no rows, which is sufficient for the cascade tests.
vi.mock("./db", () => {
  const db = async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const q = strings.join("?").toLowerCase();
    const orgId = typeof values[0] === "string" ? (values[0] as string) : null;
    const email = typeof values[1] === "string" ? (values[1] as string) : null;
    if (q.includes("from users")) {
      dbState.lastUserOrg = orgId;
      dbState.lastUserEmail = email;
      return dbState.userImage ? [{ image: dbState.userImage }] : [];
    }
    if (q.includes("insert into people_images")) {
      dbState.upserts++;
      return { count: 1 };
    }
    if (q.includes("from people_images")) {
      dbState.lastPeopleOrg = orgId;
      dbState.lastPeopleEmail = email;
      return dbState.peopleImage
        ? [{ image_url: dbState.peopleImage, source: "google_directory" }]
        : [];
    }
    return [];
  };
  (db as unknown as { begin: unknown }).begin = async (fn: (tx: typeof db) => unknown) => fn(db);
  return {
    getDb: () => db,
    markPeopleImagesRefreshed: async (orgId: string) => {
      dbState.refreshedOrgs.push(orgId);
    },
  };
});

const { gravatarUrl, resolveImageForEmail, isSafeImageUrl, refreshPeopleImagesForOrg } =
  await import("./people-images");

// ---- isSafeImageUrl (pure) --------------------------------------------------
// This is the gate that stops the image proxy from becoming an open redirect
// and the upsert path from persisting attacker-controlled photo URLs. Every
// user-visible avatar URL is filtered through it; small changes to the
// allowlist have blast radius, so the test locks the surface down.

describe("isSafeImageUrl", () => {
  it("accepts Google user-content hosts (SSO photos, workspace directory)", () => {
    expect(isSafeImageUrl("https://lh3.googleusercontent.com/a/user.jpg")).toBe(true);
    expect(isSafeImageUrl("https://lh6.googleusercontent.com/a/other.jpg")).toBe(true);
  });

  it("accepts gravatar.com", () => {
    expect(isSafeImageUrl("https://gravatar.com/avatar/abc")).toBe(true);
  });

  it("accepts gstatic (Google default avatar CDN)", () => {
    expect(isSafeImageUrl("https://ssl.gstatic.com/default-avatar.png")).toBe(true);
  });

  it("rejects http:// URLs (must be https)", () => {
    expect(isSafeImageUrl("http://lh3.googleusercontent.com/a/user.jpg")).toBe(false);
  });

  it("rejects arbitrary attacker hosts", () => {
    expect(isSafeImageUrl("https://tracker.evil/beacon.gif")).toBe(false);
    expect(isSafeImageUrl("https://malicious-cdn.example/gotcha.jpg")).toBe(false);
  });

  it("rejects data: and javascript: URIs", () => {
    expect(isSafeImageUrl("data:image/png;base64,AAAA")).toBe(false);
    expect(isSafeImageUrl("javascript:alert(1)")).toBe(false);
  });

  it("rejects lookalike hostnames that only contain the allowlist as a substring", () => {
    // The allowlist matches by suffix ('.googleusercontent.com'), not
    // substring — attacker can't sneak past with `googleusercontent.com.evil`.
    expect(isSafeImageUrl("https://googleusercontent.com.evil/img.jpg")).toBe(false);
    expect(isSafeImageUrl("https://not-gravatar.com/avatar/abc")).toBe(false);
  });

  it("rejects malformed URLs without throwing", () => {
    expect(isSafeImageUrl("not-a-url")).toBe(false);
    expect(isSafeImageUrl("")).toBe(false);
  });
});

// ---- Gravatar is off unless the operator turns it on -------------------------
// A fresh install sends nothing to a third party unasked (README "What an
// install sends out"): with ARCTIC_GRAVATAR unset, a miss in both caches is a
// miss, and no request reaches gravatar.com.

describe("Gravatar probe", () => {
  it("sends nothing to Gravatar by default", async () => {
    dbState.userImage = null;
    dbState.peopleImage = null;
    vi.stubEnv("ARCTIC_GRAVATAR", "");
    const fetchSpy = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    try {
      expect(await resolveImageForEmail("org-1", "someone@example.com")).toBeNull();
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it("asks Gravatar only while ARCTIC_GRAVATAR=on", async () => {
    dbState.userImage = null;
    dbState.peopleImage = null;
    vi.stubEnv("ARCTIC_GRAVATAR", "on");
    const fetchSpy = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    try {
      const got = await resolveImageForEmail("org-1", "someone@example.com");
      expect(got).toEqual({ url: gravatarUrl("someone@example.com"), source: "gravatar" });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });
});
