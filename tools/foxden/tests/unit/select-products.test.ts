/**
 * The wizard's product step: catalog rows with fit verdicts, the admin
 * auto-select rule (said out loud), the Arctic/shared-ingress refusal, and
 * the non-interactive `--products` / `FOXDEN_PRODUCTS` spellings.
 */
import { describe, expect, test } from "bun:test";
import { ADMIN_HINT, ADMIN_PRODUCT_ID, adminJoins, adminLeftOut, lonePick, resolveProducts, selectionBudget } from "../../src/commands/init/select-products.ts";
import type { BoxResources } from "../../src/sizing/engine.ts";
import { CAPS_INTERACTIVE, CAPS_NON_INTERACTIVE } from "../support/init-caps.ts";

const BIG_BOX: BoxResources = { vcpu: 16, ramGb: 32, freeDiskGb: 500 };

function input(over: Partial<Parameters<typeof resolveProducts>[0]> = {}) {
  const notes: string[] = [];
  return {
    notes,
    input: {
      args: [] as string[],
      env: {} as Record<string, string | undefined>,
      caps: CAPS_NON_INTERACTIVE,
      box: BIG_BOX,
      note: (line: string) => void notes.push(line),
      ...over,
    },
  };
}

describe("non-interactive: --products / FOXDEN_PRODUCTS", () => {
  test("no selection given keeps Phase 1's meaning: Arctic alone", async () => {
    const { input: i } = input();
    const result = await resolveProducts(i);
    expect(result).toEqual({ ok: true, ids: ["recall"], adminAutoAdded: false });
  });

  test("--products crm,admin resolves aliases to manifest ids, catalog order", async () => {
    const { input: i } = input({ args: ["--products", "crm,admin"] });
    const result = await resolveProducts(i);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.ids).toEqual(["fennec", "management"]);
  });

  test("--products=pampas (inline form) and FOXDEN_PRODUCTS both work; the flag wins", async () => {
    const inline = await resolveProducts(input({ args: ["--products=pampas"] }).input);
    expect(inline.ok && inline.ids.includes("pampas")).toBe(true);

    const env = await resolveProducts(input({ env: { FOXDEN_PRODUCTS: "fennec" } }).input);
    expect(env.ok && env.ids.includes("fennec")).toBe(true);

    const both = await resolveProducts(
      input({ args: ["--products", "pampas"], env: { FOXDEN_PRODUCTS: "fennec" } }).input,
    );
    expect(both.ok && both.ids.includes("pampas") && !both.ids.includes("fennec")).toBe(true);
  });

  test("an unknown product refuses with exit 2 and the batch-report style", async () => {
    const result = await resolveProducts(input({ args: ["--products", "crm,nonsense,alsobad"] }).input);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.exitCode).toBe(2);
      expect(result.message).toContain('unknown product "nonsense"');
      expect(result.message).toContain('unknown product "alsobad"');
      expect(result.message).toContain("Known products: arctic (recall), fennec, admin (management), pampas");
    }
  });

  test("operateOnly: Pulse is refused by name: foxden operates it, init may not install it", async () => {
    for (const word of ["pulse", "Pulse", "fennec,pulse"]) {
      const result = await resolveProducts(input({ args: ["--products", word] }).input);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.exitCode).toBe(2);
        expect(result.message).toContain("Pulse (pulse) is not installable with foxden init yet");
        expect(result.message).not.toContain('unknown product "pulse"');
        // The list of what init takes never names what it refuses.
        expect(result.message).toMatch(/Known products: .*communications|Known products: .*culpeo/);
        expect(result.message).not.toMatch(/Known products: .*pulse/);
      }
    }
  });

  test("operateOnly: the interactive picker never offers Pulse", async () => {
    let offered: string[] = [];
    await resolveProducts(
      input({ caps: CAPS_INTERACTIVE, prompt: async (rows) => ((offered = rows.map((r) => r.id)), ["fennec"]) }).input,
    );
    expect(offered).toContain("fennec");
    expect(offered).not.toContain("pulse");
  });

  test("Library is installable since the build phase's release 6: by name, and offered by the picker", async () => {
    for (const word of ["library", "vulpes"]) expect(await resolveProducts(input({ args: ["--products", word] }).input)).toMatchObject({ ok: true, ids: ["library"] });
    let offered: string[] = [];
    await resolveProducts(
      input({ caps: CAPS_INTERACTIVE, prompt: async (rows) => ((offered = rows.map((r) => r.id)), ["fennec"]) }).input,
    );
    expect(offered).toContain("library");
  });

  test("an empty --products refuses with exit 2", async () => {
    const result = await resolveProducts(input({ args: ["--products", ""] }).input);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.exitCode).toBe(2);
  });
});

