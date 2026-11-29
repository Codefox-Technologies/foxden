import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SUITE_APPS, SUITE_ENV_KEYS, originFor, suiteHome, suiteLinks } from "../src/apps/registry.ts";
import { suiteLinksResponse } from "../src/apps/links-route.ts";
import { withSuiteOrigins } from "../src/env/index.ts";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

const FULL = {
  RECALL_ORIGIN: "https://meet.codefox.ai",
  FENNEC_ORIGIN: "https://crm.codefox.ai/",
  CODEFOX_AUTH_ORIGIN: "https://auth.codefox.ai",
};

describe("suite registry", () => {
  it("lists Vulpes Library, placed by an apex like every product once CODEFOX_SUITE lists it", () => {
    expect(SUITE_APPS.find((a) => a.id === "library")).toMatchObject({ name: "Vulpes", originEnvVar: "LIBRARY_ORIGIN", subdomain: "library" });
    expect(SUITE_APPS.find((a) => a.id === "library")?.fromApex).toBeUndefined();
    // An apex names its host, as for every product...
    expect(originFor("library", { CODEFOX_APEX: "codefox.ai" })).toBe("https://library.codefox.ai");
    expect(withSuiteOrigins({ CODEFOX_APEX: "codefox.ai" }).LIBRARY_ORIGIN).toBe("https://library.codefox.ai");
    // ...but a tile is drawn only where the box installed it (CODEFOX_SUITE), never for an apex alone.
    for (const app of SUITE_APPS.filter((a) => a.id !== "library")) {
      expect(suiteLinks(app.id, { CODEFOX_APEX: "codefox.ai" }).map((l) => l.id), app.id).not.toContain("library");
      expect(suiteLinks(app.id, { CODEFOX_APEX: "codefox.ai", CODEFOX_SUITE: "fennec,library" }).find((l) => l.id === "library")?.href, app.id).toBe("https://library.codefox.ai");
    }
    // Named explicitly, it wins over the apex.
    const named = { CODEFOX_APEX: "codefox.ai", LIBRARY_ORIGIN: "https://docs.example.test/" };
    expect(originFor("library", named)).toBe("https://docs.example.test");
    expect(suiteLinks("fennec", named).find((l) => l.id === "library")?.href).toBe("https://docs.example.test");
  });

  it("gives every app a distinct origin variable", () => {
    // Two products reading one variable would put the same href on both tiles
    // — and the copy/paste that causes it is invisible in review.
    const vars = SUITE_APPS.map((a) => a.originEnvVar);
    expect(new Set(vars).size).toBe(vars.length);
  });

  it("marks the calling app as current and links the others", () => {
    const links = suiteLinks("fennec", FULL);
    expect(links.map((l) => l.id)).toEqual(["recall", "fennec", "management"]);
    expect(links.find((l) => l.id === "fennec")?.current).toBe(true);
    expect(links.find((l) => l.id === "recall")?.current).toBe(false);
  });

  it("omits an app with no configured origin rather than rendering it dead", () => {
    // A visible tile for an unreachable product reads as "this is broken", not
    // "this deployment doesn't have it" — and the first is a support ticket.
    const links = suiteLinks("recall", { RECALL_ORIGIN: "https://meet.codefox.ai" });
    expect(links.map((l) => l.id)).toEqual(["recall"]);
  });

  it("always includes the current app, even with no origin configured", () => {
    // Its presence is what tells you which switcher you're looking at.
    const links = suiteLinks("management", {});
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ id: "management", current: true, href: "" });
  });

  it("links an apex-derived origin only for an app CODEFOX_SUITE lists", () => {
    // An apex resolves a host for all seven products whether or not this box
    // runs them; a tile for one it does not is a broken destination.
    const env = { CODEFOX_APEX: "acme.io", CODEFOX_SUITE: "fennec, pampas" };
    expect(suiteLinks("pampas", env).map((l) => [l.id, l.href])).toEqual([
      ["fennec", "https://crm.acme.io"],
      ["pampas", "https://forms.acme.io"],
    ]);
    expect(suiteLinks("pampas", { CODEFOX_APEX: "acme.io" }).map((l) => l.id)).toEqual(["pampas"]);
  });

  it("links an explicitly named origin whatever CODEFOX_SUITE says", () => {
    const env = { CODEFOX_APEX: "acme.io", CODEFOX_SUITE: "pampas", CORSAC_ORIGIN: "https://sign.other.io" };
    expect(suiteLinks("pampas", env).find((l) => l.id === "corsac")?.href).toBe("https://sign.other.io");
  });

  it("ATTACK: a non-http origin is never turned into an href", () => {
    // This chrome renders on every page of every product, so an operator typo —
    // or a hostile value in a shared .env — must not become a clickable
    // javascript: or data: URL.
    for (const hostile of [
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "//evil.example",
      "ftp://evil.example",
      "  ",
    ]) {
      const links = suiteLinks("recall", { ...FULL, FENNEC_ORIGIN: hostile });
      expect(links.map((l) => l.id)).not.toContain("fennec");
    }
  });
});

