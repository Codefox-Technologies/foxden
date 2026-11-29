/**
 * `foxden doctor` examines the whole box. With several products installed and
 * none named it sweeps every one of them — the box-wide rows once, the
 * product-bound rows per product, tagged — instead of asking "which product?"
 * (the launcher's diagnose hub used to stop on that picker). `--product`
 * narrows; `--install-dir` alone is refused because it re-roots one manifest.
 */
import "../support/pin-terminal.ts";
import { describe, expect, test } from "bun:test";
import { run as runDoctor, renderHuman } from "../../src/commands/doctor.ts";
import type { CheckResult } from "../../src/commands/doctor/checks.ts";
import { gatherFacts } from "../../src/commands/doctor/facts.ts";
import { resolveProducts } from "../../src/commands/resolve-product.ts";
import { loadManifest } from "../../src/manifest/load.ts";
import { resolveCapabilities } from "../../src/term/capabilities.ts";
import { captureJson } from "../../src/term/json.ts";
import { FakeFs, FakeRunner } from "../support/fake-runner.ts";

/** A box with `<installDir>/.env` present for each given product id. */
function boxWith(...ids: string[]): FakeFs {
  const fs = new FakeFs();
  for (const id of ids) fs.seed(`${loadManifest(id).installDir}/.env`, "TAG=latest\n", 0o600);
  return fs;
}

// Nothing on the box answers, and no network: every probe degrades to its
// absent value in one round, which is all a shape test needs.
const fetchImpl = (async () => new Response("", { status: 500 })) as unknown as typeof fetch;

interface Doc {
  ok: boolean;
  products?: string[];
  checks: CheckResult[];
  error?: string;
}

async function doctorJson(fs: FakeFs, args: string[] = []): Promise<{ code: number; doc: Doc }> {
  const [code, docs] = await captureJson(() =>
    runDoctor(["--json", ...args], { env: {}, runner: new FakeRunner([]), fs, fetchImpl, interactive: true }),
  );
  return { code, doc: docs[0] as Doc };
}

describe("resolveProducts — every product a whole-box command examines", () => {
  test("several installed: all of them, in manifest order, and no prompt", async () => {
    const r = await resolveProducts([], boxWith("fennec", "recall"), {});
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.manifests.map((m) => m.id)).toEqual(["recall", "fennec"]);
      expect(r.defaulted).toBe(false);
    }
  });

  test("--product narrows to the one named; an unknown one is refused as resolveProduct refuses it", async () => {
    const r = await resolveProducts(["--product", "crm"], boxWith("fennec", "recall"), {});
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.manifests.map((m) => m.id)).toEqual(["fennec"]);
    const bad = await resolveProducts(["--product", "nosuch"], boxWith("recall"), {});
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toContain('"nosuch"');
  });

  test("a bare box is the rule-5 default, marked as a guess", async () => {
    const r = await resolveProducts([], new FakeFs(), {});
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.manifests.map((m) => m.id)).toEqual(["recall"]);
      expect(r.defaulted).toBe(true);
    }
  });
});