describe("the admin auto-select rule — visible, never silent", () => {
  test("≥2 products pull in management, with the stated reason", async () => {
    const { input: i, notes } = input({ args: ["--products", "crm,pampas"] });
    const result = await resolveProducts(i);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.ids).toEqual(["fennec", "management", "pampas"]);
      expect(result.adminAutoAdded).toBe(true);
    }
    expect(notes.join("\n")).toContain("Admin added (identity for the products above)");
  });

  test("a single product does not pull in admin", async () => {
    const result = await resolveProducts(input({ args: ["--products", "crm"] }).input);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.ids).toEqual(["fennec"]);
      expect(result.adminAutoAdded).toBe(false);
    }
  });

  test("a product Admin pairs with, alone, gets one line saying what Admin would add; nothing else does", async () => {
    const HINT = ADMIN_HINT;
    for (const product of ["crm", "corsac", "pampas", "communications", "cape", "library"]) {
      const { input: i, notes } = input({ args: ["--products", product] });
      expect((await resolveProducts(i)).ok).toBe(true);
      expect(notes).toEqual([HINT]);
    }
    // Arctic runs its own directory onboarding; Admin needs no pitch for itself; a suite already has Admin.
    for (const products of ["arctic", "admin", "crm,pampas"]) {
      const { input: i, notes } = input({ args: ["--products", products] });
      await resolveProducts(i);
      expect(notes).not.toContain(HINT);
    }
  });

  test("a selection already carrying admin is not doubled", async () => {
    const result = await resolveProducts(input({ args: ["--products", "admin,crm"] }).input);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.ids).toEqual(["fennec", ADMIN_PRODUCT_ID]);
      expect(result.adminAutoAdded).toBe(false);
    }
  });
});

describe("Admin is the gate: a lone product on a terminal gets Admin with it, said and not asked", () => {
  const pickedAlone = (id: string, env: Record<string, string | undefined> = {}) => {
    const asked: string[] = [];
    const { input: i, notes } = input({
      caps: CAPS_INTERACTIVE,
      env,
      prompt: async () => [id],
    });
    return { run: () => resolveProducts(i), asked, notes };
  };

  test("Fennec alone: Admin joins, nothing is asked, and the wizard says why", async () => {
    const t = pickedAlone("fennec");
    const result = await t.run();
    expect(result).toMatchObject({ ok: true, ids: ["fennec", ADMIN_PRODUCT_ID], adminAutoAdded: false });
    expect(t.asked).toEqual([]);
    expect(t.notes).toContain(adminJoins("fennec"));
    expect(adminJoins("fennec")).toContain("the suite's front door");
    // Said once: the scripted hint is not printed on top of it.
    expect(t.notes).not.toContain(ADMIN_HINT);
  });

  test("every product that pairs with Admin gets it the same way", async () => {
    for (const id of ["corsac", "pampas"]) {
      const result = await pickedAlone(id).run();
      expect(result.ok && [...result.ids].sort()).toEqual([id, ADMIN_PRODUCT_ID].sort());
    }
  });

  test("a script that names one product gets exactly that product, and the line saying how to add Admin", async () => {
    const { input: i, notes } = input({ args: ["--products", "corsac"] });
    expect(await resolveProducts(i)).toMatchObject({ ok: true, ids: ["corsac"] });
    expect(notes).toContain(ADMIN_HINT);
  });

  test("Admin switched off here: the product goes on alone", async () => {
    const t = pickedAlone("fennec", { FOXDEN_DISABLED_PRODUCTS: "admin" });
    expect(await t.run()).toMatchObject({ ok: true, ids: ["fennec"] });
    expect(t.notes).not.toContain(adminJoins("fennec"));
  });

  // Launch test: Corsac picked alone on a 4 GB server read "4 of 4 GB · fits", then Enter added Admin and
  // the sizing refused both. The bars and the outcome now read one rule: Admin joins only where both fit.
  test("a server with room for one: the product goes on alone, and the bars say so before Enter", async () => {
    const SMALL: BoxResources = { vcpu: 2, ramGb: 3.7, freeDiskGb: 70 };
    const { input: i, notes } = input({ caps: CAPS_INTERACTIVE, box: SMALL, prompt: async () => ["corsac"] });
    expect(await resolveProducts(i)).toMatchObject({ ok: true, ids: ["corsac"], adminAutoAdded: false });
    expect(notes).toContain(adminLeftOut("corsac"));
    expect(notes).not.toContain(adminJoins("corsac"));
    expect(notes).not.toContain(ADMIN_HINT);

    const bars = selectionBudget(["corsac"], SMALL, CAPS_INTERACTIVE, 8).join("\n");
    expect(bars).toContain("committed  1 of 8 products");
    expect(bars).not.toContain("Admin added");
    expect(bars).toContain(adminLeftOut("corsac").trim());
    expect(bars).toMatch(/RAM .*4 of 4 GB/);
    expect(lonePick(["corsac"], SMALL)).toEqual({ ids: ["corsac"], withAdmin: false, adminLeftOut: true });
  });

  test("a server with room for both: the bars count Admin before Enter, as the install will", () => {
    const bars = selectionBudget(["corsac"], BIG_BOX, CAPS_INTERACTIVE, 8).join("\n");
    expect(bars).toContain("committed  2 of 8 products");
    expect(bars).toContain("Admin added");
    expect(bars).toMatch(/RAM .*8 of /);
    expect(selectionBudget(["corsac"], BIG_BOX, CAPS_INTERACTIVE, 8, 1, ["management"]).join("\n")).not.toContain("Admin added");
  });

  test("Arctic runs its own directory, so it goes on alone", async () => {
    const t = pickedAlone("recall");
    expect(await t.run()).toMatchObject({ ok: true, ids: ["recall"] });
    expect(t.asked).toEqual([]);
  });
});