describe("originFor", () => {
  it("prefers the product's own origin variable over the apex", () => {
    expect(
      originFor("corsac", { CORSAC_ORIGIN: "https://sign.example.test", CODEFOX_APEX: "codefox.ai" }),
    ).toBe("https://sign.example.test");
  });

  it("derives every deployed product's origin from one apex when none is named individually", () => {
    const env = { CODEFOX_APEX: "example.com" };
    expect(SUITE_APPS.map((a) => originFor(a.id, env))).toEqual([
      "https://meet.example.com",
      "https://crm.example.com",
      "https://sign.example.com",
      "https://forms.example.com",
      "https://pulse.example.com",
      "https://admin.example.com",
      "https://agent.example.com",
      "https://calls.example.com",
      "https://library.example.com",
    ]);
  });

  it("is null when neither source is configured", () => {
    // Not a guess: an unconfigured peer must read as absent, because callers
    // treat a returned origin as the pin they check a fetch against.
    expect(originFor("corsac", {})).toBeNull();
  });

  it("refuses an apex that is a URL or carries a path", () => {
    // It is interpolated into `https://<sub>.<apex>`; anything but a bare host
    // becomes a malformed origin in six places at once.
    for (const apex of ["https://codefox.ai", "codefox.ai/sub", "localhost", ""]) {
      expect(originFor("corsac", { CODEFOX_APEX: apex }), apex).toBeNull();
    }
  });

  it("never returns a non-http(s) explicit value", () => {
    // The result reaches an href in chrome on every page of every product.
    expect(originFor("corsac", { CORSAC_ORIGIN: "javascript:alert(1)" })).toBeNull();
  });

  it("strips a trailing slash so callers can concatenate a path", () => {
    expect(originFor("fennec", { FENNEC_ORIGIN: "https://crm.codefox.ai/" })).toBe(
      "https://crm.codefox.ai",
    );
  });
});

describe("the Foxden playground's switcher", () => {
  // As the per-person playground (retired stacks kept stopped) wrote both apps' env: each app at
  // its path of Cloud's origin, the playground issuer, and no apex or suite list. The issuer rule still answers,
  // so a stack brought back keeps its way home.
  const PLAYGROUND = {
    RECALL_ORIGIN: "https://playground.codefox.ai/meet",
    CORSAC_ORIGIN: "https://playground.codefox.ai/sign",
    CODEFOX_AUTH_ISSUER: "https://playground.codefox.ai/sso/playground",
  };

  it("ATTACK: an issuer that is not a plain https URL never becomes the way back's href", () => {
    // The row renders in chrome on every playground page, so a hostile or mistyped issuer must not become a
    // javascript: link, a credentialed URL or a page carrying a parameter.
    for (const hostile of [
      "javascript:alert(1)//sso/playground",
      "http://playground.codefox.ai/sso/playground",
      "https://user:pass@evil.example/sso/playground",
      "https://evil.example/sso/playground?next=x",
      "https://evil.example/sso/playground#x",
      "not a url",
    ]) {
      expect(suiteHome({ CODEFOX_AUTH_ISSUER: hostile }), hostile).toBeNull();
    }
  });

  it("is answered beside the links by every product's /api/suite-links", async () => {
    const body = await suiteLinksResponse("corsac", PLAYGROUND).json();
    expect(body.home).toMatchObject({ href: "https://playground.codefox.ai/" });
    expect(body.links.map((l: { id: string }) => l.id)).toEqual(["recall", "corsac"]);
    expect((await suiteLinksResponse("fennec", FULL).json()).home).toBeNull();
  });

  it("lists only the apps the viewer holds a grant to, the current one always, and everything when Admin has not said", async () => {
    const ids = async (apps?: string[] | null) =>
      (await suiteLinksResponse("fennec", FULL, apps).json()).links.map((l: { id: string }) => l.id);
    const all = await ids();
    expect(all).toEqual(expect.arrayContaining(["fennec", "recall", "management"]));
    expect(await ids(["fennec", "library"])).toEqual(["fennec"]);
    expect(await ids(["recall"])).toEqual(["recall", "fennec"].sort((a, b) => all.indexOf(a) - all.indexOf(b)));
    // Fail open: absent or null is "unknown", an empty list is "granted nothing".
    expect(await ids(undefined)).toEqual(all);
    expect(await ids(null)).toEqual(all);
    expect(await ids([])).toEqual(["fennec"]);
  });

});