describe("foxden doctor on a box with several products", () => {
  test("sweeps them all instead of asking: box-wide rows once, product rows per product", async () => {
    const { doc } = await doctorJson(boxWith("recall", "fennec"));
    expect(doc.products).toEqual(["recall", "fennec"]);

    const boxWide = doc.checks.filter((c) => c.product === undefined).map((c) => c.id);
    expect(boxWide).toContain("docker-present");
    expect(boxWide).toContain("dns");
    // The server's disk is one finding however many products share it.
    expect(doc.checks.filter((c) => c.id === "disk")).toHaveLength(1);
    expect(boxWide).toContain("disk");
    expect(boxWide.filter((id) => id === "docker-present")).toHaveLength(1);

    const perProduct = doc.checks.filter((c) => c.product !== undefined);
    expect(perProduct.filter((c) => c.id === "health").map((c) => c.product)).toEqual(["recall", "fennec"]);
    expect(perProduct.filter((c) => c.id === "sizing").map((c) => c.product)).toEqual(["recall", "fennec"]);
    // A product's own service check appears under that product only.
    expect(perProduct.filter((c) => c.id === "bot-session-age").map((c) => c.product)).toEqual(["recall"]);
    expect(perProduct.filter((c) => c.id === "enrichment-provider").map((c) => c.product)).toEqual(["fennec"]);
    // Nothing box-wide is tagged, nothing product-bound is untagged.
    expect(doc.checks.filter((c) => c.product !== undefined && c.id === "docker-present")).toHaveLength(0);
    expect(doc.checks.filter((c) => c.product === undefined && c.id === "health")).toHaveLength(0);
  });

  test("--product keeps the single-product document: no `products`, no `product` on a row", async () => {
    const { doc } = await doctorJson(boxWith("recall", "fennec"), ["--product", "fennec"]);
    expect(doc.products).toBeUndefined();
    expect(doc.checks.every((c) => c.product === undefined)).toBe(true);
    expect(doc.checks.map((c) => c.id)).toContain("enrichment-provider");
    expect(doc.checks.map((c) => c.id)).not.toContain("bot-session-age");
  });

  test("--service finds a service declared by any product on the box", async () => {
    const { doc } = await doctorJson(boxWith("recall", "fennec"), ["--service", "enrichment"]);
    const ids = doc.checks.map((c) => c.id);
    expect(ids).toContain("enrichment-provider");
    expect(ids).toContain("docker-present");
    expect(ids).not.toContain("health");
  });

  test("--install-dir with several products and none named is refused, naming --product", async () => {
    const { code, doc } = await doctorJson(boxWith("recall", "fennec"), ["--install-dir", "/srv/x"]);
    expect(code).toBe(2);
    expect(doc.ok).toBe(false);
    expect(doc.error).toContain("--product <id>");
  });

  test("the box-wide facts are gathered once and reused for every product after the first", async () => {
    let hostGathers = 0;
    const runner = new FakeRunner([]);
    const counting = {
      async run(argv: readonly string[], opts?: unknown) {
        if (argv[0] === "uname") hostGathers++;
        return runner.run(argv as string[], opts as never);
      },
    };
    const fs = boxWith("recall");
    const first = await gatherFacts({ runner: counting, fs, manifest: loadManifest("recall"), installDir: "/opt/recall", fetchImpl });
    const before = hostGathers;
    expect(before).toBeGreaterThan(0);
    const second = await gatherFacts({
      runner: counting,
      fs,
      manifest: loadManifest("fennec"),
      installDir: "/opt/codefox-crm",
      fetchImpl,
      reuse: { hostFacts: first.hostFacts, mcp: first.mcp },
    });
    expect(hostGathers).toBe(before);
    expect(second.hostFacts).toBe(first.hostFacts);
  });
});

describe("the swept report", () => {
  const caps = resolveCapabilities({ argv: [], env: {}, isTTY: false, columns: 100 });
  const row = (id: string, product?: string): CheckResult => ({
    id,
    status: "pass",
    observed: "ok",
    ...(product ? { product } : {}),
  });

  test("draws the box-wide sections first, then one block per product with its sections stepped in", async () => {
    const out: string[] = [];
    await renderHuman(
      [row("docker-present"), row("dns"), row("health", "recall"), row("backup-cron", "recall"), row("health", "fennec")],
      caps,
      { motion: false, write: (s) => out.push(s) },
    );
    const text = out.join("");
    const at = (needle: string) => text.indexOf(needle);
    expect(at("Host")).toBeLessThan(at("Network"));
    expect(at("Network")).toBeLessThan(at("Arctic (recall)"));
    expect(at("Arctic (recall)")).toBeLessThan(at("Fennec"));
    // The product's sections sit under its heading, indented.
    expect(text).toContain("\n  Install\n");
    expect(text).toContain("\n  Data\n");
    expect(text).toContain("\n    ✓  health:");
    // Fennec's block has its own Install section; the two are not merged.
    expect(text.split("  Install\n")).toHaveLength(3);
  });

  test("a single-product run draws exactly as before — no product heading, no indent", async () => {
    const out: string[] = [];
    await renderHuman([row("docker-present"), row("health")], caps, { motion: false, write: (s) => out.push(s) });
    const text = out.join("");
    expect(text).not.toContain("Arctic");
    expect(text).toContain("\nInstall\n");
    expect(text).toContain("\n  ✓  health:");
  });
});
