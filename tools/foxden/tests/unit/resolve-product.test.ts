import { describe, expect, test } from "bun:test";
import { DEFAULT_PRODUCT_ID, installedProducts, locateInstall, manifestOnBox, notInstalledRefusal, operableProductId, resolveProduct } from "../../src/commands/resolve-product.ts";
import { scriptedAsk } from "../../src/term/ask.ts";
import { INSTALLABLE_IDS, MANIFEST_IDS, NOT_INSTALLABLE, loadManifest } from "../../src/manifest/load.ts";
import { canonicalProductId, listedCatalog, productWords, productWordsHint } from "../../src/catalog.ts";
import { run as runList } from "../../src/commands/list.ts";
import { FakeFs } from "../support/fake-runner.ts";
import { PIPE_CAPS } from "../support/caps.ts";

/** A box with `<installDir>/.env` present for each given product id. */
function boxWith(...ids: string[]): FakeFs {
  const fs = new FakeFs();
  for (const id of ids) {
    fs.seed(`${loadManifest(id).installDir}/.env`, "TAG=latest\n", 0o600);
  }
  return fs;
}

describe("resolveProduct — equals spelling", () => {
  test("--product=<id> resolves the named product instead of falling through to auto-detect", async () => {
    const r = await resolveProduct(["--product=pampas"], boxWith("recall"), {});
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.manifest.id).toBe("pampas");
  });

  test("an unknown --product=<id> is refused, not silently ignored", async () => {
    const r = await resolveProduct(["--product=nosuch"], boxWith("recall"), {});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('"nosuch"');
  });
});

describe("resolveProduct — precedence", () => {
  test("--product wins over FOXDEN_PRODUCT and over what is installed", async () => {
    const r = await resolveProduct(["--product", "pampas"], boxWith("recall"), { FOXDEN_PRODUCT: "fennec" });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.manifest.id).toBe("pampas");
  });

  test("FOXDEN_PRODUCT wins over auto-detect", async () => {
    const r = await resolveProduct([], boxWith("recall"), { FOXDEN_PRODUCT: "management" });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.manifest.id).toBe("management");
  });

  test("an unknown --product id is refused, naming the listed products and no operate-only one", async () => {
    const r = await resolveProduct(["--product", "nosuch"], new FakeFs(), {});
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toContain('"nosuch"');
      for (const id of INSTALLABLE_IDS) expect(r.error).toContain(id);
      for (const id of NOT_INSTALLABLE) expect(r.error).not.toContain(id);
    }
  });

  test("an empty FOXDEN_PRODUCT is ignored, not treated as a product id", async () => {
    const r = await resolveProduct([], boxWith("fennec"), { FOXDEN_PRODUCT: "" });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.manifest.id).toBe("fennec");
  });
});

describe("resolveProduct — auto-detect by <installDir>/.env", () => {
  test("exactly one installed product is picked without any flag", async () => {
    const r = await resolveProduct([], boxWith("pampas"), {});
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.manifest.id).toBe("pampas");
  });

  test("several installed products refuse and list them, telling the operator to pass --product", async () => {
    const r = await resolveProduct([], boxWith("recall", "fennec"), {});
    expect(r.ok).toBe(false);
    if (!r.ok) {
      // The words an operator types AND the manifest id, because the launcher and
      // `foxden list` say "arctic" where the manifest says "recall".
      expect(r.error).toContain("recall");
      expect(r.error).toContain("arctic");
      expect(r.error).toContain("fennec");
      expect(r.error).toContain("--product");
    }
  });

  test("a bare box falls back to recall (the Phase-1 compat default)", async () => {
    const r = await resolveProduct([], new FakeFs(), {});
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.manifest.id).toBe(DEFAULT_PRODUCT_ID);
  });
});