describe("the connected playground's way back (CODEFOX_SUITE_HOME)", () => {
  // As products/cloud/playground/suite.compose.yml hands every suite service: every app on its own subdomain,
  // Admin as the one issuer, and the landing page named outright.
  const SUITE = {
    FENNEC_ORIGIN: "https://crm.playground.codefox.ai",
    CORSAC_ORIGIN: "https://sign.playground.codefox.ai",
    RECALL_ORIGIN: "https://meet.playground.codefox.ai",
    CODEFOX_AUTH_ORIGIN: "https://admin.playground.codefox.ai",
    CODEFOX_AUTH_ISSUER: "https://admin.playground.codefox.ai",
    CODEFOX_SUITE_HOME: "https://playground.codefox.ai/",
  };
  const ROW = { href: "https://playground.codefox.ai/", name: "Foxden playground", tagline: "Back to all the apps" };

  it("leads back to the landing page it names, though Admin's issuer says nothing about it", () => {
    expect(suiteHome(SUITE)).toEqual(ROW);
    expect(suiteHome({ ...SUITE, CODEFOX_SUITE_HOME: "  https://playground.codefox.ai/  " })).toEqual(ROW);
  });

  it("is null with Admin's issuer alone: outside the playground nothing changes", () => {
    const { CODEFOX_SUITE_HOME: _home, ...production } = SUITE;
    expect(suiteHome(production)).toBeNull();
    expect(suiteHome({ ...production, CODEFOX_SUITE_HOME: "" })).toBeNull();
    expect(suiteHome({ ...production, CODEFOX_SUITE_HOME: "   " })).toBeNull();
  });

  it("ATTACK: a landing page that is not a plain https URL never becomes the way back's href", () => {
    // The row is an href in every app's chrome, so a mistyped or hostile value is dropped, never drawn.
    for (const hostile of [
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "http://playground.codefox.ai/",
      "https://user:pass@evil.example/",
      "https://user@evil.example/",
      "playground.codefox.ai",
      "//playground.codefox.ai/",
      "not a url",
    ]) {
      expect(suiteHome({ ...SUITE, CODEFOX_SUITE_HOME: hostile }), hostile).toBeNull();
    }
  });

  it("ATTACK: a hostile landing page does not hide the playground issuer's own way back", () => {
    // The two sources are independent: a bad CODEFOX_SUITE_HOME falls through to the issuer rule, never
    // past it to a row built from the bad value.
    const env = { CODEFOX_AUTH_ISSUER: "https://playground.codefox.ai/sso/playground", CODEFOX_SUITE_HOME: "javascript:alert(1)" };
    expect(suiteHome(env)).toEqual(ROW);
  });

  it("is a key the switcher reads, so a deploy that forwards SUITE_ENV_KEYS carries it", () => {
    expect(SUITE_ENV_KEYS).toContain("CODEFOX_SUITE_HOME");
    expect(new Set(SUITE_ENV_KEYS).size).toBe(SUITE_ENV_KEYS.length);
  });

  it("is answered beside the links by every product's /api/suite-links", async () => {
    const body = await suiteLinksResponse("corsac", SUITE).json();
    expect(body.home).toEqual(ROW);
    expect(body.links.map((l: { id: string }) => l.id)).toEqual(expect.arrayContaining(["fennec", "recall", "corsac"]));
  });

  it("suite.compose.yml hands every service every switcher key, the landing page included, and never an apex", () => {
    // A key a service is not handed is a tile its switcher never shows, or no way back to the landing page; an
    // apex or a suite list would draw production hosts instead. Admin's own row is CODEFOX_AUTH_ORIGIN, which
    // each product's service sets beside the anchor; the playground runs no Pulse, so it has no row to hand.
    const file = resolve(REPO, "products/cloud/playground/suite.compose.yml");
    if (!existsSync(file)) return;
    const compose = readFileSync(file, "utf8");
    const anchor = compose.match(/^x-suite-links: &suite-links\n((?: {2}\S.*\n)+)/m)?.[1] ?? "";
    const keys = [...anchor.matchAll(/^ {2}([A-Z_]+):/gm)].map((m) => m[1]!);
    const notHere = ["CODEFOX_APEX", "CODEFOX_SUITE", "CODEFOX_AUTH_ORIGIN", "PULSE_ORIGIN"];
    const wanted = SUITE_ENV_KEYS.filter((k) => !notHere.includes(k));
    expect(keys.sort()).toEqual([...wanted].sort());
    expect(compose).not.toMatch(/^\s+CODEFOX_(APEX|SUITE):/m);
    for (const app of ["fennec", "corsac", "pampas", "culpeo", "arctic", "library", "cape"]) {
      const block = compose.match(new RegExp(`^  ${app}:\\n((?: {4,}.*\\n|\\n)+)`, "m"))?.[1] ?? "";
      expect(block, app).toMatch(/<<: \[[^\]]*\*suite-links[^\]]*\]/);
      expect(block, app).toMatch(/CODEFOX_AUTH_ORIGIN:/);
    }
    expect(compose).toMatch(/^x-admin-env: &admin-env\n {2}<<: \[[^\]]*\*suite-links[^\]]*\]/m);
  });
});