describe("the Arctic co-tenancy refusal (this phase)", () => {
  test("recall beside a shared product includes customer Admin", async () => {
    const result = await resolveProducts(input({ args: ["--products", "recall,fennec"] }).input);
    expect(result).toMatchObject({ ok: true, adminAutoAdded: true });
    if (result.ok) expect(result.ids).toEqual(expect.arrayContaining(["recall", "fennec", "management"]));
  });

  test("recall alone is fine", async () => {
    const result = await resolveProducts(input({ args: ["--products", "recall"] }).input);
    expect(result.ok).toBe(true);
  });

  test("the interactive multiselect path includes the same identity dependency", async () => {
    const { input: i } = input({
      caps: CAPS_INTERACTIVE,
      prompt: async () => ["recall", "fennec"],
    });
    const result = await resolveProducts(i);
    expect(result).toMatchObject({ ok: true, adminAutoAdded: true });
  });
});

describe("combined selection", () => {
  test("preview and execution use the same product dependencies", async () => {
    for (const dryRun of [false, true]) {
      const { input: i, notes } = input({ args: ["--products", "arctic,admin", ...(dryRun ? ["--dry-run"] : [])] });
      expect(await resolveProducts(i)).toMatchObject({ ok: true, ids: expect.arrayContaining(["recall", "management"]) });
      expect(notes.join("\n")).toContain("shared proxy");
    }
  });
});

describe("FOXDEN_DISABLED_PRODUCTS — the install switch", () => {
  const off = (value: string, over: Partial<Parameters<typeof resolveProducts>[0]> = {}) =>
    input({ env: { FOXDEN_DISABLED_PRODUCTS: value }, ...over }).input;

  test("a switched-off product is refused by name, with the switch and the way back", async () => {
    const result = await resolveProducts(off("crm", { args: ["--products", "fennec,admin"] }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.exitCode).toBe(2);
      expect(result.message).toContain("Fennec (fennec) is switched off here by FOXDEN_DISABLED_PRODUCTS");
      expect(result.message).toContain("take it off that list to install it");
      expect(result.message).not.toMatch(/Known products: .*fennec/);
    }
  });

  test("the picker does not offer it; the rest still install", async () => {
    let offered: string[] = [];
    const result = await resolveProducts(
      off("fennec pampas", { caps: CAPS_INTERACTIVE, prompt: async (rows) => ((offered = rows.map((r) => r.id)), ["corsac"]) }),
    );
    expect(offered).not.toContain("fennec");
    expect(offered).not.toContain("pampas");
    expect(offered).toContain("corsac");
    // Corsac picked alone on a terminal: Admin joins it (Admin is the gate), and Admin is not switched off here.
    expect(result.ok && [...result.ids].sort()).toEqual(["corsac", ADMIN_PRODUCT_ID].sort());
  });

  test("an unknown word is a usage error with a did-you-mean", async () => {
    const result = await resolveProducts(off("fenec", { args: ["--products", "corsac"] }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.exitCode).toBe(2);
      expect(result.message).toContain('FOXDEN_DISABLED_PRODUCTS names "fenec"');
      expect(result.message).toContain("Did you mean `fennec`?");
    }
  });

  test("Admin switched off refuses a selection that needs it, rather than installing it anyway", async () => {
    const result = await resolveProducts(off("admin", { args: ["--products", "fennec,corsac"] }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain("Admin (management) is switched off here");
    expect(await resolveProducts(off("admin", { args: ["--products", "fennec"] }))).toMatchObject({ ok: true, ids: ["fennec"] });
  });

  test("Arctic switched off: the non-interactive default refuses instead of installing it", async () => {
    const result = await resolveProducts(off("arctic"));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain("Arctic (recall) is switched off here");
  });

  test("it cannot turn Pulse on: operateOnly still answers first", async () => {
    const result = await resolveProducts(off("fennec", { args: ["--products", "pulse"] }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain("Pulse (pulse) is not installable with foxden init yet");
  });
});