describe("a stack deployed by hand, before foxden — legacyInstallDirs", () => {
  // The fleet box's Arctic lives at /opt/codefox-recall (arctic-deploy.yml), not
  // install.sh's /opt/recall. `foxden doctor` there never offered Arctic, on a box running it.
  const LEGACY = "/opt/codefox-recall";
  function legacyBox(): FakeFs {
    const fs = new FakeFs();
    fs.seed(`${LEGACY}/.env`, "TAG=latest\n", 0o600);
    return fs;
  }

  test("locateInstall finds the legacy directory, and prefers the manifest's own when both exist", async () => {
    expect(await locateInstall("recall", legacyBox())).toBe(LEGACY);
    expect(await locateInstall("recall", boxWith("recall"))).toBe("/opt/recall");
    expect(await locateInstall("recall", new FakeFs())).toBeNull();
    const both = legacyBox();
    both.seed("/opt/recall/.env", "TAG=latest\n", 0o600);
    expect(await locateInstall("recall", both)).toBe("/opt/recall");
  });

  test("installedProducts counts it, in manifest order, beside the ones at their own dirs", async () => {
    const fs = legacyBox();
    fs.seed(`${loadManifest("pampas").installDir}/.env`, "TAG=latest\n", 0o600);
    expect(await installedProducts(fs)).toEqual(["recall", "pampas"]);
  });

  test("the manifest a command receives carries the directory the stack is actually in", async () => {
    const auto = await resolveProduct([], legacyBox(), {});
    expect(auto.ok && auto.manifest.id).toBe("recall");
    expect(auto.ok && auto.manifest.installDir).toBe(LEGACY);
    // The explicit spellings too — `--product arctic doctor` used to look in
    // /opt/recall regardless of where the stack was.
    const flagged = await resolveProduct(["--product", "arctic"], legacyBox(), {});
    expect(flagged.ok && flagged.manifest.installDir).toBe(LEGACY);
    const picked = await resolveProduct([], (() => { const f = legacyBox(); f.seed("/opt/pampas/.env", "", 0o600); return f; })(), {}, scriptedAsk(["recall"]));
    expect(picked.ok && picked.manifest.installDir).toBe(LEGACY);
  });

  test("the swap is a copy — the compiled manifest keeps its own installDir, and stack.name is untouched", async () => {
    const onBox = await manifestOnBox("recall", legacyBox());
    expect(onBox.installDir).toBe(LEGACY);
    expect(onBox.stack.name).toBe("codefox-recall"); // never derived from the directory (decision C)
    expect(loadManifest("recall").installDir).toBe("/opt/recall");
    expect(Object.isFrozen(onBox)).toBe(true);
    // Nothing found, or found at its own dir: the compiled object itself.
    expect(await manifestOnBox("recall", new FakeFs())).toBe(loadManifest("recall"));
    expect(await manifestOnBox("recall", boxWith("recall"))).toBe(loadManifest("recall"));
  });

  test("the probes run together, not one directory after another", async () => {
  // Over SSH each `exists` is a round-trip; sequential, the launcher's context line waited on 5 products × up to 2 dirs of latency.
    let inFlight = 0;
    let peak = 0;
    const fs = new FakeFs();
    const real = fs.exists.bind(fs);
    fs.exists = async (path: string) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 2));
      inFlight--;
      return real(path);
    };
    await installedProducts(fs);
    expect(peak).toBeGreaterThan(1);
  });
});

describe("a guessed product is marked as one", () => {
  // Doctor renders the product's own sizing floor and docs URL. On a bare box that used to be Arctic's, handed to an operator who never said Arctic — so the guess has to be visible to the caller.
  test("nothing named and nothing installed is defaulted", async () => {
    const r = await resolveProduct([], boxWith(), {});
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.manifest.id).toBe(DEFAULT_PRODUCT_ID);
    expect(r.defaulted).toBe(true);
  });

  test("the one installed product is not a guess", async () => {
    const r = await resolveProduct([], boxWith("pampas"), {});
    expect(r.ok && r.defaulted).toBe(false);
  });

  test("an explicit --product is not a guess", async () => {
    const r = await resolveProduct(["--product", "recall"], boxWith(), {});
    expect(r.ok && r.defaulted).toBe(false);
  });
});

describe("an operate-only product: operated by name, never listed", () => {
  test("there is one to hold to this", () => {
    expect(NOT_INSTALLABLE.length).toBeGreaterThan(0);
  });

  test.each([...NOT_INSTALLABLE])("the operate commands still take %s by name", async (id) => {
    expect(canonicalProductId(id)).toBe(id);
    expect(operableProductId(loadManifest(id).name)).toBe(id);
    const r = await resolveProduct(["--product", id], new FakeFs(), {});
    expect(r.ok && r.manifest.id).toBe(id);
  });

  test.each([...NOT_INSTALLABLE])("no list, hint or suggestion names %s", (id) => {
    expect(listedCatalog().map((e) => e.id).sort()).toEqual([...INSTALLABLE_IDS].sort());
    expect(productWords()).not.toContain(id);
    expect(productWordsHint()).not.toContain(id);
  });

  test("foxden list prints only what this build installs, under Foxden's name", async () => {
    let out = "";
    const code = await runList(["--no-pick"], { write: (s) => (out += s), caps: PIPE_CAPS, env: {}, interactive: false, platform: "linux" });
    expect(code).toBe(0);
    expect(out).toContain(`Foxden: ${INSTALLABLE_IDS.length} apps, one server, one sign-in`);
    for (const id of NOT_INSTALLABLE) expect(out).not.toContain(loadManifest(id).name);
    expect(out).not.toContain("Codefox");
    expect(out).not.toContain("manifest");
  });
});

describe("Library: operated, and installed by init since the build phase's release 6", () => {
  test("--product library resolves, by id", async () => {
    expect(operableProductId("library")).toBe("library");
    const result = await resolveProduct(["--product", "library"], new FakeFs(), {});
    expect(result.ok && result.manifest.id).toBe("library");
  });

  test("not installed: the refusal offers init by its name, and still never Pulse's", () => {
    const m = loadManifest("library");
    expect(notInstalledRefusal("logs", m, m.installDir)).toContain("foxden init --products vulpes");
    const pulse = loadManifest("pulse");
    expect(notInstalledRefusal("status", pulse, pulse.installDir, true)).not.toContain("foxden init");
    expect(notInstalledRefusal("logs", pulse, pulse.installDir)).not.toContain("foxden init");
  });
});
