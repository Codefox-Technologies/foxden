import { describe, expect, it } from "vitest";
import { filterAllows, filterAllowsTool, filterSentence, knownPrefixes, narrowTools, parseListingMode, parseToolFilter, TOOLSETS } from "./toolsets";

const parse = (q: string) => parseToolFilter(new URLSearchParams(q));

describe("the named toolsets", () => {
  it("name only real product prefixes, and every one at least one", () => {
    const known = new Set(knownPrefixes());
    for (const [name, set] of Object.entries(TOOLSETS)) {
      expect(set.prefixes.length, name).toBeGreaterThan(0);
      for (const p of set.prefixes) expect(known.has(p), `${name}: ${p}`).toBe(true);
    }
    expect(Object.keys(TOOLSETS)).toEqual(expect.arrayContaining(["sales", "support", "delivery", "admin"]));
  });
});

describe("reading the connection address", () => {
  it("is no filter without apps or toolset, or with empty ones", () => {
    expect(parse("")).toEqual({ ok: true, filter: null });
    expect(parse("apps=&toolset=")).toEqual({ ok: true, filter: null });
    expect(parse("other=1")).toEqual({ ok: true, filter: null });
  });

  it("takes apps as a comma list or repeated, in any case", () => {
    for (const q of ["apps=fennec,corsac", "apps=Fennec&apps=corsac", "apps= fennec , CORSAC "]) {
      const r = parse(q);
      expect(r.ok && [...r.filter!.prefixes].sort()).toEqual(["corsac", "fennec"]);
    }
  });

  it("expands a toolset, and joins toolset and apps as a union", () => {
    const sales = parse("toolset=sales");
    expect(sales.ok && [...sales.filter!.prefixes].sort()).toEqual([...TOOLSETS.sales!.prefixes].sort());
    const both = parse("toolset=admin&apps=pulse");
    expect(both.ok && [...both.filter!.prefixes].sort()).toEqual(["admin", "pulse"]);
  });

  it("refuses an unknown name instead of quietly listing everything", () => {
    for (const q of ["apps=fennec,fennnec", "toolset=sale", "apps=recall", "toolset=constructor"]) {
      const r = parse(q);
      expect(r.ok, q).toBe(false);
      if (!r.ok) expect(r.message).toMatch(/Fix the address/);
    }
  });

  it("limits a product to a job-sized set's tools, joins two sets, and lets a whole product win", () => {
    const filterOf = (q: string) => {
      const r = parse(q);
      if (!r.ok || !r.filter) throw new Error(`expected a filter for ${q}`);
      return r.filter;
    };
    const sales = filterOf("toolset=fennec-sales");
    expect(filterAllowsTool(sales, "fennec", "create_lead")).toBe(true);
    expect(filterAllowsTool(sales, "fennec", "set_setting")).toBe(false);
    expect(filterAllowsTool(sales, "corsac", "create_lead")).toBe(false);

    const both = filterOf("toolset=fennec-sales,fennec-admin");
    for (const tool of ["create_lead", "set_setting"]) expect(filterAllowsTool(both, "fennec", tool)).toBe(true);
    expect(filterAllowsTool(both, "fennec", "run_report")).toBe(false);

    for (const q of ["toolset=fennec-sales&apps=fennec", "toolset=fennec-sales,sales"]) {
      expect(filterAllowsTool(filterOf(q), "fennec", "set_setting"), q).toBe(true);
    }
  });

  it("reads readonly alone or on top of a choice, and refuses a value it does not know", () => {
    for (const q of ["readonly=false", "readonly=0", "readonly="]) expect(parse(q), q).toEqual({ ok: true, filter: null });
    for (const q of ["readonly=true", "readonly=1", "readonly=TRUE"]) {
      const r = parse(q);
      expect(r.ok && r.filter?.readOnly, q).toBe(true);
      expect(r.ok && [...r.filter!.prefixes].sort(), q).toEqual(knownPrefixes());
    }
    const r = parse("apps=fennec&readonly=true");
    if (!r.ok || !r.filter) throw new Error("expected a filter");
    expect([...r.filter.prefixes]).toEqual(["fennec"]);
    expect(filterSentence(r.filter)).toBe("This connection is limited to apps fennec and read-only tools: Fennec (fennec_*).");

    const typo = parse("readonly=yes");
    expect(typo.ok).toBe(false);
    if (!typo.ok) expect(typo.message).toMatch(/Fix the address/);
  });

  it("keeps a tool on a read-only connection only when its own hint says so", () => {
    const r = parse("readonly=true");
    if (!r.ok) throw new Error("expected a filter");
    const tools = [
      { name: "read", annotations: { readOnlyHint: true } },
      { name: "write", annotations: { readOnlyHint: false } },
      { name: "unmarked" },
    ];
    expect(narrowTools(r.filter, "fennec", tools).map((t) => t.name)).toEqual(["read"]);
    expect(narrowTools(null, "fennec", tools)).toEqual(tools);
  });

  it("decides by prefix, and says what a connection is limited to", () => {
    const r = parse("apps=fennec");
    if (!r.ok || !r.filter) throw new Error("expected a filter");
    expect(filterAllows(r.filter, "fennec")).toBe(true);
    expect(filterAllows(r.filter, "corsac")).toBe(false);
    expect(filterAllows(null, "corsac")).toBe(true);
    expect(filterSentence(r.filter)).toBe("This connection is limited to apps fennec: Fennec (fennec_*).");
  });
});

describe("the listing mode", () => {
  const mode = (q: string) => parseListingMode(new URLSearchParams(q));
  it("is compact unless the address asks for full, and refuses anything else", () => {
    expect(mode("")).toEqual({ ok: true, compact: true });
    expect(mode("mode=full")).toEqual({ ok: true, compact: false });
    expect(mode("mode=Compact&toolset=sales")).toEqual({ ok: true, compact: true });
    const bad = mode("mode=tiny");
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.message).toMatch(/use compact or full/);
  });
});
